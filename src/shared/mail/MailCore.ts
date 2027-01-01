import type { IpcEvents } from '../ipc/contract'
import { toBase64 } from '../crypto/bytes'
import type {
  MailAccount,
  MailAccountInput,
  MailAccountUpdate,
  MailAddress,
  MailAttachmentChunk,
  MailDiscovery,
  MailDraft,
  MailDraftAttachment,
  MailDraftUpdate,
  MailEnvelope,
  MailFolder,
  MailFolderRole,
  MailList,
  MailMessage,
  MailMoveTarget,
  MailOutgoing,
  MailProjectItem,
  MailRule,
  MailServer
} from '../types/mail'
import { MAIL_CHUNK, ruleFor } from '../types/mail'
import { AccountSync, type AccountSyncDeps } from './AccountSync'
import { MailAccounts, type SecretsLike, type StoredAccount } from './accounts'
import { MailCache, type CachedEnvelope } from './cache'
import type { SeenAddress } from './contacts'
import { withCredentials } from './credentials'
import { mailError, toMailError } from './errors'
import type { MailPlatform } from './files'
import { previewOf, type ParsedMessage } from './html'
import { mailId, parseMailId, safeFileName, type MailRef } from './ids'
import { inlineImages } from './images'
import { providerById } from './providers'
import { matches, searchTerms } from './search'
import { threadKey, threadOf } from './threads'
import type { MailCredentials, MailTransport } from './types'
import { MailWriter } from './writer'

export type MailEvent = 'mail:changed' | 'mail:status' | 'mail:open' | 'mail:outbox'

export interface MailCoreDeps {
  /** Its files (the accounts, and a folder per account), and how messages are read and built here. */
  platform: MailPlatform
  secrets: SecretsLike
  publish: <K extends MailEvent>(channel: K, payload: IpcEvents[K]) => void
  transport: MailTransport
  discover: (email: string) => Promise<MailDiscovery>
  locale?: () => string
  /** For a mail's remote images. */
  fetch?: typeof fetch
  now?: () => number
  /** How long Undo holds a sent mail back (default 10 s). */
  undoMs?: number
  ahead?: AccountSyncDeps['ahead']
}

/** What the mail module keeps besides the accounts (`settings.json`). */
export interface MailPrefs {
  imagesFrom?: unknown
  /** Whose mail belongs to which project. */
  rules?: unknown
}

const SETTINGS = 'settings.json'

/** Bigger messages are not fetched to show (headers and the webmail are the way). */
const TOO_LARGE = 50 * 1024 * 1024

const ROLE_ORDER: MailFolderRole[] = ['inbox', 'flagged', 'drafts', 'sent', 'archive', 'all', 'junk', 'trash']

/**
 * E-mail in Mindeck (docs/MAIL_PLAN.md): the user's accounts, each kept in sync by an AccountSync (IMAP),
 * its mail cached in files. Behind the mail:* channels, in the core and on a phone that works by itself;
 * passwords never leave it, the HTML it hands out is safe already.
 */
export class MailCore {
  protected readonly store: MailAccounts
  protected syncs = new Map<string, AccountSync>()
  private caches = new Map<string, MailCache>()
  /** Senders whose remote images are shown. */
  private imagesFrom = new Set<string>()
  private mailRules: MailRule[] = []
  /** The attachment being read piece by piece (`mail:attachmentRead`): parsed once, not for every piece. */
  private reading?: { key: string; filename: string; contentType: string; content: Uint8Array }
  protected readonly writer: MailWriter

  constructor(private readonly core: MailCoreDeps) {
    this.store = new MailAccounts(core.platform.files, core.secrets)
    this.writer = new MailWriter({
      platform: core.platform,
      account: (id) => this.store.get(id),
      accounts: () => this.store.list(),
      credentials: (id, fresh) => this.credentials(this.account(id), fresh),
      sync: (id) => this.sync(id),
      original: (id) => this.original(id),
      mark: (id, flag) => this.mark(id, flag),
      seen: () => this.seenAddresses(),
      transport: core.transport,
      publish: (outgoing) => core.publish('mail:outbox', outgoing),
      locale: () => (core.locale?.() === 'de' ? 'de' : 'en'),
      now: () => this.now(),
      undoMs: core.undoMs
    })
  }

