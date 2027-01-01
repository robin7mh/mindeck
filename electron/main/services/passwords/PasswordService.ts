import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import {
  exportCsv,
  importRows,
  siteOf,
  titleFor,
  type LoginPrompt,
  type PasswordCode,
  type PasswordDevice,
  type PasswordEnrollment,
  type PasswordEntry,
  type PasswordImport,
  type PasswordInput,
  type PasswordOffer,
  type PasswordOfferAnswer,
  type PasswordPrompts,
  type PasswordStatus,
  type PasswordSummary
} from '@shared/types/passwords'
import { codesOf, stillKept, summarize, versionOf, withInput } from '@shared/passwords/logins'
import { parseOtp } from '@shared/passwords/otp'
import type { IpcEvents } from '@shared/ipc/contract'
import type { Cipher } from '../ai/SecretStore'
import type { FillLogin } from '../browser/types'
import { readJsonOrThrow } from '../../lib/jsonFile'
import { writeAtomic } from '../../lib/writeAtomic'

/** Who may open the passwords: the person at this Mac. */
export interface Authenticator {
  /** Touch ID can be asked right now (a Mac with a sensor, open). */
  touchId(): boolean
  /** Asks for Touch ID; true when it was the user. `reason` ends "Mindeck möchte …". */
  prompt(reason: string): Promise<boolean>
  /** Whether this is the Mac's login password. */
  password(password: string): Promise<boolean>
}

export interface PasswordServiceDeps {
  /** The store: one file, its logins encrypted by the system's keychain. */
  file: string
  /** The keychain (desktop); without it Mindeck keeps no passwords. */
  cipher?: Cipher
  /** Touch ID and the Mac's password (desktop); without them Mindeck keeps no passwords. */
  auth?: Authenticator
  publish<K extends 'passwords:changed' | 'passwords:prompts'>(event: K, payload: IpcEvents[K]): void
  /** Types a login into the tab's form (the browser); false when the tab has no form of that site now. */
  fill?: (tabId: string, login: FillLogin) => boolean
  /** The Touch ID question's words, in the user's language ("show your passwords"). */
  reason: () => string
  /** The paired devices, for their names — a device no longer paired loses its key. */
  devices?: () => Promise<{ id: string; name: string }[]>
  now?: () => number
}

interface Data {
  /** Which store this is: a phone's copy knows by it whether a login it misses here was deleted, or never was here. */
  store: string
  entries: PasswordEntry[]
  /** Sites the user said never to save a password for. */
  never: string[]
  /** Paired devices set up for the passwords: each one's key as a hash (the key itself stays on the device). */
  devices: { id: string; hash: string; added: number }[]
}

/** An offer to save, with what it would save (never leaves the core). */
interface Offer extends PasswordOffer {
  url: string
  password: string
}

/** How long the passwords stay open after the last look. */
export const UNLOCKED_MS = 5 * 60_000
/** A user name typed on a sign-in's first page still counts for its password page this long. */
const IDENTIFIER_MS = 10 * 60_000
/** Wrong Mac passwords in a row before the next try has to wait. */
const MAX_TRIES = 5
const TRY_AGAIN_MS = 60_000

function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

const hashOf = (key: string) => createHash('sha256').update(key).digest()

/**
 * Who asks, for the methods that take it: `undefined` is the desktop app (the
 * person at this Mac), else a paired device's id. Each has its own few minutes
 * open — a phone opening the passwords opens them for itself only.
 */
type Device = string | undefined

/**
 * Mindeck's password manager (modelled on Apple's Passwords): logins in one
 * file, encrypted by the system's keychain, opened with Touch ID or the Mac's
 * password for a few minutes at a time. The browser asks it what to fill and
 * offers what to save; passwords leave it only to be shown in the open
 * manager, typed into a page of their own site, or to the owner's own phone
 * (set up once with the Mac's password, then opened with its key behind Face
 * ID) — never for agents.
 */
export class PasswordService {
  private data?: Data
  private loading?: Promise<Data>
  private writing: Promise<void> = Promise.resolve()
  /** Until when the passwords are open, per caller ('' the desktop, else a device's id). */
  private readonly openUntil = new Map<string, number>()
  /** Tells the UI when the desktop's passwords lock again on their own. */
  private lockTimer?: NodeJS.Timeout
  /** Wrong passwords and keys in a row, per caller. */
  private readonly tries = new Map<string, { count: number; at: number }>()
  private readonly logins = new Map<string, LoginPrompt>()
  private offers: Offer[] = []
  private readonly identifiers = new Map<string, { site: string; username: string; at: number }>()

