import type { MailAccountStatus, MailFolderRole } from '@shared/types/mail'
import type { StoredAccount } from './accounts'
import type { CachedEnvelope, MailCache, QueuedOp } from './cache'
import { classify, mailError } from './errors'
import { parseMessage, previewOf } from './parse'
import type { MailSession, MailTransport, RemoteEnvelope } from './types'

const DAY = 86_400_000
/** The first sync of a folder: its last 90 days (older on request) — also for Gmail's daily download limit. */
export const WINDOW_DAYS = 90
/** Bodies of the last 30 days are fetched in the background: for the previews, the search and offline. */
const BODY_DAYS = 30
const BODY_MAX = 2 * 1024 * 1024
const BODIES_PER_ROUND = 100
const PAGE = 200
const POLL_MS = 5 * 60_000
const CHANGE_DELAY_MS = 300
const COUNTS_DELAY_MS = 1500
const BACKOFF_S = [2, 5, 15, 30, 60, 120, 300]
/** What another try won't fix: the password, the provider's settings, the certificate — the user has to. */
const FINAL = new Set(['mail-auth', 'mail-app-password', 'mail-imap-off', 'mail-oauth', 'mail-tls'])

export interface AccountSyncDeps {
  account: StoredAccount
  password(): Promise<string | undefined>
  transport: MailTransport
  cache: MailCache
  onStatus(status: MailAccountStatus): void
  /** A folder's messages changed (or, without one, the folder list). */
  onChanged(path?: string): void
  /** New unread mail arrived in the inbox. */
  onNew(path: string, envelopes: CachedEnvelope[]): void
  /** Connected (again) and synced: what waited for the server can go now (drafts, mail not sent). */
  onOnline?(): void
  now?(): number
}

const blank = (env: RemoteEnvelope): CachedEnvelope => ({ ...env, preview: '' })

/** A server search's hit: where it is, and its envelope. */
export interface Found {
  path: string
  uidValidity: string
  env: CachedEnvelope
}

/**
 * One account kept in sync: one IMAP connection, its commands one at a time; IDLE on
 * the inbox in between (new mail within seconds), the other folders opened polled.
 * Gone offline it connects again (backoff; at once on wake), changes made meanwhile
 * wait in a queue and go first. Signing in refused (password, app password, IMAP off)
 * waits for the user instead of trying again and again.
 */
export class AccountSync {
  status: MailAccountStatus = { state: 'connecting' }
  private session?: MailSession
  private chain: Promise<unknown> = Promise.resolve()
  private busy = 0
  private stopped = false
  private attempt = 0
  private connecting?: Promise<void>
  private flushing?: Promise<void>
  private prefetching = false
  private retryTimer?: NodeJS.Timeout
  private pollTimer?: NodeJS.Timeout
  private changeTimer?: NodeJS.Timeout
  private countsTimer?: NodeJS.Timeout
  /** Folders opened since the start: the poll keeps them current. */
  private opened = new Set<string>()