  protected now(): number {
    return this.core.now?.() ?? Date.now()
  }

  protected account(id: string): StoredAccount {
    const account = this.store.get(id)
    if (!account) throw mailError('mail-unknown-account', 'There is no such mail account')
    return account
  }

  /** How an account signs in now. */
  protected async credentials(account: StoredAccount, _fresh?: boolean): Promise<MailCredentials | undefined> {
    const password = await this.store.password(account.id)
    return password === undefined ? undefined : { username: account.username, password }
  }

  /** New unread mail arrived in an inbox; `first`: the newest one's id. */
  protected onNew(_account: StoredAccount, _first: string, _envelopes: CachedEnvelope[]): void {}

  /** An account goes, or signs in with a password from now on: what was kept to sign in otherwise goes too. */
  protected forgetSignIn(_account: StoredAccount): void {}

  async init(): Promise<void> {
    // Unreadable right now: no account syncs until the next start — and none is lost (the store loads again before a change).
    await this.store.load().catch((err: unknown) => console.error('[mail] the accounts could not be read:', err))
    this.readPrefs((await this.core.platform.files.readJson<MailPrefs>(SETTINGS).catch(() => undefined)) ?? {})
    for (const account of this.store.list()) await this.startSync(account)
    // After the syncs: mail that was waiting to go when the app quit goes now.
    await this.writer.init()
  }

  protected async startSync(account: StoredAccount): Promise<void> {
    const cache = new MailCache(this.core.platform.files.within(account.id))
    await cache.load()
    const sync = new AccountSync({
      account,
      credentials: (fresh) => this.credentials(account, fresh),
      transport: this.core.transport,
      cache,
      parse: this.core.platform.parse,
      ahead: this.core.ahead,
      onStatus: (status) => this.core.publish('mail:status', { accountId: account.id, status }),
      onChanged: (folder) => this.core.publish('mail:changed', { accountId: account.id, folder }),
      onNew: (path, envelopes) => this.onNew(account, mailId({ accountId: account.id, path, uidValidity: cache.folder(path)!.meta.uidValidity, uid: envelopes[0].uid }), envelopes),
      onOnline: () => this.writer.online(account.id),
      now: this.core.now
    })
    this.syncs.set(account.id, sync)
    this.caches.set(account.id, cache)
    sync.start()
  }

  rules(): MailRule[] {
    return this.mailRules
  }

  /** An address or a domain (`@example.com`) to a project, or (null) to none. */
  async setRule(from: string, projectId: string | null): Promise<MailRule[]> {
    const key = from.trim().toLowerCase()
    this.mailRules = [...this.mailRules.filter((r) => r.from !== key), ...(projectId === null ? [] : [{ from: key, projectId }])]
    await this.savePrefs()
    return this.mailRules
  }

  /** The project a sender's mail belongs to: by the address, else by its domain. */
  projectOf(address?: string): string | undefined {
    return ruleFor(this.mailRules, address)?.projectId
  }

  /** The projects' mail (one project's, or all): each conversation once, newest first. */
  projectMail(projectId?: string, limit = 50): MailProjectItem[] {
    const latest = new Map<string, MailProjectItem>()
    const lastWord = new Map<string, number>()
    const own = new Set(this.store.list().map((a) => a.email.toLowerCase()))
    for (const [accountId, cache] of this.caches) {
      const sync = this.sync(accountId)
      const skip = new Set([sync.role('junk'), sync.role('trash'), sync.role('drafts')])
      for (const [path, folder] of cache.all()) {
        if (skip.has(path)) continue
        for (const env of folder.items.values()) {
          const mail = this.toEnvelope(accountId, path, folder.meta.uidValidity, env)
          const key = `${accountId}:${mail.threadId}`
          if (mail.from && own.has(mail.from.address.toLowerCase())) {
            lastWord.set(key, Math.max(lastWord.get(key) ?? 0, mail.date))
            continue
          }
          const project = this.projectOf(mail.from?.address)
          if (!project || (projectId !== undefined && project !== projectId)) continue
          if ((latest.get(key)?.mail.date ?? -1) < mail.date) latest.set(key, { projectId: project, mail, open: !mail.answered })
        }
      }
    }
    return [...latest]
      .map(([key, item]) => ({ ...item, open: item.open && (lastWord.get(key) ?? 0) < item.mail.date }))
      .sort((a, b) => b.mail.date - a.mail.date)
      .slice(0, limit)
  }

