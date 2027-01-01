// An IMAP server in memory, as far as MailSession sees one: folders with UIDVALIDITY, UIDs,
// flags and CONDSTORE mod-sequences; sessions that can be dropped; any command made to fail once.
import type { MailFolderRole, MailServer } from '@shared/types/mail'
import type { FolderState, MailCredentials, MailQuery, MailSession, MailTransport, RemoteEnvelope, RemoteFlags, RemoteFolder, SmtpEnvelope } from '@shared/mail/types'

interface Stored {
  env: RemoteEnvelope
  source?: Buffer
  modseq: number
}

export interface FakeFolder {
  path: string
  role?: MailFolderRole
  selectable: boolean
  delimiter?: string
  uidValidity: string
  next: number
  modseq: number
  messages: Map<number, Stored>
}

type Command = 'connect' | 'folders' | 'open' | 'search' | 'envelopes' | 'flags' | 'source' | 'setFlags' | 'move' | 'create' | 'append' | 'expunge' | 'watch' | 'settle' | 'ping' | 'send'

/** A mail the SMTP side took. */
export interface SentMail {
  server: MailServer
  envelope: SmtpEnvelope
  raw: Buffer
}

/** A header of a raw message, unfolded (`Message-ID`, `Subject` …). */
export function headerOf(raw: Buffer | string, name: string): string | undefined {
  const head = raw.toString().split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, ' ')
  return new RegExp(`^${name}:[ \t]*(.*)$`, 'im').exec(head)?.[1].trim()
}

export class FakeMailServer {
  folders = new Map<string, FakeFolder>()
  sessions: FakeSession[] = []
  gmail = false
  condstore = true
  /** Folders can be made only below this (`INBOX.`: a server that keeps everything there). */
  root = ''
  /** APPEND tells the new UID (UIDPLUS). */
  uidplus = true
  password = 'pw'
  /** What a sign-in with a provider gives (XOAUTH2). */
  accessToken = 'token'
  /** What was sent through SMTP. */
  sent: SentMail[] = []
  username = 'max@example.com'
  /** Commands seen, in order (`open INBOX`, `search INBOX {...}`). */
  log: string[] = []
  private failures = new Map<Command, unknown[]>()
  private gates = new Map<Command, Promise<void>>()

  constructor(folders: { path: string; role?: MailFolderRole; selectable?: boolean; delimiter?: string }[] = [{ path: 'INBOX', role: 'inbox' }, { path: 'Sent', role: 'sent' }]) {
    for (const f of folders) this.folders.set(f.path, { path: f.path, role: f.role, selectable: f.selectable ?? true, delimiter: f.delimiter, uidValidity: '1', next: 1, modseq: 1, messages: new Map() })
  }

  /** The next `command` throws `err` (several calls: several times). */
  fail(command: Command, err: unknown, times = 1): void {
    this.failures.set(command, [...(this.failures.get(command) ?? []), ...Array<unknown>(times).fill(err)])
  }

  /** `command` waits until the returned function is called (a slow server, to see what happens meanwhile). */
  gate(command: Command): () => void {
    let open!: () => void
    this.gates.set(command, new Promise<void>((resolve) => (open = resolve)))
    return () => {
      this.gates.delete(command)
      open()
    }
  }

  async step(command: Command, detail = ''): Promise<void> {
    this.log.push(detail ? `${command} ${detail}` : command)
    await this.gates.get(command)
    const queue = this.failures.get(command)
    if (queue?.length) throw queue.shift()
  }

  folder(path: string): FakeFolder {
    const f = this.folders.get(path)
    if (!f) throw Object.assign(new Error(`Mailbox doesn't exist: ${path}`), { responseText: 'NONEXISTENT' })
    return f
  }

  /** A message arrives: its UID. */
  deliver(path: string, env: Partial<RemoteEnvelope> = {}, source?: string): number {
    const f = this.folder(path)
    const uid = f.next++
    f.modseq++
    f.messages.set(uid, { env: { uid, references: [], to: [], cc: [], subject: `Mail ${uid}`, date: Date.now(), flags: [], size: 100, attachments: false, ...env }, source: source === undefined ? undefined : Buffer.from(source), modseq: f.modseq })
    return uid
  }

  /** The server sets flags itself (another mail program). */
  setFlags(path: string, uid: number, flags: string[]): void {
    const f = this.folder(path)
    const m = f.messages.get(uid)!
    f.modseq++
    m.env = { ...m.env, flags }
    m.modseq = f.modseq
  }

