import type { MailAccountStatus, MailFolderRole } from '../types/mail'
import type { StoredAccount } from './accounts'
import type { CachedEnvelope, MailCache, OwnRole, QueuedOp } from './cache'
import { withCredentials, type GetCredentials } from './credentials'
import { classify, mailError } from './errors'
import type { MailPlatform } from './files'
import { previewOf } from './html'
import type { MailSession, MailTransport, RemoteEnvelope } from './types'

const DAY = 86_400_000
/** The first sync of a folder: its last 90 days (older on request) — also for Gmail's daily download limit. */
export const WINDOW_DAYS = 90
/** Bodies of the last 30 days are fetched in the background: for the previews, the search and offline. */
const AHEAD = { days: 30, max: 2 * 1024 * 1024 }
const BODIES_PER_ROUND = 100
const PAGE = 200
/** How far back older mail is loaded at a time (further where there is none). */
const OLDER_DAYS = 90
const POLL_MS = 5 * 60_000
const CHANGE_DELAY_MS = 300
const COUNTS_DELAY_MS = 1500
/** How long a connection may take to answer after the machine woke up, before it is given up. */
export const ALIVE_MS = 10_000
const BACKOFF_S = [2, 5, 15, 30, 60, 120, 300]
/** What another try won't fix: the password, the provider's settings, the certificate — the user has to. */
const FINAL = new Set(['mail-auth', 'mail-app-password', 'mail-imap-off', 'mail-oauth', 'mail-signin', 'mail-tls'])

export interface AccountSyncDeps {
  account: StoredAccount
  credentials: GetCredentials
  transport: MailTransport
  cache: MailCache
  parse: MailPlatform['parse']
  /** Bodies fetched ahead (default: the last 30 days', up to 2 MB each) — less on a phone. */
  ahead?: { days: number; max: number }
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

const FOLDER_NAMES: Record<OwnRole, string> = { sent: 'Sent', drafts: 'Drafts', archive: 'Archive', trash: 'Trash', junk: 'Junk' }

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
  private retryTimer?: ReturnType<typeof setTimeout>
  private pollTimer?: ReturnType<typeof setTimeout>
  private making = new Map<OwnRole, Promise<string>>()
  private changeTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private countsTimer?: ReturnType<typeof setTimeout>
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

  /**
   * The folder of this kind, made on the server if it has none: new mailboxes at small providers often come with
   * the inbox alone, and every mail program makes the others (named in English, by which they know each other's).
   * Undefined: Gmail, which has its own, perhaps hidden from IMAP.
   */
  place(role: OwnRole): Promise<string | undefined> {
    const known = this.role(role)
    if (known || this.gmail) return Promise.resolve(known)
    const making = this.making.get(role) ?? this.make(role).finally(() => this.making.delete(role))
    this.making.set(role, making)
    return making
  }

  private async make(role: OwnRole): Promise<string> {
    const name = FOLDER_NAMES[role]
    const others = this.deps.cache.folderList().filter((f) => f.role !== 'inbox')
    const delimiter = this.deps.cache.folderList()[0]?.delimiter || '.'
    const below = `INBOX${delimiter}${name}`
    // Where the server has its other folders; with the inbox alone, the other place if it won't have this one.
    const places = others.length ? [others.every((f) => f.path.startsWith(`INBOX${delimiter}`)) ? below : name] : [name, below]
    let failed: unknown
    for (const path of places) {
      try {
        const made = await this.run((s) => s.create(path))
        await this.refreshFolders()
        return this.role(role) ?? made
      } catch (err) {
        failed = err
      }
    }
    throw failed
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
      session = await withCredentials(this.deps.credentials, (credentials) => this.deps.transport.connect(this.deps.account.imap, credentials))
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
    if (this.stopped) return void session.close()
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
    if (!this.session) return
    this.setStatus({ state: 'online', syncedAt: this.now() })
    // What failed for a passing reason while the connection stayed (SMTP away for a moment) goes now.
    this.deps.onOnline?.()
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
    this.attempt = 0
    if (this.session) void this.stillThere(this.session)
    else void this.connect()
  }

