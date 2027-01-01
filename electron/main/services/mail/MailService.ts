import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import type { IpcEvents } from '@shared/ipc/contract'
import type {
  MailAccount,
  MailAgent,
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
  MailPushSettings,
  MailProjectItem,
  MailRule,
  MailServer,
  MailSignInRequest
} from '@shared/types/mail'
import { MAIL_AGENTS, MAIL_CHUNK, ruleFor } from '@shared/types/mail'
import type { PushNotice } from '@shared/types/cloud'
import { writeAtomic } from '../../lib/writeAtomic'
import { AccountSync } from './AccountSync'
import { MailAccounts, type SecretsLike, type StoredAccount } from './accounts'
import { MailCache, type CachedEnvelope } from './cache'
import { withCredentials } from './credentials'
import { discover as discoverServers } from './discover'
import { mailError, toMailError } from './errors'
import { mailId, parseMailId, safeFileName, type MailRef } from './ids'

export { safeFileName }
import { imapTransport } from './imap'
import { inlineImages } from './images'
import { parseMessage, previewOf } from './parse'
import { OAuthSessions, revoke, signIn, type OAuthClients } from './oauth'
import { providerById, providerByOAuth } from './providers'
import { matches, searchTerms } from './search'
import { threadKey, threadOf } from './threads'
import type { MailCredentials, MailTransport } from './types'
import type { SeenAddress } from './contacts'
import { MailWriter } from './writer'

type MailEvent = 'mail:changed' | 'mail:status' | 'mail:open' | 'mail:outbox'

/** Where a project keeps the attachments filed there. */
export const PROJECT_ATTACHMENTS = 'mail-attachments'

export interface MailServiceDeps {
  /** `data/mail`: the accounts, and a folder per account (its cache). */
  dir: string
  secrets: SecretsLike
  publish: <K extends MailEvent>(channel: K, payload: IpcEvents[K]) => void
  /** A desktop notification; clicked, it runs `onClick`. */
  notify?: (title: string, body: string, onClick?: () => void) => void
  locale?: () => string
  transport?: MailTransport
  discover?: (email: string) => Promise<MailDiscovery>
  /** For a mail's remote images, and to sign in with a provider. */
  fetch?: typeof fetch
  /** Mindeck's registrations for "Sign in with …" (default: none — not offered). */
  oauthClients?: OAuthClients
  /** Opens a page in the system's browser. */
  openExternal?: (url: string) => Promise<void>
  openPath?: (path: string) => Promise<void>
  /** A project (its folder is where attachments are filed). */
  projectById?: (projectId: string) => { path: string } | undefined
  /** Where saved attachments go (default: ~/Downloads). */
  downloads?: string
  now?: () => number
  /** How long Undo holds a sent mail back (default 10 s). */
  undoMs?: number
  /** A push to the phone (Mindeck Cloud; PushService sends it only while Mindeck is in the background). */
  push?: (notice: PushNotice) => void
  /** Signed in to a Mindeck account: pushes can reach the phone. */
  signedIn?: () => Promise<boolean>
}

/** What the mail module keeps besides the accounts (`data/mail/settings.json`). */
interface MailPrefs {
  imagesFrom: string[]
  /** Pushes for new mail (default on). */
  push?: boolean
  /** With sender and subject (default off: they would pass through Mindeck Cloud and Apple/Google). */
  pushContent?: boolean
  /** Agents that may read mail (default: none — what they read goes to their AI provider). */
  agents?: MailAgent[]
  /** Whose mail belongs to which project. */
  rules?: MailRule[]
}

/** Bigger messages are not fetched to show (headers and the webmail are the way). */
const TOO_LARGE = 50 * 1024 * 1024

const ROLE_ORDER: MailFolderRole[] = ['inbox', 'flagged', 'drafts', 'sent', 'archive', 'all', 'junk', 'trash']


/**
 * E-mail in Mindeck (docs/MAIL_PLAN.md): the user's accounts, each kept in sync by an
 * AccountSync (IMAP), its mail cached in files. Behind the mail:* channels; passwords
 * never leave it, the HTML it hands out is safe already.
 */