  expunge(path: string, uid: number): void {
    this.folder(path).messages.delete(uid)
  }

  /** UIDVALIDITY changes: every message gets a new UID. */
  renumber(path: string): void {
    const f = this.folder(path)
    const old = [...f.messages.values()]
    f.uidValidity = String(Number(f.uidValidity) + 1)
    f.messages = new Map()
    f.next = 1
    for (const m of old) {
      const uid = f.next++
      f.messages.set(uid, { ...m, env: { ...m.env, uid } })
    }
  }

  private knows(creds: MailCredentials): boolean {
    return creds.accessToken === undefined ? creds.password === this.password : creds.accessToken === this.accessToken
  }

  transport(): MailTransport & { smtp: MailCredentials[] } {
    const smtp: MailCredentials[] = []
    return {
      smtp,
      connect: async (_server: MailServer, creds: MailCredentials) => {
        await this.step('connect')
        if (!this.knows(creds) || creds.username !== this.username) throw Object.assign(new Error('Invalid credentials'), { authenticationFailed: true, responseText: 'Invalid credentials (Failure)' })
        const session = new FakeSession(this)
        this.sessions.push(session)
        return session
      },
      verifySmtp: async (_server: MailServer, creds: MailCredentials) => {
        smtp.push(creds)
        if (!this.knows(creds)) throw Object.assign(new Error('535 Authentication failed'), { code: 'EAUTH', response: '535 Authentication failed' })
      },
      send: async (server: MailServer, creds: MailCredentials, envelope: SmtpEnvelope, raw: Buffer) => {
        await this.step('send', envelope.to.join(','))
        if (!this.knows(creds)) throw Object.assign(new Error('535 Authentication failed'), { code: 'EAUTH', response: '535 Authentication failed' })
        this.sent.push({ server, envelope, raw })
        return []
      }
    }
  }

  /** The last session that is still connected. */
  get session(): FakeSession | undefined {
    return this.sessions.filter((s) => !s.closed).at(-1)
  }
}

export class FakeSession implements MailSession {
  closed = false
  watched?: string
  settled = 0
  private closeListeners: ((err?: Error) => void)[] = []
  private changeListeners: ((path: string) => void)[] = []

  constructor(private readonly server: FakeMailServer) {}

  get gmail(): boolean {
    return this.server.gmail
  }

  onClose(listener: (err?: Error) => void): void {
    this.closeListeners.push(listener)
  }

  onChange(listener: (path: string) => void): void {
    this.changeListeners.push(listener)
  }

  /** The server tells about a change in the watched folder (IDLE). */
  change(path: string): void {
    for (const fn of this.changeListeners) fn(path)
  }

  /** The connection drops. */
  drop(err?: Error): void {
    if (this.closed) return
    this.closed = true
    for (const fn of this.closeListeners) fn(err)
  }

  private alive(): void {
    if (this.closed) throw Object.assign(new Error('Connection not available'), { code: 'NoConnection' })
  }

  async folders(): Promise<RemoteFolder[]> {
    await this.server.step('folders')
    this.alive()
    return [...this.server.folders.values()].map((f) => ({
      path: f.path,
      name: f.path.split(f.delimiter ?? '/').at(-1)!,
      delimiter: f.delimiter ?? '/',
      role: f.role,
      selectable: f.selectable,
      unread: [...f.messages.values()].filter((m) => !m.env.flags.includes('\\Seen')).length,
      total: f.messages.size
    }))
  }

  async open(path: string): Promise<FolderState> {
    await this.server.step('open', path)
    this.alive()
    const f = this.server.folder(path)
    return { uidValidity: f.uidValidity, exists: f.messages.size, highestModseq: this.server.condstore ? String(f.modseq) : undefined }
  }