  constructor(private readonly deps: AccountSyncDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  get online(): boolean {
    return !!this.session
  }

  /** Gmail (or Workspace): its All Mail is the archive, its search is its own. */
  get gmail(): boolean {
    return this.session?.gmail ?? ['gmail', 'workspace'].includes(this.deps.account.provider ?? '')
  }

  role(role: MailFolderRole): string | undefined {
    return this.deps.cache.folderList().find((f) => f.role === role && f.selectable)?.path
  }

  get inbox(): string {
    return this.role('inbox') ?? 'INBOX'
  }

  start(): void {
    void this.connect()
  }

  private setStatus(status: MailAccountStatus): void {
    this.status = status
    this.deps.onStatus(status)
  }

  connect(): Promise<void> {
    if (this.stopped) return Promise.resolve()
    clearTimeout(this.retryTimer)
    this.connecting ??= this.open().finally(() => {
      this.connecting = undefined
    })
    return this.connecting
  }

  private async open(): Promise<void> {
    this.setStatus({ state: 'connecting', syncedAt: this.status.syncedAt })
    let session: MailSession
    try {
      const password = await this.deps.password()
      if (password === undefined) throw Object.assign(new Error('The password is not available (the keychain is locked) — enter it again'), { authenticationFailed: true })
      session = await this.deps.transport.connect(this.deps.account.imap, { username: this.deps.account.username, password })
    } catch (err) {
      return this.failed(err)
    }
    if (this.stopped) return void session.close()
    session.onClose((err) => this.lost(session, err))
    session.onChange((path) => this.changed(path))
    try {
      this.deps.cache.setFolderList(await session.folders())
      await session.watch(this.inbox)
    } catch (err) {
      void session.close()
      return this.failed(err)
    }
    this.session = session
    this.attempt = 0
    this.deps.onChanged()
    this.setStatus({ state: 'online', syncedAt: this.status.syncedAt })
    await this.flushQueue()
    await this.syncAll(false)
    if (this.session !== session) return
    this.setStatus({ state: 'online', syncedAt: this.now() })
    clearInterval(this.pollTimer)
    this.pollTimer = setInterval(() => void this.tick(), POLL_MS)
    this.deps.onOnline?.()
    void this.prefetch()
  }

  /** The inbox, Sent (for conversations) and every folder opened — each on its own; one failing stops none. */
  private async syncAll(refresh: boolean): Promise<void> {
    // A folder list the server didn't give: the folders known are synced all the same.
    if (refresh) await this.refreshFolders().catch((err: unknown) => console.warn('[mail] the folder list could not be loaded:', classify(err).message))
    const sent = this.role('sent')
    const paths = [...new Set([this.inbox, ...(sent ? [sent] : []), ...this.opened])]
    for (const path of paths) {
      if (!this.session) return
      // New in the inbox since the last time (after sleep, say): told, too.
      await this.syncFolder(path, path === this.inbox).catch((err: unknown) => console.warn(`[mail] ${path} could not be synced:`, classify(err).message))
    }
  }

  /** The poll (and a wake): never fails — each folder's sync catches its own. */
  private async tick(): Promise<void> {
    await this.syncAll(true)
    if (this.session) this.setStatus({ state: 'online', syncedAt: this.now() })
  }

  private failed(err: unknown): void {
    const { code, message } = classify(err)
    if (FINAL.has(code)) return this.setStatus({ state: 'error', error: code, message, syncedAt: this.status.syncedAt })
    this.setStatus({ state: 'offline', error: code, message, syncedAt: this.status.syncedAt })
    this.retryLater()
  }

  private retryLater(): void {
    if (this.stopped) return
    const seconds = BACKOFF_S[Math.min(this.attempt, BACKOFF_S.length - 1)]
    this.attempt++
    clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => void this.connect(), seconds * 1000)
  }

  private lost(session: MailSession, err?: Error): void {
    if (this.session !== session) return
    this.session = undefined
    clearInterval(this.pollTimer)
    // (stop() lets go of the session before it closes it: this is never a stopped one.)
    const { code, message } = classify(err ?? new Error('The connection was closed'))
    this.setStatus({ state: 'offline', error: code, message, syncedAt: this.status.syncedAt })
    this.retryLater()
  }

  /** The machine woke up (or is online again): connect now instead of waiting for the backoff. */
  resume(): void {
    if (this.stopped || this.status.state === 'error') return
    if (this.session) {
      void this.tick()
      return
    }
    this.attempt = 0
    void this.connect()
  }

  /** "Sync now" / "Try again": also after a refused sign-in (the user changed something). */
  async syncNow(path?: string): Promise<void> {
    if (!this.session) return this.connect()
    if (path) return this.syncFolder(path)
    return this.tick()
  }

  private changed(path: string): void {
    clearTimeout(this.changeTimer)
    this.changeTimer = setTimeout(() => {
      if (path === this.inbox) void this.syncFolder(path, true).catch(() => {})
      else if (this.opened.has(path)) void this.syncFolder(path).catch(() => {})
    }, CHANGE_DELAY_MS)
  }