  /** After sleep a dead connection looks open for minutes: no answer now, and a new one takes its place. */
  private async stillThere(session: MailSession): Promise<void> {
    const silent = setTimeout(() => {
      const err = Object.assign(new Error('The server no longer answers'), { code: 'ETIMEDOUT' })
      this.lost(session, err)
      session.abort(err)
      void this.connect()
    }, ALIVE_MS)
    try {
      await session.ping()
    } catch {
      return // closed: that starts a new one
    } finally {
      clearTimeout(silent)
    }
    await this.tick()
  }

  /** "Sync now" / "Try again": also after a refused sign-in (the user changed something). */
  async syncNow(path?: string): Promise<void> {
    if (!this.session) return this.connect()
    if (path) return this.syncFolder(path)
    return this.tick()
  }

  private changed(path: string): void {
    clearTimeout(this.changeTimers.get(path))
    this.changeTimers.set(
      path,
      setTimeout(() => {
        this.changeTimers.delete(path)
        if (path === this.inbox) void this.syncFolder(path, true).catch(() => {})
        else if (this.opened.has(path)) void this.syncFolder(path).catch(() => {})
      }, CHANGE_DELAY_MS)
    )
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
      // (One moved away meanwhile is no news.)
      const news = envelopes.filter((e) => e.uid > plan.max && !e.flags.includes('\\Seen') && cache.folder(path)?.items.has(e.uid))
      if (notify && !plan.first && news.length) this.deps.onNew(path, news)
    }
    this.reapply(path)
    cache.setMeta(path, { synced: this.now() })
    if (cache.version(path) === before) return
    // Only flags or expunges changed (new mail told the app page by page above): told once.
    if (!plan.todo.length) this.deps.onChanged(path)
    // The first round starts once the account is connected; new mail's preview and text come right away.
    else if (!plan.first) void this.prefetch()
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

  /**
   * Older messages than the folder's window; false when there are none. By date, a stretch of days at
   * a time: UIDs say nothing about the date (mail moved into Archive gets new ones), so a page of
   * them would leave holes that nothing fills again.
   */
  async loadOlder(path: string): Promise<boolean> {
    const cache = this.deps.cache
    const folder = cache.folder(path)
    if (!folder || folder.meta.complete) return false
    const before = new Date(folder.meta.since)
    const found = await this.run(async (s) => {
      const all = await s.search(path, { before })
      if (all.length <= PAGE) return { uids: all, since: folder.meta.since, complete: true }
      // More than a page in all: a stretch that holds some of them, not too many.
      for (let days = OLDER_DAYS; ; days *= 4) {
        const since = folder.meta.since - days * DAY
        const uids = since > 0 ? await s.search(path, { since: new Date(since), before }) : all
        if (uids.length) return { uids, since: Math.max(since, 0), complete: since <= 0 }
      }
    })
    // BEFORE counts whole days: what is cached already is skipped.
    const todo = found.uids.filter((uid) => !folder.items.has(uid)).sort((a, b) => b - a)
    for (let i = 0; i < todo.length; i += PAGE) {
      const uids = todo.slice(i, i + PAGE)
      cache.put(path, (await this.run((s) => s.envelopes(path, uids))).map(blank))
    }
    cache.setMeta(path, { since: found.since, ...(found.complete ? { complete: true } : {}) })
    this.reapply(path)
    return todo.length > 0
  }