export class MailService {
  private readonly store: MailAccounts
  private syncs = new Map<string, AccountSync>()
  private caches = new Map<string, MailCache>()
  /** Senders whose remote images are shown. */
  private imagesFrom = new Set<string>()
  private pushPrefs: Pick<MailPrefs, 'push' | 'pushContent'> = {}
  private mailAgents = new Set<MailAgent>()
  private mailRules: MailRule[] = []
  /** The attachment being read piece by piece (`mail:attachmentRead`): parsed once, not for every piece. */
  private reading?: { key: string; filename: string; contentType: string; content: Buffer }
  private readonly transport: MailTransport
  private readonly oauth: OAuthSessions
  private readonly fetcher: typeof fetch
  /** "Sign in with …" waiting for the browser: one at a time. */
  private signingIn?: AbortController
  private readonly writer: MailWriter

  constructor(private readonly deps: MailServiceDeps) {
    this.store = new MailAccounts(join(deps.dir, 'accounts.json'), deps.secrets)
    this.transport = deps.transport ?? imapTransport
    this.fetcher = deps.fetch ?? fetch
    this.oauth = new OAuthSessions({
      clients: deps.oauthClients ?? {},
      fetch: this.fetcher,
      now: () => this.now(),
      load: (id) => this.store.password(id),
      save: (id, token) => this.store.setPassword(id, token)
    })
    this.writer = new MailWriter({
      dir: deps.dir,
      account: (id) => this.store.get(id),
      accounts: () => this.store.list(),
      credentials: (id, fresh) => this.credentials(this.account(id), fresh),
      sync: (id) => this.sync(id),
      original: (id) => this.original(id),
      mark: (id, flag) => this.mark(id, flag),
      seen: () => this.seenAddresses(),
      transport: this.transport,
      publish: (outgoing) => deps.publish('mail:outbox', outgoing),
      locale: () => (deps.locale?.() === 'de' ? 'de' : 'en'),
      now: () => this.now(),
      undoMs: deps.undoMs
    })
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private account(id: string): StoredAccount {
    const account = this.store.get(id)
    if (!account) throw mailError('mail-unknown-account', 'There is no such mail account')
    return account
  }

  /** How an account signs in now: its password, or an access token (renewed when it is due). */
  private async credentials(account: StoredAccount, fresh?: boolean): Promise<MailCredentials | undefined> {
    const { username } = account
    if (account.oauth) {
      const accessToken = await this.oauth.access(account.id, account.oauth, fresh)
      return accessToken === undefined ? undefined : { username, accessToken }
    }
    const password = await this.store.password(account.id)
    return password === undefined ? undefined : { username, password }
  }

  private get settingsFile(): string {
    return join(this.deps.dir, 'settings.json')
  }

  async init(): Promise<void> {
    await mkdir(this.deps.dir, { recursive: true, mode: 0o700 })
    // Unreadable right now: no account syncs until the next start — and none is lost (the store loads again before a change).
    await this.store.load().catch((err: unknown) => console.error('[mail] the accounts could not be read:', err))
    try {
      const settings = JSON.parse(await readFile(this.settingsFile, 'utf8')) as { imagesFrom?: unknown; push?: unknown; pushContent?: unknown; agents?: unknown; rules?: unknown }
      if (Array.isArray(settings.imagesFrom)) this.imagesFrom = new Set(settings.imagesFrom.filter((a): a is string => typeof a === 'string'))
      if (Array.isArray(settings.agents)) this.mailAgents = new Set(MAIL_AGENTS.filter((a) => (settings.agents as unknown[]).includes(a)))
      if (Array.isArray(settings.rules)) this.mailRules = (settings.rules as MailRule[]).filter((r) => typeof r?.from === 'string' && typeof r.projectId === 'string')
      if (typeof settings.push === 'boolean') this.pushPrefs.push = settings.push
      if (typeof settings.pushContent === 'boolean') this.pushPrefs.pushContent = settings.pushContent
    } catch {
      // none yet
    }
    for (const account of this.store.list()) await this.startSync(account)
    // After the syncs: mail that was waiting to go when the app quit goes now.
    await this.writer.init()
  }

  private async startSync(account: StoredAccount): Promise<void> {
    const cache = new MailCache(join(this.deps.dir, account.id))
    await cache.load()
    const sync = new AccountSync({
      account,
      credentials: (fresh) => this.credentials(account, fresh),
      transport: this.transport,
      cache,
      onStatus: (status) => this.deps.publish('mail:status', { accountId: account.id, status }),
      onChanged: (folder) => this.deps.publish('mail:changed', { accountId: account.id, folder }),
      onNew: (path, envelopes) => this.tell(account, path, cache, envelopes),
      onOnline: () => this.writer.online(account.id),
      now: this.deps.now
    })
    this.syncs.set(account.id, sync)
    this.caches.set(account.id, cache)
    sync.start()
  }

  /** New mail, as a notification and a push: the sender and subject of one (a click opens it), else how many. */
  private tell(account: StoredAccount, path: string, cache: MailCache, envelopes: CachedEnvelope[]): void {
    const de = this.deps.locale?.() === 'de'
    const many = de ? `${envelopes.length} neue E-Mails` : `${envelopes.length} new e-mails`
    // New mail comes right after its folder's sync: the folder is in the cache.
    const first = mailId({ accountId: account.id, path, uidValidity: cache.folder(path)!.meta.uidValidity, uid: envelopes[0].uid })
    const one = envelopes.length === 1 ? envelopes[0] : undefined
    const sender = (env: CachedEnvelope) => env.from?.name || env.from?.address || account.email
    this.pushNew(one ? { title: sender(one), body: one.subject || (de ? '(kein Betreff)' : '(no subject)'), mailId: first } : { title: many, body: [...new Set(envelopes.map(sender))].join(', ') }, de, envelopes.length)
    const notify = this.deps.notify
    if (!notify) return
    if (one) notify(sender(one), one.subject || '—', () => this.deps.publish('mail:open', { id: first }))
    else notify(account.email, many)
  }

  /** New mail to the phone: by default only that there is some (no sender, no subject). */
  private pushNew(content: { title: string; body: string; mailId?: string }, de: boolean, count: number): void {
    const push = this.deps.push
    if (!push || this.pushPrefs.push === false) return
    const shown = this.pushPrefs.pushContent
      ? content
      : {
          title: count === 1 ? (de ? 'Neue E-Mail' : 'New e-mail') : de ? `${count} neue E-Mails` : `${count} new e-mails`,
          body: de ? 'Tippe, um sie in Mindeck zu lesen.' : count === 1 ? 'Tap to read it in Mindeck.' : 'Tap to read them in Mindeck.',
          ...(content.mailId ? { mailId: content.mailId } : {})
        }
    push({ kind: 'mail', ...shown })
  }

  async pushSettings(): Promise<MailPushSettings> {
    return { enabled: this.pushPrefs.push !== false, content: this.pushPrefs.pushContent === true, signedIn: (await this.deps.signedIn?.()) ?? false }
  }

  async setPushSettings(update: { enabled?: boolean; content?: boolean }): Promise<MailPushSettings> {
    if (update.enabled !== undefined) this.pushPrefs.push = update.enabled
    if (update.content !== undefined) this.pushPrefs.pushContent = update.content
    await this.savePrefs()
    return this.pushSettings()
  }

  /** The agents the user turned mail on for. */
  agents(): MailAgent[] {
    return [...this.mailAgents]
  }

  async setAgent(agent: MailAgent, on: boolean): Promise<MailAgent[]> {
    if (on) this.mailAgents.add(agent)
    else this.mailAgents.delete(agent)
    await this.savePrefs()
    return this.agents()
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

  private savePrefs(): Promise<void> {
    const prefs: MailPrefs = { imagesFrom: [...this.imagesFrom], ...this.pushPrefs, agents: this.agents(), rules: this.mailRules }
    return writeAtomic(this.settingsFile, JSON.stringify(prefs), 0o600)
  }

  private sync(accountId: string): AccountSync {
    const sync = this.syncs.get(accountId)
    if (!sync) throw mailError('mail-unknown-account', 'There is no such mail account')
    return sync
  }

  private cache(accountId: string): MailCache {
    this.sync(accountId)
    return this.caches.get(accountId) as MailCache
  }

  private toAccount(stored: StoredAccount): MailAccount {
    const hint = stored.provider ? providerById(stored.provider) : undefined
    // (What a password would need is no news for one signed in with its provider.)
    return { ...stored, ...(stored.oauth ? {} : { hint: hint?.hint, help: hint?.help }), status: this.syncs.get(stored.id)?.status ?? { state: 'connecting' } }
  }

  accounts(): MailAccount[] {
    return this.store.list().map((a) => this.toAccount(a))
  }

  async discover(email: string): Promise<MailDiscovery> {
    const { oauth, ...found } = await (this.deps.discover ?? discoverServers)(email)
    return oauth && this.deps.oauthClients?.[oauth] ? { ...found, oauth } : found
  }

  /**
   * "Sign in with …" in the system's browser: a new account, or a new sign-in for one there is
   * (also one that had a password so far). Its servers are the provider's.
   */
  async signIn(req: MailSignInRequest): Promise<MailAccount> {
    const client = this.deps.oauthClients?.[req.provider]
    const open = this.deps.openExternal
    if (!client || !open) throw mailError('mail-oauth', `This Mindeck can’t sign in with ${req.provider}`)
    const current = req.accountId === undefined ? undefined : this.account(req.accountId)
    this.cancelSignIn()
    const signingIn = (this.signingIn = new AbortController())
    const { email, tokens } = await signIn({
      provider: req.provider,
      client,
      email: current?.email ?? req.email,
      open,
      fetch: this.fetcher,
      locale: this.deps.locale?.() === 'de' ? 'de' : 'en',
      signal: signingIn.signal,
      now: () => this.now()
    }).finally(() => {
      if (this.signingIn === signingIn) this.signingIn = undefined
    })
    const same = (a: string): boolean => a.toLowerCase() === email.toLowerCase()
    if (current && !same(current.email)) throw mailError('mail-other-account', `Signed in as ${email}, not ${current.email}`)
    if (!current && this.store.list().some((a) => same(a.email))) throw mailError('mail-exists', 'This account is set up already')
    const provider = providerByOAuth(req.provider, email)
    const account: StoredAccount = {
      ...(current ?? { id: randomUUID(), name: req.name?.trim() || email, email, added: this.now() }),
      username: email,
      imap: provider.imap,
      smtp: provider.smtp,
      provider: provider.id,
      oauth: req.provider
    }
    await this.check(account, { username: email, accessToken: tokens.accessToken })
    this.oauth.set(account.id, tokens)
    await this.store.save(account, tokens.refreshToken)
    await this.restart(account)
    return this.toAccount(account)
  }

  /** The user closed the page or changed their mind. */
  cancelSignIn(): void {
    this.signingIn?.abort()
    this.signingIn = undefined
  }

  /** The sync (again) with what the account signs in with now; its cache stays. */
  private async restart(account: StoredAccount): Promise<void> {
    await this.syncs.get(account.id)?.stop()
    this.syncs.delete(account.id)
    await this.startSync(account)
  }

  /** Signs in to both servers once: what fails, fails here — with the reason the app explains. */
  private async check(account: StoredAccount, credentials: MailCredentials): Promise<void> {
    try {
      const session = await this.transport.connect(account.imap, credentials)
      await session.close()
      await this.transport.verifySmtp(account.smtp, credentials)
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
      id: randomUUID(),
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
        this.oauth.forget(account.id)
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
    const { oauth } = this.account(id)
    const token = oauth && (await this.store.password(id).catch(() => undefined))
    await sync.stop()
    await this.caches.get(id)?.destroy()
    this.syncs.delete(id)
    this.caches.delete(id)
    await this.writer.removeAccount(id)
    await this.store.remove(id)
    this.oauth.forget(id)
    if (oauth && token) void revoke(oauth, token, this.fetcher)
    this.deps.publish('mail:changed', { accountId: id })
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
    const parsed = await parseMessage(source)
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
    const html = parsed.html && allowed && parsed.remoteImages ? await inlineImages(parsed.html, { fetch: this.deps.fetch }) : parsed.html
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
      const target = typeof to === 'object' ? to.folder : (sync.role(to) ?? (to === 'archive' && sync.gmail ? sync.role('all') : to === 'inbox' ? sync.inbox : undefined))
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
  private async attachmentOf(id: string, part: string): Promise<{ filename: string; contentType: string; content: Buffer }> {
    const ref = this.ref(id)
    const source = await this.sync(ref.accountId).source(ref.path, ref.uid)
    if (!source) throw mailError('mail-gone', 'This message is no longer there')
    const parsed = await parseMessage(source)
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
    return { filename: file.filename, contentType: file.contentType, size: file.content.length, data: data.toString('base64'), eof }
  }

  /** The folder of the project a message's conversation belongs to, for its attachments. */
  private projectAttachments(id: string): string {
    const project = this.thread(id).reduce<string | undefined>((found, env) => found ?? this.projectOf(env.from?.address), undefined)
    const folder = project && this.deps.projectById?.(project)?.path
    if (!folder) throw mailError('mail-no-project', 'This conversation belongs to no project')
    return join(folder, PROJECT_ATTACHMENTS)
  }

  /**
   * An attachment saved to Downloads or to its conversation's project (under a free name), or opened
   * with its app (from a folder of its own in the temp dir). In a project it goes into a folder of its
   * own, never with a dot in front (`safeFileName`): a mail must not place a file a tool reads as its settings.
   */
  async attachment(id: string, part: string, action: 'open' | 'save' | 'project'): Promise<string> {
    const target = action === 'project' ? this.projectAttachments(id) : undefined
    const { filename: name, content } = await this.attachmentOf(id, part)
    let file: string
    if (action !== 'open') {
      const dir = target ?? this.deps.downloads ?? join(homedir(), 'Downloads')
      await mkdir(dir, { recursive: true })
      const ext = extname(name)
      const stem = name.slice(0, name.length - ext.length)
      for (let n = 0; ; n++) {
        file = join(dir, n ? `${stem} (${n})${ext}` : name)
        try {
          await writeFile(file, content, { flag: 'wx' })
          break
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || n >= 999) throw err
        }
      }
    } else {
      const dir = join(tmpdir(), 'mindeck-mail', randomUUID())
      await mkdir(dir, { recursive: true, mode: 0o700 })
      file = join(dir, name)
      await writeFile(file, content, { mode: 0o600 })
      await this.deps.openPath?.(file)
    }
    return file
  }

  async allowImages(address: string): Promise<void> {
    this.imagesFrom.add(address.trim().toLowerCase())
    await this.savePrefs()
  }

  /** A message to answer, forward or go on writing: where it is, and what it says. */
  private async original(id: string): Promise<{ ref: MailRef; parsed: Awaited<ReturnType<typeof parseMessage>> }> {
    const ref = this.ref(id)
    const folder = this.cache(ref.accountId).folder(ref.path)
    if (folder && folder.meta.uidValidity !== ref.uidValidity) throw mailError('mail-gone', 'This message is no longer there')
    const source = await this.sync(ref.accountId).source(ref.path, ref.uid)
    if (!source) throw mailError('mail-gone', 'This message is no longer there')
    return { ref, parsed: await parseMessage(source) }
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

  attachFile(draftId: string, path: string): Promise<MailDraftAttachment> {
    return this.writer.attachFile(draftId, path)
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

  outbox(): MailOutgoing[] {
    return this.writer.outboxList()
  }

  contacts(query: string, limit?: number): MailAddress[] {
    return this.writer.suggest(query, limit)
  }

  async dispose(): Promise<void> {
    this.reading = undefined
    this.cancelSignIn()
    this.writer.dispose()
    await Promise.all([...this.syncs.values()].map((s) => s.stop()))
  }
}