  /** One command on the connection, after the ones before; when none waits, the session watches the inbox again. */
  private run<T>(fn: (session: MailSession) => Promise<T>): Promise<T> {
    this.busy++
    const step = this.chain.then(() => {
      const session = this.session
      if (!session) throw mailError('mail-unreachable', 'The account is offline')
      return fn(session)
    })
    const settle = async (): Promise<void> => {
      if (--this.busy === 0) await this.session?.settle().catch(() => {})
    }
    this.chain = step.then(settle, settle)
    return step
  }

  async refreshFolders(): Promise<void> {
    this.deps.cache.setFolderList(await this.run((s) => s.folders()))
    this.deps.onChanged()
  }

  /** The unread counts again, a moment after changes (several in a row: once). */
  private countsLater(): void {
    clearTimeout(this.countsTimer)
    this.countsTimer = setTimeout(() => void this.refreshFolders().catch(() => {}), COUNTS_DELAY_MS)
  }

  /**
   * A folder brought up to date: a new UIDVALIDITY starts it over; new messages (UIDs above
   * the newest cached, newest first, a page at a time); flags and expunges — with CONDSTORE
   * only what changed, unless the count says something went.
   */
  async syncFolder(path: string, notify = false): Promise<void> {
    this.opened.add(path)
    const cache = this.deps.cache
    const before = cache.version(path)
    const plan = await this.run(async (s) => {
      const state = await s.open(path)
      const current = cache.folder(path)
      const first = !current || current.meta.uidValidity !== state.uidValidity
      const folder = first ? cache.reset(path, state.uidValidity, this.now() - WINDOW_DAYS * DAY) : current
      const known = [...folder.items.keys()]
      const max = known.length ? Math.max(...known) : 0
      const found = max ? await s.search(path, { uids: `${max + 1}:*` }) : await s.search(path, { since: new Date(folder.meta.since) })
      const fresh = found.filter((uid) => uid > max)
      if (known.length) {
        if (folder.meta.exists + fresh.length !== state.exists || !state.highestModseq || !folder.meta.modseq) {
          const alive = await s.flags(path, known)
          const gone = new Set(known)
          for (const f of alive) {
            gone.delete(f.uid)
            cache.setFlags(path, f.uid, f.flags)
          }
          cache.remove(path, [...gone])
        } else if (state.highestModseq !== folder.meta.modseq) {
          for (const f of await s.flags(path, known, folder.meta.modseq)) cache.setFlags(path, f.uid, f.flags)
        }
      }
      const todo = [...new Set([...fresh, ...(folder.meta.pending ?? [])])].sort((a, b) => b - a)
      cache.setMeta(path, { exists: state.exists, modseq: state.highestModseq, pending: todo })
      return { todo, first, max }
    })
    for (let i = 0; i < plan.todo.length; i += PAGE) {
      const uids = plan.todo.slice(i, i + PAGE)
      const envelopes = (await this.run((s) => s.envelopes(path, uids))).map(blank)
      cache.put(path, envelopes)
      cache.setMeta(path, { pending: plan.todo.slice(i + PAGE) })
      this.reapply(path)
      this.deps.onChanged(path)
      const news = envelopes.filter((e) => e.uid > plan.max && !e.flags.includes('\\Seen'))
      if (notify && !plan.first && news.length) this.deps.onNew(path, news)
    }
    this.reapply(path)
    cache.setMeta(path, { synced: this.now() })
    if (cache.version(path) === before) return
    // Only flags or expunges changed (new mail told the app page by page above): told once.
    if (!plan.todo.length) this.deps.onChanged(path)
    // New mail, mail gone, flags set elsewhere: the unread counts follow (a moment later, once for several).
    this.countsLater()
  }

  /** Changes still waiting for the server stay visible over what a sync brought. */
  private reapply(path: string): void {
    const cache = this.deps.cache
    for (const op of cache.queued()) {
      if (op.path !== path || op.uidValidity !== cache.folder(path)?.meta.uidValidity) continue
      if (op.kind !== 'flag') cache.remove(path, op.uids)
      else for (const uid of op.uids) this.flagLocally(path, uid, op.add, op.remove)
    }
  }