  /** The raw message: cached, or from the server (and kept, if the message is in the cache). */
  async source(path: string, uid: number): Promise<Uint8Array | null> {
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

  /** Into a folder, or the one of this kind (made when the change goes to the server). */
  move(path: string, uids: number[], to: string | { role: OwnRole }): void {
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
   * else found by its Message-ID. `once`: a try before may have worked; one that is there stays the only one.
   */
  async append(path: string, raw: Uint8Array, flags: string[], messageId?: string, once = false): Promise<{ uidValidity: string; uid?: number }> {
    const placed = await this.run(async (s) => {
      const state = await s.open(path)
      const there = once && messageId ? (await s.search(path, { messageId })).at(-1) : undefined
      if (there !== undefined) return { uidValidity: state.uidValidity, uid: there }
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

  /** The queued changes, in order, while the server is there; one it refuses is taken back here. */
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
        const to = job.kind !== 'move' ? undefined : typeof job.to === 'string' ? job.to : await this.place(job.to.role)
        await this.run(async (s) => {
          const state = await s.open(job.path)
          // The folder started over meanwhile: its UIDs mean other messages now.
          if (state.uidValidity !== job.uidValidity) return
          if (job.kind === 'flag') await s.setFlags(job.path, job.uids, job.add, job.remove)
          else if (job.kind === 'move') await s.move(job.path, job.uids, to!)
          else await s.expunge(job.path, job.uids)
        })
      } catch (err) {
        if (!this.session) return
        console.warn('[mail] the server refused a change, it is dropped:', classify(err).message)
        cache.setQueue(cache.queued().filter((o) => o !== job))
        this.takeBack(job)
        continue
      }
      cache.setQueue(cache.queued().filter((o) => o !== job))
    }
  }

  /** A refused change: its messages are fetched again, as they are on the server (a sync alone finds only newer ones). */
  private takeBack(op: QueuedOp): void {
    const meta = this.deps.cache.folder(op.path)?.meta
    if (meta?.uidValidity !== op.uidValidity) return
    this.deps.cache.setMeta(op.path, { pending: [...new Set([...(meta.pending ?? []), ...op.uids])] })
    void this.syncFolder(op.path).catch(() => {})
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

  /** Bodies of the last days, newest first, round after round: previews, search, reading offline. */
  async prefetch(): Promise<void> {
    // (Already running: its next round finds what came meanwhile.)
    if (this.prefetching) return
    this.prefetching = true
    const tried = new Set<string>()
    try {
      while (await this.prefetchRound(tried));
    } finally {
      this.prefetching = false
    }
  }

  /** One round; whether another is worth it. `tried`: each message once, whatever came of it. */
  private async prefetchRound(tried: Set<string>): Promise<boolean> {
    const cache = this.deps.cache
    const { days, max } = this.deps.ahead ?? AHEAD
    const since = this.now() - days * DAY
    const sent = this.role('sent')
    const candidates = [this.inbox, ...(sent ? [sent] : [])]
      .flatMap((path) => [...(cache.folder(path)?.items.values() ?? [])].map((env) => ({ path, env, key: `${path}\n${env.uid}` })))
      .filter(({ env, key }) => env.date >= since && env.size <= max && !env.preview && !tried.has(key))
      .sort((a, b) => b.env.date - a.env.date)
      .slice(0, BODIES_PER_ROUND)
    for (const { path, env, key } of candidates) {
      if (!this.session) return false
      tried.add(key)
      try {
        const source = await this.source(path, env.uid)
        if (source) cache.setPreview(path, env.uid, previewOf((await this.deps.parse(source)).text) || ' ')
      } catch {
        // gone meanwhile, or unreadable: its preview stays empty
      }
    }
    for (const path of new Set(candidates.map((c) => c.path))) this.deps.onChanged(path)
    return candidates.length > 0
  }

  async stop(): Promise<void> {
    this.stopped = true
    for (const t of [this.retryTimer, this.countsTimer, ...this.changeTimers.values()]) clearTimeout(t)
    clearInterval(this.pollTimer)
    const session = this.session
    this.session = undefined
    await session?.close()
    await this.deps.cache.flush()
  }
}