  /** What was kept of the settings; whatever isn't as it should be counts as not set. */
  protected readPrefs(prefs: MailPrefs): void {
    if (Array.isArray(prefs.imagesFrom)) this.imagesFrom = new Set(prefs.imagesFrom.filter((a): a is string => typeof a === 'string'))
    if (Array.isArray(prefs.rules)) this.mailRules = (prefs.rules as MailRule[]).filter((r) => typeof r?.from === 'string' && typeof r.projectId === 'string')
  }

  protected prefs(): MailPrefs {
    return { imagesFrom: [...this.imagesFrom], rules: this.mailRules }
  }

  protected savePrefs(): Promise<void> {
    return this.core.platform.files.write(SETTINGS, JSON.stringify(this.prefs()))
  }

  protected sync(accountId: string): AccountSync {
    const sync = this.syncs.get(accountId)
    if (!sync) throw mailError('mail-unknown-account', 'There is no such mail account')
    return sync
  }

  private cache(accountId: string): MailCache {
    this.sync(accountId)
    return this.caches.get(accountId) as MailCache
  }

  protected toAccount(stored: StoredAccount): MailAccount {
    const hint = stored.provider ? providerById(stored.provider) : undefined
    // (What a password would need is no news for one signed in with its provider.)
    return { ...stored, ...(stored.oauth ? {} : { hint: hint?.hint, help: hint?.help }), status: this.syncs.get(stored.id)?.status ?? { state: 'connecting' } }
  }

  accounts(): MailAccount[] {
    return this.store.list().map((a) => this.toAccount(a))
  }

  discover(email: string): Promise<MailDiscovery> {
    return this.core.discover(email)
  }

  /** The sync (again) with what the account signs in with now; its cache stays. */
  protected async restart(account: StoredAccount): Promise<void> {
    await this.syncs.get(account.id)?.stop()
    this.syncs.delete(account.id)
    await this.startSync(account)
  }

  /** Signs in to both servers once: what fails, fails here — with the reason the app explains. */
  protected async check(account: StoredAccount, credentials: MailCredentials): Promise<void> {
    try {
      const session = await this.core.transport.connect(account.imap, credentials)
      await session.close()
      await this.core.transport.verifySmtp(account.smtp, credentials)
    } catch (err) {
      throw toMailError(err)
    }
  }

  async addAccount(input: MailAccountInput): Promise<MailAccount> {
    const email = input.email.trim()
    if (this.store.list().some((a) => a.email.toLowerCase() === email.toLowerCase())) throw mailError('mail-exists', 'This account is set up already')
    const found = input.imap && input.smtp ? undefined : await this.discover(email)
    const imap = input.imap ?? found?.imap
    const smtp = input.smtp ?? found?.smtp
    if (!imap || !smtp) throw mailError('mail-unreachable', 'The servers for this address were not found — enter them')
    const account: StoredAccount = {
      id: this.core.platform.uuid(),
      name: input.name?.trim() || email,
      email,
      username: input.username ?? found?.username ?? email,
      imap,
      smtp,
      provider: found?.provider,
      added: this.now()
    }
    await this.check(account, { username: account.username, password: input.password })
    await this.store.save(account, input.password)
    await this.startSync(account)
    return this.toAccount(account)
  }