  private flagLocally(path: string, uid: number, add: string[], remove: string[]): void {
    const env = this.deps.cache.folder(path)?.items.get(uid)
    if (!env) return
    this.deps.cache.setFlags(path, uid, [...new Set([...env.flags.filter((f) => !remove.includes(f)), ...add])])
  }

  /** Older messages than the folder's window, a page of them; false when there are none. */
  async loadOlder(path: string): Promise<boolean> {
    const cache = this.deps.cache
    const folder = cache.folder(path)
    if (!folder || folder.meta.complete) return false
    const uids = await this.run((s) => s.search(path, { before: new Date(folder.meta.since) }))
    // BEFORE counts whole days: what is cached already is skipped.
    const todo = uids
      .filter((uid) => !folder.items.has(uid))
      .sort((a, b) => b - a)
      .slice(0, PAGE)
    if (!todo.length) {
      cache.setMeta(path, { complete: true })
      return false
    }
    const envelopes = (await this.run((s) => s.envelopes(path, todo))).map(blank)
    cache.put(path, envelopes)
    cache.setMeta(path, { since: Math.min(folder.meta.since, ...envelopes.map((e) => e.date)) })
    this.reapply(path)
    return true
  }

  /** The raw message: cached, or from the server (and kept, if the message is in the cache). */
  async source(path: string, uid: number): Promise<Buffer | null> {
    const cached = await this.deps.cache.body(path, uid)
    if (cached) return cached
    const source = await this.run((s) => s.source(path, uid))
    if (source && this.deps.cache.folder(path)?.items.has(uid)) await this.deps.cache.saveBody(path, uid, source)
    return source
  }

  /** Read, flagged: here at once, on the server when it is reachable. */
  flag(path: string, uids: number[], add: string[], remove: string[]): void {
    const folder = this.deps.cache.folder(path)
    if (!folder) throw mailError('mail-not-found', 'The folder is not synced')
    for (const uid of uids) this.flagLocally(path, uid, add, remove)
    this.enqueue({ kind: 'flag', path, uidValidity: folder.meta.uidValidity, uids, add, remove })
  }

  move(path: string, uids: number[], to: string): void {
    const folder = this.deps.cache.folder(path)
    if (!folder) throw mailError('mail-not-found', 'The folder is not synced')
    this.deps.cache.remove(path, uids)
    this.enqueue({ kind: 'move', path, uidValidity: folder.meta.uidValidity, uids, to })
  }

  /**
   * Messages gone for good (a draft's old copy): here at once, on the server when it is reachable.
   * `uidValidity`: the folder's when the UIDs were known — started over since, nothing goes.
   */
  expunge(path: string, uidValidity: string, uids: number[]): void {
    if (this.deps.cache.folder(path)?.meta.uidValidity === uidValidity) this.deps.cache.remove(path, uids)
    this.enqueue({ kind: 'expunge', path, uidValidity, uids })
  }

  /**
   * A message put into a folder (a draft, the copy of a sent mail), and where it is now: the
   * folder selected first, so its UID is known even where the server doesn't tell (no UIDPLUS) —
   * else found by its Message-ID.
   */
  async append(path: string, raw: Buffer, flags: string[], messageId?: string): Promise<{ uidValidity: string; uid?: number }> {
    const placed = await this.run(async (s) => {
      const state = await s.open(path)
      let uid = await s.append(path, raw, flags)
      if (uid === undefined && messageId) uid = (await s.search(path, { messageId })).at(-1)
      return { uidValidity: state.uidValidity, uid }
    })
    // A folder being looked at shows it (the others when they are opened).
    if (this.deps.cache.folder(path)) void this.syncFolder(path).catch(() => {})
    return placed
  }

