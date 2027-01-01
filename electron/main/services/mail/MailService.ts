import { randomUUID } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, extname, isAbsolute, join } from 'node:path'
import { detectMimeType } from 'nodemailer/lib/mime-funcs'
import type { IpcEvents } from '@shared/ipc/contract'
import type { SecretsLike, StoredAccount } from '@shared/mail/accounts'
import type { CachedEnvelope } from '@shared/mail/cache'
import { mailError } from '@shared/mail/errors'
import { safeFileName } from '@shared/mail/ids'
import { MailCore, type MailEvent, type MailPrefs } from '@shared/mail/MailCore'
import { providerByOAuth } from '@shared/mail/providers'
import type { MailCredentials, MailTransport } from '@shared/mail/types'
import { MAX_ATTACHMENTS } from '@shared/mail/writer'
import type { PushNotice } from '@shared/types/cloud'
import { MAIL_AGENTS, type MailAccount, type MailAgent, type MailDiscovery, type MailDraftAttachment, type MailPushSettings, type MailSignInRequest } from '@shared/types/mail'
import { buildMime } from './build'
import { discover as discoverServers } from './discover'
import { diskFiles } from './files'
import { imapTransport } from './imap'
import { OAuthSessions, revoke, signIn, type OAuthClients } from './oauth'
import { parseMessage } from './parse'

export { safeFileName }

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

/** The desktop's own settings beside the shared ones. */
interface DesktopPrefs extends MailPrefs {
  /** Pushes for new mail (default on). */
  push?: unknown
  /** With sender and subject (default off: they would pass through Mindeck Cloud and Apple/Google). */
  pushContent?: unknown
  /** Agents that may read mail (default: none — what they read goes to their AI provider). */
  agents?: unknown
}

/**
 * The core's e-mail: the shared MailCore on this machine's disk and connections, with what only a desktop
 * has — notifications, pushes to the phone, "Sign in with …" in the browser, attachments opened and filed.
 */
export class MailService extends MailCore {
  private pushPrefs: { push?: boolean; pushContent?: boolean } = {}
  private mailAgents = new Set<MailAgent>()
  private readonly oauth: OAuthSessions
  private readonly fetcher: typeof fetch
  /** "Sign in with …" waiting for the browser: one at a time. */
  private signingIn?: AbortController

  constructor(private readonly deps: MailServiceDeps) {
    super({
      platform: { files: diskFiles(deps.dir), uuid: randomUUID, parse: parseMessage, build: buildMime, typeOf: detectMimeType },
      secrets: deps.secrets,
      publish: deps.publish,
      transport: deps.transport ?? imapTransport,
      discover: async (email) => {
        const { oauth, ...found } = await (deps.discover ?? discoverServers)(email)
        return oauth && deps.oauthClients?.[oauth] ? { ...found, oauth } : found
      },
      locale: deps.locale,
      fetch: deps.fetch,
      now: deps.now,
      undoMs: deps.undoMs
    })
    this.fetcher = deps.fetch ?? fetch
    this.oauth = new OAuthSessions({
      clients: deps.oauthClients ?? {},
      fetch: this.fetcher,
      now: () => this.now(),
      load: (id) => this.store.password(id),
      save: (id, token) => this.store.setPassword(id, token)
    })
  }

  /** Its password, or an access token (renewed when it is due). */
  protected override async credentials(account: StoredAccount, fresh?: boolean): Promise<MailCredentials | undefined> {
    if (!account.oauth) return super.credentials(account)
    const accessToken = await this.oauth.access(account.id, account.oauth, fresh)
    return accessToken === undefined ? undefined : { username: account.username, accessToken }
  }

  protected override forgetSignIn(account: StoredAccount): void {
    this.oauth.forget(account.id)
  }

  override async removeAccount(id: string): Promise<void> {
    const oauth = this.store.get(id)?.oauth
    const token = oauth && (await this.store.password(id).catch(() => undefined))
    await super.removeAccount(id)
    if (oauth && token) void revoke(oauth, token, this.fetcher)
  }

  protected override readPrefs(prefs: DesktopPrefs): void {
    super.readPrefs(prefs)
    if (Array.isArray(prefs.agents)) this.mailAgents = new Set(MAIL_AGENTS.filter((a) => (prefs.agents as unknown[]).includes(a)))
    if (typeof prefs.push === 'boolean') this.pushPrefs.push = prefs.push
    if (typeof prefs.pushContent === 'boolean') this.pushPrefs.pushContent = prefs.pushContent
  }

  protected override prefs(): DesktopPrefs {
    return { ...super.prefs(), ...this.pushPrefs, agents: this.agents() }
  }

  /** New mail, as a notification and a push: the sender and subject of one (a click opens it), else how many. */
  protected override onNew(account: StoredAccount, first: string, envelopes: CachedEnvelope[]): void {
    const de = this.deps.locale?.() === 'de'
    const many = de ? `${envelopes.length} neue E-Mails` : `${envelopes.length} new e-mails`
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

  /** A file of this machine (dropped, picked): a file, readable, not too big. */
  async attachFile(draftId: string, path: string): Promise<MailDraftAttachment> {
    this.writer.open(draftId)
    let content: Buffer
    try {
      if (!isAbsolute(path)) throw new Error('not an absolute path')
      const info = await stat(path)
      if (!info.isFile()) throw new Error('not a file')
      if (info.size > MAX_ATTACHMENTS) throw mailError('mail-too-large', 'The attachments of a mail are 25 MB together at most')
      content = await readFile(path)
    } catch (err) {
      if ((err as { code?: unknown }).code === 'mail-too-large') throw err
      throw mailError('mail-file', `The file could not be read: ${basename(path)}`)
    }
    return this.writer.attachBytes(draftId, basename(path), content)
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

  override async dispose(): Promise<void> {
    this.cancelSignIn()
    await super.dispose()
  }
}