  async updateAccount(update: MailAccountUpdate): Promise<MailAccount> {
    const current = this.store.get(update.id)
    if (!current) throw mailError('mail-unknown-account', 'There is no such mail account')
    const account: StoredAccount = {
      ...current,
      name: update.name?.trim() || current.name,
      signature: update.signature === undefined ? current.signature : update.signature.trim() || undefined,
      username: update.username ?? current.username,
      imap: update.imap ?? current.imap,
      smtp: update.smtp ?? current.smtp
    }
    // Signing in again only for what it changes: a new name is no reason.
    const same = (a: MailServer, b: MailServer): boolean => a.host === b.host && a.port === b.port && a.security === b.security
    const signIn = update.password !== undefined || account.username !== current.username || !same(account.imap, current.imap) || !same(account.smtp, current.smtp)
    if (signIn) {
      // (A password typed in for an account signed in with its provider: from now on that one counts.)
      if (update.password !== undefined) {
        delete account.oauth
        this.forgetSignIn(account)
      }
      const get = async (fresh?: boolean): Promise<MailCredentials | undefined> => (update.password === undefined ? this.credentials(account, fresh) : { username: account.username, password: update.password })
      await withCredentials(get, (credentials) => this.check(account, credentials))
    }
    await this.store.save(account, update.password)
    if (!signIn) return this.toAccount(account)
    // Signed in with something new: the sync starts over with it (its cache stays).
    await this.restart(account)
    return this.toAccount(account)
  }

  async removeAccount(id: string): Promise<void> {
    const sync = this.sync(id)
    const account = this.account(id)
    await sync.stop()
    await this.caches.get(id)?.destroy()
    this.syncs.delete(id)
    this.caches.delete(id)
    await this.writer.removeAccount(id)
    await this.store.remove(id)
    this.forgetSignIn(account)
    this.core.publish('mail:changed', { accountId: id })
  }

  async syncNow(accountId?: string, folder?: string): Promise<void> {
    if (accountId) return this.sync(accountId).syncNow(folder)
    await Promise.all([...this.syncs.values()].map((s) => s.syncNow()))
  }

  /** The machine woke up: every account connects again at once. */
  resume(): void {
    for (const sync of this.syncs.values()) sync.resume()
  }

  folders(accountId: string): MailFolder[] {
    const cache = this.cache(accountId)
    const order = (role?: MailFolderRole): number => (role ? ROLE_ORDER.indexOf(role) : ROLE_ORDER.length)
    return cache
      .folderList()
      .filter((f) => f.selectable)
      .map((f) => ({
        accountId,
        path: f.path,
        name: f.name,
        role: f.role,
        depth: f.delimiter ? f.path.split(f.delimiter).length - 1 : 0,
        unread: f.unread,
        total: f.total
      }))
      .sort((a, b) => order(a.role) - order(b.role) || a.path.localeCompare(b.path))
  }

  private toEnvelope(accountId: string, path: string, uidValidity: string, env: CachedEnvelope): MailEnvelope {
    return {
      id: mailId({ accountId, path, uidValidity, uid: env.uid }),
      accountId,
      folder: path,
      threadId: threadKey(env, path),
      messageId: env.messageId,
      from: env.from,
      to: env.to,
      cc: env.cc,
      subject: env.subject,
      date: env.date,
      preview: env.preview.trim(),
      seen: env.flags.includes('\\Seen'),
      flagged: env.flags.includes('\\Flagged'),
      answered: env.flags.includes('\\Answered'),
      hasAttachments: env.attachments,
      size: env.size
    }
  }

  private pathOf(accountId: string, folder?: string, role?: MailFolderRole): string {
    if (folder) return folder
    const sync = this.sync(accountId)
    const path = role === 'inbox' || !role ? sync.inbox : sync.role(role)
    if (!path) throw mailError('mail-no-folder', `This account has no ${role} folder`)
    return path
  }