  private enqueue(op: QueuedOp): void {
    this.deps.cache.setQueue([...this.deps.cache.queued(), op])
    this.deps.onChanged(op.path)
    void this.flushQueue().then(() => this.countsLater())
  }

  /** The queued changes, in order, while the server is there; one it refuses is dropped (the next sync shows the truth). */
  flushQueue(): Promise<void> {
    if (!this.session) return Promise.resolve()
    this.flushing ??= this.drain().finally(() => {
      this.flushing = undefined
    })
    return this.flushing
  }

  private async drain(): Promise<void> {
    const cache = this.deps.cache
    for (let op = cache.queued()[0]; op && this.session; op = cache.queued()[0]) {
      const job = op
      try {
        await this.run(async (s) => {
          const state = await s.open(job.path)
          // The folder started over meanwhile: its UIDs mean other messages now.
          if (state.uidValidity !== job.uidValidity) return
          if (job.kind === 'flag') await s.setFlags(job.path, job.uids, job.add, job.remove)
          else if (job.kind === 'move') await s.move(job.path, job.uids, job.to)
          else await s.expunge(job.path, job.uids)
        })
      } catch (err) {
        if (!this.session) return
        console.warn('[mail] the server refused a change, it is dropped:', classify(err).message)
      }
      cache.setQueue(cache.queued().filter((o) => o !== job))
    }
  }

  /** In the cache or on the server (all of Gmail at once, else inbox, Sent and Archive): the newest hits first. */
  async searchServer(query: string, limit = 50): Promise<Found[]> {
    if (!this.session) return []
    const all = this.gmail ? this.role('all') : undefined
    const paths = all ? [all] : [...new Set([this.inbox, this.role('sent'), this.role('archive')].filter((p): p is string => !!p))]
    const found: Found[] = []
    for (const path of paths) {
      const { uidValidity, uids } = await this.run(async (s) => {
        const state = await s.open(path)
        return { uidValidity: state.uidValidity, uids: await s.search(path, all ? { gmail: query } : { text: query }) }
      })
      const top = uids.sort((a, b) => b - a).slice(0, limit)
      const folder = this.deps.cache.folder(path)
      const cached = folder?.meta.uidValidity === uidValidity ? folder.items : new Map<number, CachedEnvelope>()
      const missing = top.filter((uid) => !cached.has(uid))
      const fetched = missing.length ? (await this.run((s) => s.envelopes(path, missing))).map(blank) : []
      for (const env of [...top.flatMap((uid) => cached.get(uid) ?? []), ...fetched]) found.push({ path, uidValidity, env })
    }
    return found
  }

  /** Bodies of the last 30 days, newest first, a round at a time: previews, search, reading offline. */
  async prefetch(): Promise<void> {
    if (this.prefetching) return
    this.prefetching = true
    try {
      const cache = this.deps.cache
      const since = this.now() - BODY_DAYS * DAY
      const sent = this.role('sent')
      const candidates = [this.inbox, ...(sent ? [sent] : [])]
        .flatMap((path) => [...(cache.folder(path)?.items.values() ?? [])].map((env) => ({ path, env })))
        .filter(({ env }) => env.date >= since && env.size <= BODY_MAX && !env.preview)
        .sort((a, b) => b.env.date - a.env.date)
        .slice(0, BODIES_PER_ROUND)
      for (const { path, env } of candidates) {
        if (!this.session) return
        try {
          const source = await this.source(path, env.uid)
          if (source) cache.setPreview(path, env.uid, previewOf((await parseMessage(source)).text) || ' ')
        } catch {
          // gone meanwhile, or unreadable: its preview stays empty
        }
      }
      for (const path of new Set(candidates.map((c) => c.path))) this.deps.onChanged(path)
    } finally {
      this.prefetching = false
    }
  }

  async stop(): Promise<void> {
    this.stopped = true
    for (const t of [this.retryTimer, this.changeTimer, this.countsTimer]) clearTimeout(t)
    clearInterval(this.pollTimer)
    const session = this.session
    this.session = undefined
    await session?.close()
    await this.deps.cache.flush()
  }
}