  async search(path: string, query: MailQuery): Promise<number[]> {
    await this.server.step('search', `${path} ${JSON.stringify(query)}`)
    this.alive()
    const all = [...this.server.folder(path).messages.values()].map((m) => m.env)
    let hits = all
    if (query.uids) {
      const from = Number(query.uids.split(':')[0])
      hits = all.filter((e) => e.uid >= from)
      // `n:*` with n above the newest UID still matches the newest (RFC 3501's *).
      if (!hits.length && all.length) hits = [all.reduce((a, b) => (a.uid > b.uid ? a : b))]
    }
    if (query.since) hits = hits.filter((e) => e.date >= query.since!.getTime())
    if (query.before) hits = hits.filter((e) => e.date < query.before!.getTime())
    if (query.text) hits = hits.filter((e) => e.subject.toLowerCase().includes(query.text!.toLowerCase()))
    if (query.gmail) hits = hits.filter((e) => e.subject.toLowerCase().includes(query.gmail!.toLowerCase()))
    if (query.messageId) hits = hits.filter((e) => e.messageId === query.messageId)
    return hits.map((e) => e.uid)
  }

  async envelopes(path: string, uids: number[]): Promise<RemoteEnvelope[]> {
    await this.server.step('envelopes', `${path} ${uids.length}`)
    this.alive()
    const f = this.server.folder(path)
    return uids.flatMap((uid) => (f.messages.has(uid) ? [structuredClone(f.messages.get(uid)!.env)] : []))
  }

  async flags(path: string, uids: number[], changedSince?: string): Promise<RemoteFlags[]> {
    await this.server.step('flags', `${path}${changedSince ? ` since ${changedSince}` : ''}`)
    this.alive()
    const f = this.server.folder(path)
    return uids.flatMap((uid) => {
      const m = f.messages.get(uid)
      if (!m || (changedSince !== undefined && m.modseq <= Number(changedSince))) return []
      return [{ uid, flags: [...m.env.flags] }]
    })
  }

  async source(path: string, uid: number): Promise<Buffer | null> {
    await this.server.step('source', `${path} ${uid}`)
    this.alive()
    return this.server.folder(path).messages.get(uid)?.source ?? null
  }

  async setFlags(path: string, uids: number[], add: string[], remove: string[]): Promise<void> {
    await this.server.step('setFlags', `${path} ${uids.join(',')} +${add.join(',')} -${remove.join(',')}`)
    this.alive()
    for (const uid of uids) {
      const m = this.server.folder(path).messages.get(uid)
      if (m) this.server.setFlags(path, uid, [...new Set([...m.env.flags.filter((x) => !remove.includes(x)), ...add])])
    }
  }

  async move(path: string, uids: number[], to: string): Promise<void> {
    await this.server.step('move', `${path} ${uids.join(',')} → ${to}`)
    this.alive()
    const from = this.server.folder(path)
    const target = this.server.folder(to)
    for (const uid of uids) {
      const m = from.messages.get(uid)
      if (!m) continue
      from.messages.delete(uid)
      const next = target.next++
      target.messages.set(next, { ...m, env: { ...m.env, uid: next } })
    }
  }

  async create(path: string): Promise<string> {
    await this.server.step('create', path)
    this.alive()
    if (!path.startsWith(this.server.root)) throw Object.assign(new Error('NO'), { responseText: 'Invalid mailbox name.' })
    const delimiter = [...this.server.folders.values()][0].delimiter
    const roles: Record<string, MailFolderRole> = { Sent: 'sent', Drafts: 'drafts', Trash: 'trash', Archive: 'archive' }
    this.server.folders.set(path, { path, role: roles[path.slice(this.server.root.length)], selectable: true, delimiter, uidValidity: '1', next: 1, modseq: 1, messages: new Map() })
    return path
  }

  async append(path: string, raw: Buffer, flags: string[]): Promise<number | undefined> {
    await this.server.step('append', `${path} ${flags.join(',')}`)
    this.alive()
    const subject = headerOf(raw, 'Subject') ?? ''
    const uid = this.server.deliver(path, { messageId: headerOf(raw, 'Message-ID'), subject, flags: [...flags], size: raw.length }, raw.toString())
    return this.server.uidplus ? uid : undefined
  }

  async expunge(path: string, uids: number[]): Promise<void> {
    await this.server.step('expunge', `${path} ${uids.join(',')}`)
    this.alive()
    for (const uid of uids) this.server.expunge(path, uid)
  }

  async watch(path: string): Promise<void> {
    await this.server.step('watch', path)
    this.alive()
    this.watched = path
  }

  async settle(): Promise<void> {
    this.settled++
    await this.server.step('settle')
  }

  async ping(): Promise<void> {
    await this.server.step('ping')
    this.alive()
  }

  async close(): Promise<void> {
    this.drop()
  }

  abort(err: Error): void {
    this.drop(err)
  }
}