  /** A folder's messages, newest first: from the cache — synced first if it never was, older ones fetched when the page reaches them. */
  async list(req: { accountId: string; folder?: string; role?: MailFolderRole; before?: number; beforeId?: string; limit?: number }): Promise<MailList> {
    const limit = req.limit ?? 50
    if (req.accountId === 'all') {
      const lists = await Promise.all([...this.syncs.keys()].map((accountId) => this.list({ ...req, accountId, folder: undefined, role: req.role ?? 'inbox' }).catch(() => ({ items: [], more: false }))))
      const items = lists
        .flatMap((l) => l.items)
        .sort((a, b) => b.date - a.date || a.accountId.localeCompare(b.accountId))
        .slice(0, limit)
      return { items, more: lists.some((l) => l.more) || lists.reduce((n, l) => n + l.items.length, 0) > limit }
    }
    const sync = this.sync(req.accountId)
    const cache = this.cache(req.accountId)
    const path = this.pathOf(req.accountId, req.folder, req.role)
    if (!cache.folder(path) && sync.online) await sync.syncFolder(path)
    // Mail of the same second goes on after the last one shown, in the list's own order (UID, then account).
    const cursor = req.beforeId ? parseMailId(req.beforeId) : null
    const past = (e: CachedEnvelope): boolean => {
      if (req.before === undefined || e.date < req.before) return true
      if (e.date > req.before || !cursor) return false
      return cursor.accountId === req.accountId ? e.uid < cursor.uid : req.accountId.localeCompare(cursor.accountId) > 0
    }
    const page = (): { items: CachedEnvelope[]; older: number } => {
      const all = [...(cache.folder(path)?.items.values() ?? [])].filter(past).sort((a, b) => b.date - a.date || b.uid - a.uid)
      return { items: all.slice(0, limit), older: all.length - limit }
    }
    let { items, older } = page()
    // The page goes past what is cached (or there is nothing newer at all): older ones from the server, if it has any.
    if (older < 0 && sync.online && (req.before !== undefined || !items.length) && (await sync.loadOlder(path).catch(() => false))) ({ items, older } = page())
    const folder = cache.folder(path)
    const uidValidity = folder?.meta.uidValidity ?? ''
    return { items: items.map((e) => this.toEnvelope(req.accountId, path, uidValidity, e)), more: older > 0 || (!!folder && !folder.meta.complete) }
  }

  private ref(id: string): MailRef {
    const ref = parseMailId(id)
    if (!ref || !this.syncs.has(ref.accountId)) throw mailError('mail-not-found', 'There is no such message')
    return ref
  }