  constructor(private readonly deps: PasswordServiceDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private get available(): boolean {
    return !!this.deps.cipher && !!this.deps.auth
  }

  private locked(device?: Device): boolean {
    return this.now() >= (this.openUntil.get(device ?? '') ?? 0)
  }

  /** Open for another few minutes — after which the desktop's UI hears that they locked. */
  private keepOpen(device?: Device): void {
    this.openUntil.set(device ?? '', this.now() + UNLOCKED_MS)
    if (device !== undefined) return
    clearTimeout(this.lockTimer)
    this.lockTimer = setTimeout(() => void this.changed(), UNLOCKED_MS)
    this.lockTimer.unref()
  }

  /** As the caller sees it: a device has no Touch ID of the Mac's, and is set up or not. */
  async status(device?: Device): Promise<PasswordStatus> {
    if (!this.available) return { available: false, locked: true, touchId: false, count: 0 }
    const data = await this.load().catch(() => undefined)
    const count = data?.entries.filter((e) => !e.deleted).length ?? 0
    if (device === undefined) return { available: true, locked: this.locked(), touchId: this.deps.auth!.touchId(), count }
    const enrolled = !!data?.devices.some((d) => d.id === device)
    return { available: true, locked: this.locked(device), touchId: false, count, enrolled, ...(enrolled ? { store: data!.store } : {}) }
  }

  /**
   * Opens the passwords: with Touch ID, or (no `password` given otherwise) the Mac's login password.
   * Touch ID is the Mac's own — a device opens them with its key (unlockWithKey) or the Mac's password.
   */
  async unlock(password?: string, device?: Device): Promise<PasswordStatus> {
    const auth = this.need()
    if (password !== undefined) await this.checkPassword(password, device)
    else {
      if (device !== undefined || !auth.touchId()) throw coded('passwords-touch-id', 'Touch ID is not available — use the Mac’s password')
      if (!(await auth.prompt(this.deps.reason()))) throw coded('passwords-denied', 'Touch ID did not confirm it')
    }
    this.keepOpen(device)
    return device === undefined ? this.changed() : this.status(device)
  }

  /** A device opens its passwords with the key it was given when it was set up. */
  async unlockWithKey(key: string, device: string): Promise<PasswordStatus> {
    this.need()
    this.notTooMany(device)
    const mine = (await this.load()).devices.find((d) => d.id === device)
    if (!mine) throw coded('passwords-not-set-up', 'This device is not set up for the passwords')
    if (!timingSafeEqual(Buffer.from(mine.hash, 'hex'), hashOf(key))) this.wrong(device, 'That is not this device’s key')
    this.tries.delete(device)
    this.keepOpen(device)
    return this.status(device)
  }

  /**
   * Sets a paired device up, with the Mac's password once: its key, which it
   * keeps behind its own Face ID or fingerprint. Again: a new key, the old one void.
   */
  async enroll(password: string, device: string): Promise<PasswordEnrollment> {
    await this.checkPassword(password, device)
    const data = await this.load()
    const key = randomBytes(32).toString('base64url')
    data.devices = [...data.devices.filter((d) => d.id !== device), { id: device, hash: hashOf(key).toString('hex'), added: this.now() }]
    await this.write()
    this.keepOpen(device)
    return { key, status: await this.status(device) }
  }

  /** The devices set up for the passwords, by name. One that is no longer paired loses its key here. */
  async devices(): Promise<PasswordDevice[]> {
    const data = await this.open()
    const paired = await this.deps.devices?.().catch(() => undefined)
    if (!paired) return data.devices.map((d) => ({ id: d.id, name: d.id, added: d.added }))
    const names = new Map(paired.map((d) => [d.id, d.name]))
    const kept = data.devices.filter((d) => names.has(d.id))
    if (kept.length !== data.devices.length) {
      data.devices = kept
      await this.write(false)
    }
    return kept.map((d) => ({ id: d.id, name: names.get(d.id)!, added: d.added }))
  }

  /** A device's key taken back: the desktop's choice for any device (while open), a device's for itself. */
  async forgetDevice(id: string, device?: Device): Promise<void> {
    if (device !== undefined && device !== id) throw coded('passwords-not-yours', 'A device can only turn its own passwords off')
    const data = device === undefined ? await this.open() : await this.load()
    this.openUntil.delete(id)
    const before = data.devices.length
    data.devices = data.devices.filter((d) => d.id !== id)
    // Written only when a key went.
    await (data.devices.length < before ? this.write() : undefined)
  }

  /** Locks the passwords — on the desktop for every device as well (the person at the Mac locks them all). */
  async lock(device?: Device): Promise<PasswordStatus> {
    if (device !== undefined) {
      this.openUntil.delete(device)
      return this.status(device)
    }
    this.openUntil.clear()
    clearTimeout(this.lockTimer)
    return this.changed()
  }

  /** Every login, "Recently deleted" included, by name — with the security check's findings. */
  async list(device?: Device): Promise<PasswordSummary[]> {
    return summarize((await this.open(device)).entries)
  }

  async get(id: string, device?: Device): Promise<PasswordEntry> {
    const entry = this.find(await this.open(device), id)
    return { ...entry, urls: [...entry.urls] }
  }

  async save(input: PasswordInput, device?: Device): Promise<PasswordEntry> {
    const data = await this.open(device)
    const old = input.id ? this.find(data, input.id) : undefined
    const entry = withInput(input, this.now(), old, randomUUID)
    data.entries = old ? data.entries.map((e) => (e === old ? entry : e)) : [...data.entries, entry]
    await this.write()
    return { ...entry, urls: [...entry.urls] }
  }

  /** Whole logins at once, for the copy on the owner's phone (those it asks for that are gone are left out). */
  async readMany(ids: string[], device?: Device): Promise<PasswordEntry[]> {
    const wanted = new Set(ids)
    return (await this.open(device)).entries.filter((e) => wanted.has(e.id)).map((e) => ({ ...e, urls: [...e.urls] }))
  }

  /**
   * A login as the phone's copy has it, made or changed there while this Mac was away. `expected`: the version
   * it was made from (none: a new one); refused when it has another here by now.
   */
  async put(entry: PasswordEntry, expected?: string, device?: Device): Promise<PasswordEntry> {
    const data = await this.open(device)
    const old = data.entries.find((e) => e.id === entry.id)
    if ((old && versionOf(old)) !== expected) throw coded('conflict', 'This login was changed on the Mac meanwhile')
    if (entry.otp && !parseOtp(entry.otp)) throw coded('passwords-otp', 'That is no verification-code setup key')
    const stored = { ...entry, urls: [...entry.urls] }
    // Two clocks: whoever knows the old version must see that this is another.
    if (expected === versionOf(stored)) stored.updated += 1
    data.entries = old ? data.entries.map((e) => (e === old ? stored : e)) : [...data.entries, stored]
    await this.write()
    return { ...stored, urls: [...stored.urls] }
  }

  /** Into "Recently deleted" (DELETED_DAYS there, then gone). */
  remove(id: string, device?: Device): Promise<void> {
    return this.change(id, (e) => ({ ...e, deleted: this.now() }), device)
  }

  restore(id: string, device?: Device): Promise<void> {
    return this.change(id, ({ deleted: _, ...e }) => e, device)
  }

  /** Gone for good — only what is in "Recently deleted". */
  async purge(id: string, device?: Device): Promise<void> {
    const data = await this.open(device)
    const entry = this.find(data, id)
    if (!entry.deleted) throw coded('passwords-not-deleted', 'Only a deleted login can be removed for good')
    data.entries = data.entries.filter((e) => e !== entry)
    await this.write()
  }

  /** The verification codes as they are now. */
  async codes(device?: Device): Promise<PasswordCode[]> {
    return codesOf((await this.open(device)).entries, this.now())
  }

  /** A password export (Apple's Passwords, Chrome, Firefox, Bitwarden): new logins added, changed passwords updated. */
  async import(csv: string): Promise<PasswordImport> {
    const data = await this.open()
    const { logins, skipped } = importRows(csv)
    const result: PasswordImport = { added: 0, updated: 0, skipped }
    const now = this.now()
    for (const login of logins) {
      const site = login.urls[0] ? siteOf(login.urls[0]) : ''
      const same = data.entries.find((e) => !e.deleted && e.username === login.username && (e.urls[0] ? siteOf(e.urls[0]) : '') === site)
      if (!same) {
        data.entries.push({ id: randomUUID(), ...login, created: now, updated: now })
        result.added++
      } else if (same.password !== login.password || (login.otp && login.otp !== same.otp)) {
        Object.assign(same, { password: login.password, ...(login.otp ? { otp: login.otp } : {}), updated: now })
        result.updated++
      } else result.skipped++
    }
    if (result.added || result.updated) await this.write()
    return result
  }

  /** Every login (not the deleted ones) as Apple's Passwords exports them. */
  async export(): Promise<string> {
    const { entries } = await this.open()
    return exportCsv(entries.filter((e) => !e.deleted))
  }

  // ── The browser ─────────────────────────────────────────────────────────

  /** What the browser's bars show: forms with saved logins, and logins to save. */
  prompts(): PasswordPrompts {
    return {
      logins: [...this.logins.values()].map((l) => ({ ...l, accounts: l.accounts.map((a) => ({ ...a })) })),
      offers: this.offers.map(({ url: _url, password: _password, ...o }) => ({ ...o }))
    }
  }

  /** A tab shows a login form: its logins are offered (their user names — the passwords wait for Touch ID). */
  async pageForm(tabId: string, url: string): Promise<void> {
    const site = siteOf(url)
    if (!this.available || !site) return
    const data = await this.load().catch(() => undefined)
    if (!data) return
    const accounts = data.entries.filter((e) => !e.deleted && e.urls.some((u) => siteOf(u) === site)).map((e) => ({ id: e.id, username: e.username }))
    const before = JSON.stringify(this.logins.get(tabId) ?? null)
    if (accounts.length) this.logins.set(tabId, { tabId, site, accounts })
    else this.logins.delete(tabId)
    if (JSON.stringify(this.logins.get(tabId) ?? null) !== before) this.promptsChanged()
  }

  /** The user waved the tab's login bar away — or the page's form went. */
  dismissLogin(tabId: string): void {
    if (this.logins.delete(tabId)) this.promptsChanged()
  }

  /** A sign-in's first page was sent with this user name (its password comes on the next). */
  pageIdentifier(tabId: string, url: string, username: string): void {
    const site = siteOf(url)
    if (site && username) this.identifiers.set(tabId, { site, username, at: this.now() })
  }

  /** A login was sent in a tab: offered for saving when Mindeck does not have it (or has another password). */
  async pageSubmit(tabId: string, url: string, username: string, password: string): Promise<void> {
    const site = /^https?:\/\//i.test(url) ? siteOf(url) : ''
    if (!this.available || !site || !password) return
    const data = await this.load().catch(() => undefined)
    if (!data || data.never.includes(site)) return
    const earlier = this.identifiers.get(tabId)
    const user = username || (earlier && earlier.site === site && this.now() - earlier.at < IDENTIFIER_MS ? earlier.username : '')
    const saved = data.entries.find((e) => !e.deleted && e.username === user && e.urls.some((u) => siteOf(u) === site))
    if (saved?.password === password) return
    this.offers = [...this.offers.filter((o) => o.tabId !== tabId), { id: randomUUID(), tabId, site, username: user, update: !!saved, url, password }]
    this.promptsChanged()
  }

  /** The user answered "save this password?". Saving needs no Touch ID (as in Safari). */
  async answerOffer(id: string, answer: PasswordOfferAnswer): Promise<void> {
    const offer = this.offers.find((o) => o.id === id)
    if (!offer) return
    this.offers = this.offers.filter((o) => o !== offer)
    this.promptsChanged()
    if (answer === 'dismiss') return
    const data = await this.load()
    if (answer === 'never') {
      if (!data.never.includes(offer.site)) data.never.push(offer.site)
      return this.write()
    }
    const now = this.now()
    const saved = data.entries.find((e) => !e.deleted && e.username === offer.username && e.urls.some((u) => siteOf(u) === offer.site))
    if (saved) Object.assign(saved, { password: offer.password, updated: now })
    else data.entries.push({ id: randomUUID(), title: titleFor(offer.url), urls: [new URL(offer.url).origin], username: offer.username, password: offer.password, notes: '', created: now, updated: now })
    await this.write()
    // The form that was just used has a login now.
    await this.pageForm(offer.tabId, offer.url)
  }

  /** Types a saved login into the tab's form — after Touch ID when the passwords are locked. */
  async fill(tabId: string, id: string): Promise<void> {
    if (this.locked()) {
      const auth = this.need()
      if (!auth.touchId()) throw coded('passwords-locked', 'The passwords are locked')
      if (!(await auth.prompt(this.deps.reason()))) throw coded('passwords-denied', 'Touch ID did not confirm it')
      this.keepOpen()
      await this.changed()
    }
    const data = await this.open()
    const entry = this.find(data, id)
    const prompt = this.logins.get(tabId)
    if (entry.deleted || !prompt || !entry.urls.some((u) => siteOf(u) === prompt.site)) throw coded('passwords-wrong-site', 'This login is not for the page in that tab')
    if (!this.deps.fill?.(tabId, { site: prompt.site, username: entry.username, password: entry.password })) throw coded('passwords-no-form', 'The page has no login form right now')
  }

  /** A tab closed or left for another site: its bars go. */
  forgetTab(tabId: string): void {
    this.identifiers.delete(tabId)
    const had = this.logins.delete(tabId) || this.offers.some((o) => o.tabId === tabId)
    this.offers = this.offers.filter((o) => o.tabId !== tabId)
    if (had) this.promptsChanged()
  }

  // ── Inside ──────────────────────────────────────────────────────────────

  private need(): Authenticator {
    if (!this.available) throw coded('passwords-unavailable', 'Passwords are kept by the Mindeck desktop app only')
    return this.deps.auth!
  }

  /** The data, for a look while open — which keeps it open a while longer. */
  private async open(device?: Device): Promise<Data> {
    this.need()
    if (this.locked(device)) throw coded('passwords-locked', 'The passwords are locked')
    this.keepOpen(device)
    return this.load()
  }

  /** Whether this is the Mac's password — a few wrong ones in a row, and the next try waits a minute. */
  private async checkPassword(password: string, device?: Device): Promise<void> {
    this.notTooMany(device)
    if (!(await this.need().password(password))) this.wrong(device, 'That is not the password of this Mac')
    this.tries.delete(device ?? '')
  }

  private notTooMany(device?: Device): void {
    const tries = this.tries.get(device ?? '')
    if (tries && tries.count >= MAX_TRIES && this.now() - tries.at < TRY_AGAIN_MS) throw coded('passwords-wait', 'Too many wrong passwords — try again in a minute')
  }

  private wrong(device: Device, message: string): never {
    const who = device ?? ''
    this.tries.set(who, { count: (this.tries.get(who)?.count ?? 0) + 1, at: this.now() })
    throw coded('passwords-denied', message)
  }

  private find(data: Data, id: string): PasswordEntry {
    const entry = data.entries.find((e) => e.id === id)
    if (!entry) throw coded('passwords-not-found', 'There is no such login')
    return entry
  }

  private async change(id: string, fn: (e: PasswordEntry) => PasswordEntry, device?: Device): Promise<void> {
    const data = await this.open(device)
    const entry = this.find(data, id)
    data.entries = data.entries.map((e) => (e === entry ? fn(e) : e))
    await this.write()
  }

  private load(): Promise<Data> {
    if (this.data) return Promise.resolve(this.data)
    this.loading ??= (async () => {
      try {
        const stored = await readJsonOrThrow<{ data?: unknown }>(this.deps.file)
        let unnamed = false
        let data: Data = { store: randomUUID(), entries: [], never: [], devices: [] }
        if (typeof stored?.data === 'string') {
          let parsed: Partial<Data>
          try {
            parsed = JSON.parse(await this.deps.cipher!.decrypt(stored.data)) as Partial<Data>
          } catch {
            // Another keychain (a new Mac, a reset one): never written over — the file stays as it is.
            throw coded('passwords-unreadable', 'The saved passwords can’t be opened with this Mac’s keychain')
          }
          unnamed = typeof parsed.store !== 'string'
          data = {
            store: parsed.store ?? data.store,
            entries: Array.isArray(parsed.entries) ? parsed.entries : [],
            never: Array.isArray(parsed.never) ? parsed.never : [],
            devices: Array.isArray(parsed.devices) ? parsed.devices : []
          }
        }
        // "Recently deleted" keeps a login DELETED_DAYS.
        const kept = stillKept(data.entries, this.now())
        // Also once for a store from before it had a name of its own.
        const changed = kept.length !== data.entries.length || unnamed
        data.entries = kept
        this.data = data
        if (changed) await this.write(false)
        return data
      } finally {
        this.loading = undefined
      }
    })()
    return this.loading
  }

  /** One write at a time, each of the whole store, encrypted. */
  private write(announce = true): Promise<void> {
    const run = this.writing.then(async () => {
      const plain = JSON.stringify(this.data)
      await writeAtomic(this.deps.file, JSON.stringify({ version: 1, data: await this.deps.cipher!.encrypt(plain) }), 0o600)
    })
    this.writing = run.catch(() => {})
    return announce ? run.then(() => this.changed()).then(() => {}) : run
  }

  private changed(): Promise<PasswordStatus> {
    return this.status().then((s) => {
      this.deps.publish('passwords:changed', s)
      return s
    })
  }

  private promptsChanged(): void {
    this.deps.publish('passwords:prompts', this.prompts())
  }
}