  /** A message's conversation, oldest first: in the account's cached folders (Sent with them). */
  thread(id: string): MailEnvelope[] {
    const ref = this.ref(id)
    const cache = this.cache(ref.accountId)
    const all = cache.all().flatMap(([path, folder]) => [...folder.items.values()].map((env) => ({ ...env, path, uidValidity: folder.meta.uidValidity })))
    const target = all.find((e) => e.path === ref.path && e.uid === ref.uid && e.uidValidity === ref.uidValidity)
    if (!target) throw mailError('mail-not-found', 'There is no such message')
    // A message in two folders (Gmail's All Mail and Inbox) shows once.
    const seen = new Set<string>()
    return threadOf(target, all)
      .sort((a, b) => a.date - b.date)
      .filter((e) => {
        const key = e.messageId ?? `${e.path}:${e.uid}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      .map((e) => this.toEnvelope(ref.accountId, e.path, e.uidValidity, e))
  }

  async message(id: string, images = false): Promise<MailMessage> {
    const ref = this.ref(id)
    const sync = this.sync(ref.accountId)
    const cache = this.cache(ref.accountId)
    const folder = cache.folder(ref.path)
    if (folder && folder.meta.uidValidity !== ref.uidValidity) throw mailError('mail-gone', 'This message is no longer there')
    const env = folder?.items.get(ref.uid)
    const base = (e: CachedEnvelope): MailEnvelope => this.toEnvelope(ref.accountId, ref.path, ref.uidValidity, e)
    if (env && env.size > TOO_LARGE) return { ...base(env), replyTo: [], bcc: [], text: '', images: 'none', attachments: [], tooLarge: true }
    const source = await sync.source(ref.path, ref.uid)
    if (!source) throw mailError('mail-gone', 'This message is no longer there')
    const parsed = await this.core.platform.parse(source)
    if (env && !env.preview.trim()) cache.setPreview(ref.path, ref.uid, previewOf(parsed.text) || ' ')
    const envelope = base(
      env ?? {
        uid: ref.uid,
        messageId: parsed.messageId,
        inReplyTo: parsed.inReplyTo,
        references: parsed.references,
        from: parsed.from,
        to: parsed.to,
        cc: parsed.cc,
        subject: parsed.subject,
        date: parsed.date ?? 0,
        flags: [],
        size: source.length,
        attachments: parsed.attachments.some((a) => !a.inline),
        preview: previewOf(parsed.text)
      }
    )
    const allowed = images || (!!parsed.from && this.imagesFrom.has(parsed.from.address.toLowerCase()))
    const html = parsed.html && allowed && parsed.remoteImages ? await inlineImages(parsed.html, { fetch: this.core.fetch }) : parsed.html
    return {
      ...envelope,
      replyTo: parsed.replyTo,
      bcc: parsed.bcc,
      html,
      text: parsed.text,
      images: parsed.remoteImages ? (allowed ? 'shown' : 'blocked') : 'none',
      attachments: parsed.attachments,
      unsubscribe: parsed.unsubscribe
    }
  }

  /** The ids by account and folder (one server command per folder). */
  private grouped(ids: string[]): { accountId: string; path: string; uids: number[] }[] {
    const groups = new Map<string, { accountId: string; path: string; uids: number[] }>()
    for (const id of ids) {
      const ref = this.ref(id)
      const now = this.cache(ref.accountId).folder(ref.path)?.meta.uidValidity
      // The folder started over since the app got this id: its UID may be another message now.
      if (now !== undefined && now !== ref.uidValidity) throw mailError('mail-gone', 'This message is no longer there')
      const key = JSON.stringify([ref.accountId, ref.path])
      const group = groups.get(key) ?? { accountId: ref.accountId, path: ref.path, uids: [] }
      group.uids.push(ref.uid)
      groups.set(key, group)
    }
    return [...groups.values()]
  }

  flag(ids: string[], seen?: boolean, flagged?: boolean): void {
    const add = [...(seen === true ? ['\\Seen'] : []), ...(flagged === true ? ['\\Flagged'] : [])]
    const remove = [...(seen === false ? ['\\Seen'] : []), ...(flagged === false ? ['\\Flagged'] : [])]
    if (!add.length && !remove.length) return
    for (const g of this.grouped(ids)) this.sync(g.accountId).flag(g.path, g.uids, add, remove)
  }

  /** Archive is Gmail's All Mail where there is no Archive folder. */
  move(ids: string[], to: MailMoveTarget): void {
    for (const g of this.grouped(ids)) {
      const sync = this.sync(g.accountId)
      const target = typeof to === 'object' ? to.folder : (sync.role(to) ?? (to === 'archive' && sync.gmail ? sync.role('all') : to === 'inbox' ? sync.inbox : sync.gmail ? undefined : { role: to }))
      if (!target) throw mailError('mail-no-folder', `This account has no ${String(to)} folder`)
      if (target !== g.path) sync.move(g.path, g.uids, target)
    }
  }

  /** Messages in the Trash gone for good; from anywhere else nothing goes this way. */
  remove(ids: string[]): void {
    const groups = this.grouped(ids).map((g) => ({ ...g, sync: this.sync(g.accountId), uidValidity: this.cache(g.accountId).folder(g.path)?.meta.uidValidity }))
    if (groups.some((g) => g.uidValidity === undefined || g.sync.role('trash') !== g.path)) throw mailError('mail-not-in-trash', 'Only messages in the Trash can be deleted for good')
    for (const g of groups) g.sync.expunge(g.path, g.uidValidity!, g.uids)
  }

  /** The cache first (every word in subject, people or preview), then the servers; one message once, newest first. */
  async search(query: string, accountId?: string): Promise<MailEnvelope[]> {
    const terms = searchTerms(query)
    if (!terms.length) return []
    const ids = accountId ? [accountId] : [...this.syncs.keys()]
    const hits = new Map<string, MailEnvelope>()
    const add = (env: MailEnvelope): void => {
      const key = `${env.accountId}:${env.messageId ?? env.id}`
      if (!hits.has(key)) hits.set(key, env)
    }
    for (const id of ids) {
      for (const [path, folder] of this.cache(id).all()) {
        for (const env of folder.items.values()) if (matches(env, terms)) add(this.toEnvelope(id, path, folder.meta.uidValidity, env))
      }
    }
    const remote = await Promise.all(ids.map((id) => this.sync(id).searchServer(query).catch(() => [])))
    ids.forEach((id, i) => {
      for (const hit of remote[i]) add(this.toEnvelope(id, hit.path, hit.uidValidity, hit.env))
    })
    return [...hits.values()].sort((a, b) => b.date - a.date).slice(0, 200)
  }

  /** An attachment's name, type and bytes. */
  protected async attachmentOf(id: string, part: string): Promise<{ filename: string; contentType: string; content: Uint8Array }> {
    const ref = this.ref(id)
    const source = await this.sync(ref.accountId).source(ref.path, ref.uid)
    if (!source) throw mailError('mail-gone', 'This message is no longer there')
    const parsed = await this.core.platform.parse(source)
    const index = Number(part)
    const info = parsed.attachments[index]
    if (!info) throw mailError('mail-not-found', 'There is no such attachment')
    return { filename: safeFileName(info.filename), contentType: info.contentType, content: parsed.files[index] }
  }

  /** An attachment for another device (the phone shows or shares it), a piece at a time. */
  async attachmentRead(id: string, part: string, offset = 0): Promise<MailAttachmentChunk> {
    const key = `${id}/${part}`
    const file = this.reading?.key === key ? this.reading : { key, ...(await this.attachmentOf(id, part)) }
    const data = file.content.subarray(offset, offset + MAIL_CHUNK)
    const eof = offset + data.length >= file.content.length
    // Kept for the next piece; let go with the last one.
    this.reading = eof ? undefined : file
    return { filename: file.filename, contentType: file.contentType, size: file.content.length, data: toBase64(data), eof }
  }

  async allowImages(address: string): Promise<void> {
    this.imagesFrom.add(address.trim().toLowerCase())
    await this.savePrefs()
  }

  /** A message to answer, forward or go on writing: where it is, and what it says. */
  private async original(id: string): Promise<{ ref: MailRef; parsed: ParsedMessage }> {
    const ref = this.ref(id)
    const folder = this.cache(ref.accountId).folder(ref.path)
    if (folder && folder.meta.uidValidity !== ref.uidValidity) throw mailError('mail-gone', 'This message is no longer there')
    const source = await this.sync(ref.accountId).source(ref.path, ref.uid)
    if (!source) throw mailError('mail-gone', 'This message is no longer there')
    return { ref, parsed: await this.core.platform.parse(source) }
  }

  private mark(id: string, flag: string): void {
    const ref = this.ref(id)
    this.sync(ref.accountId).flag(ref.path, [ref.uid], [flag], [])
  }

  /** The people in the cached mail: who wrote (every folder but Sent), who was written to (Sent). */
  private seenAddresses(): SeenAddress[] {
    const seen: SeenAddress[] = []
    for (const [accountId, cache] of this.caches) {
      const sent = this.sync(accountId).role('sent')
      for (const [path, folder] of cache.all()) {
        for (const env of folder.items.values()) {
          const people = path === sent ? [...env.to, ...env.cc] : env.from ? [env.from] : []
          for (const a of people) seen.push({ ...a, date: env.date })
        }
      }
    }
    return seen
  }

  compose(req: { accountId?: string; reply?: { id: string; kind: 'reply' | 'replyAll' | 'forward' }; draft?: string }): Promise<MailDraft> {
    return this.writer.compose(req)
  }

  saveDraft(update: MailDraftUpdate): Promise<MailDraft> {
    return this.writer.saveDraft(update)
  }

  attachPiece(draftId: string, upload: string, offset: number, data: string): void {
    this.writer.attachPiece(draftId, upload, offset, data)
  }

  attach(draftId: string, filename: string, contentType: string | undefined, data: string, upload?: string): Promise<MailDraftAttachment> {
    return this.writer.attach(draftId, filename, contentType, data, upload)
  }

  discardDraft(id: string): Promise<void> {
    return this.writer.discardDraft(id)
  }

  send(update: MailDraftUpdate): Promise<MailOutgoing> {
    return this.writer.send(update)
  }

  undoSend(id: string): Promise<MailDraft> {
    return this.writer.undoSend(id)
  }

  /** What waits for Undo goes now. */
  flush(): Promise<void> {
    return this.writer.flush()
  }

  outbox(): MailOutgoing[] {
    return this.writer.outboxList()
  }

  contacts(query: string, limit?: number): MailAddress[] {
    return this.writer.suggest(query, limit)
  }

  async dispose(): Promise<void> {
    this.reading = undefined
    this.writer.dispose()
    await Promise.all([...this.syncs.values()].map((s) => s.stop()))
  }
}
