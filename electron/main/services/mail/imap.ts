import { ImapFlow, type FetchMessageObject, type ListResponse, type MessageAddressObject, type MessageStructureObject, type SearchObject } from 'imapflow'
import type { ConnectionOptions } from 'node:tls'
import nodemailer from 'nodemailer'
import type { MailAddress, MailFolderRole, MailServer } from '@shared/types/mail'
import { mailError } from '@shared/mail/errors'
import type { FolderState, MailCredentials, MailQuery, MailSession, MailTransport, RemoteEnvelope, RemoteFolder, SmtpEnvelope } from '@shared/mail/types'

const ROLES: Record<string, MailFolderRole> = {
  '\\Inbox': 'inbox',
  '\\Sent': 'sent',
  '\\Drafts': 'drafts',
  '\\Archive': 'archive',
  '\\Trash': 'trash',
  '\\Junk': 'junk',
  '\\All': 'all',
  '\\Flagged': 'flagged'
}

const TIMEOUTS = { connectionTimeout: 20_000, greetingTimeout: 15_000, socketTimeout: 5 * 60_000 }

function address(a?: MessageAddressObject): MailAddress | undefined {
  if (!a?.address) return undefined
  return a.name ? { name: a.name, address: a.address } : { address: a.address }
}

function addresses(list?: MessageAddressObject[]): MailAddress[] {
  return (list ?? []).map(address).filter((a): a is MailAddress => !!a)
}

/** A part someone would call an attachment: marked as one, or a file that isn't text. */
export function hasAttachment(node?: MessageStructureObject): boolean {
  if (!node) return false
  if (node.disposition === 'attachment') return true
  if (!node.type.startsWith('multipart/') && !node.type.startsWith('text/') && (node.dispositionParameters?.filename || node.parameters?.name) && node.disposition !== 'inline') return true
  return (node.childNodes ?? []).some(hasAttachment)
}

/** The Message-IDs a References header names, in order. */
export function referencesOf(headers?: Buffer): string[] {
  if (!headers) return []
  const unfolded = headers.toString('latin1').replace(/\r?\n[ \t]+/g, ' ')
  const line = /^references:(.*)$/im.exec(unfolded)?.[1] ?? ''
  return line.match(/<[^<>\s]+>/g) ?? []
}

export function toEnvelope(msg: FetchMessageObject): RemoteEnvelope {
  const env = msg.envelope ?? {}
  const date = env.date ?? msg.internalDate
  return {
    uid: msg.uid,
    messageId: env.messageId,
    inReplyTo: env.inReplyTo,
    references: referencesOf(msg.headers),
    gmailThread: msg.threadId,
    from: address(env.from?.[0]),
    to: addresses(env.to),
    cc: addresses(env.cc),
    subject: env.subject ?? '',
    date: date ? new Date(date).getTime() || 0 : 0,
    flags: [...(msg.flags ?? [])],
    size: msg.size ?? 0,
    attachments: hasAttachment(msg.bodyStructure)
  }
}

export function toFolder(item: ListResponse): RemoteFolder {
  return {
    path: item.path,
    name: item.name,
    delimiter: item.delimiter,
    role: item.specialUse ? ROLES[item.specialUse] : undefined,
    selectable: !item.flags.has('\\Noselect') && !item.flags.has('\\NonExistent'),
    unread: item.status?.unseen ?? 0,
    total: item.status?.messages ?? 0
  }
}

/** UIDs as an IMAP set: `[1,2,3,7]` → `1:3,7`. */
export function uidSet(uids: number[]): string {
  const sorted = [...new Set(uids)].sort((a, b) => a - b)
  const parts: string[] = []
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]
    while (sorted[i + 1] === sorted[i] + 1) i++
    parts.push(start === sorted[i] ? String(start) : `${start}:${sorted[i]}`)
  }
  return parts.join(',')
}

function searchOf(query: MailQuery): SearchObject {
  if (query.gmail) return { gmraw: query.gmail }
  const search: SearchObject = {}
  if (query.uids) search.uid = query.uids
  if (query.since) search.since = query.since
  if (query.before) search.before = query.before
  if (query.text) search.text = query.text
  if (query.messageId) search.header = { 'message-id': query.messageId }
  return Object.keys(search).length ? search : { all: true }
}

/** One imapflow connection as a MailSession: commands in their folder's lock, IDLE on the watched folder in between. */
export class ImapSession implements MailSession {
  private watched?: string
  /** Another folder is selected: IDLE watches that one, not the watched. */
  private away = false
  private closeListeners: ((err?: Error) => void)[] = []
  private changeListeners: ((path: string) => void)[] = []
  private lastError?: Error

  constructor(private readonly client: ImapFlow) {
    client.on('error', (err: Error) => {
      this.lastError = err
    })
    client.on('close', () => {
      for (const fn of this.closeListeners) fn(this.lastError)
    })
    const changed = (data: { path: string }): void => {
      for (const fn of this.changeListeners) fn(data.path)
    }
    client.on('exists', changed)
    client.on('expunge', changed)
    client.on('flags', changed)
  }

  get gmail(): boolean {
    return this.client.capabilities.has('X-GM-EXT-1')
  }

  onClose(listener: (err?: Error) => void): void {
    this.closeListeners.push(listener)
  }

  onChange(listener: (path: string) => void): void {
    this.changeListeners.push(listener)
  }

  async folders(): Promise<RemoteFolder[]> {
    const list = await this.client.list({ statusQuery: { messages: true, unseen: true } })
    return list.map(toFolder)
  }

  /** `fn` with `path` selected. Another folder than the watched one stays selected until `settle`. */
  private async in<T>(path: string, fn: () => Promise<T>): Promise<T> {
    const lock = await this.client.getMailboxLock(path)
    if (path !== this.watched) this.away = true
    try {
      return await fn()
    } finally {
      lock.release()
    }
  }

  async settle(): Promise<void> {
    if (!this.away || !this.watched) return
    this.away = false
    await this.client.mailboxOpen(this.watched)
    // What arrived while another folder was selected came without an event.
    for (const fn of this.changeListeners) fn(this.watched)
  }

  open(path: string): Promise<FolderState> {
    return this.in(path, async () => {
      const box = this.client.mailbox
      if (!box) throw new Error(`${path} could not be selected`)
      return { uidValidity: String(box.uidValidity), exists: box.exists, highestModseq: box.highestModseq === undefined ? undefined : String(box.highestModseq) }
    })
  }

  search(path: string, query: MailQuery): Promise<number[]> {
    return this.in(path, async () => (await this.client.search(searchOf(query), { uid: true })) || [])
  }

  envelopes(path: string, uids: number[]): Promise<RemoteEnvelope[]> {
    if (!uids.length) return Promise.resolve([])
    return this.in(path, async () => {
      const query = { uid: true, envelope: true, flags: true, internalDate: true, size: true, bodyStructure: true, headers: ['references'], threadId: this.gmail }
      return (await this.client.fetchAll(uidSet(uids), query, { uid: true })).map(toEnvelope)
    })
  }

  flags(path: string, uids: number[], changedSince?: string): Promise<{ uid: number; flags: string[] }[]> {
    if (!uids.length) return Promise.resolve([])
    return this.in(path, async () => {
      const options = changedSince === undefined ? { uid: true } : { uid: true, changedSince: BigInt(changedSince) }
      return (await this.client.fetchAll(uidSet(uids), { uid: true, flags: true }, options)).map((m) => ({ uid: m.uid, flags: [...(m.flags ?? [])] }))
    })
  }

  source(path: string, uid: number): Promise<Buffer | null> {
    return this.in(path, async () => {
      const msg = await this.client.fetchOne(String(uid), { uid: true, source: true }, { uid: true })
      return (msg && msg.source) || null
    })
  }

  setFlags(path: string, uids: number[], add: string[], remove: string[]): Promise<void> {
    return this.in(path, async () => {
      const range = uidSet(uids)
      if (add.length) await this.client.messageFlagsAdd(range, add, { uid: true })
      if (remove.length) await this.client.messageFlagsRemove(range, remove, { uid: true })
    })
  }

  move(path: string, uids: number[], to: string): Promise<void> {
    return this.in(path, async () => {
      await this.client.messageMove(uidSet(uids), to, { uid: true })
    })
  }

  async create(path: string): Promise<string> {
    // (One that is there already is no error; the server's prefix is put before it where it needs one.)
    return (await this.client.mailboxCreate(path)).path
  }

  async append(path: string, raw: Buffer, flags: string[]): Promise<number | undefined> {
    // APPEND needs no folder selected: IDLE pauses for it, the watched folder stays.
    const res = await this.client.append(path, raw, flags)
    return (res && res.uid) || undefined
  }

  expunge(path: string, uids: number[]): Promise<void> {
    if (!uids.length) return Promise.resolve()
    return this.in(path, async () => {
      await this.client.messageDelete(uidSet(uids), { uid: true })
    })
  }

  async watch(path: string): Promise<void> {
    this.watched = path
    this.away = false
    await this.client.mailboxOpen(path)
  }

  ping(): Promise<void> {
    return this.client.noop()
  }

  abort(err: Error): void {
    this.lastError = err
    this.client.close()
  }

  async close(): Promise<void> {
    try {
      await this.client.logout()
    } catch {
      this.client.close()
    }
  }
}

/**
 * The real servers: imapflow for IMAP, nodemailer to check SMTP. TLS certificates are always
 * checked; `tls` adds to that (the tests' own CA), it never turns it off.
 */
export function createImapTransport(opts: { tls?: ConnectionOptions } = {}): MailTransport {
  return {
    async connect(server: MailServer, credentials: MailCredentials): Promise<MailSession> {
      const client = new ImapFlow({
        host: server.host,
        port: server.port,
        secure: server.security === 'tls',
        doSTARTTLS: server.security === 'starttls' ? true : undefined,
        servername: server.host,
        tls: { ...opts.tls, rejectUnauthorized: true },
        auth: credentials.accessToken === undefined ? { user: credentials.username, pass: credentials.password } : { user: credentials.username, accessToken: credentials.accessToken },
        logger: false,
        clientInfo: { name: 'Mindeck' },
        // IDLE again every few minutes — servers drop it after ~30 (RFC 2177).
        maxIdleTime: 5 * 60_000,
        // Back to IDLE a second after the last command (imapflow waits 15 s): new mail within seconds even
        // while previews load or flags go out — a sync's own commands run back to back, IDLE never between them.
        autoIdleDelay: 1000,
        ...TIMEOUTS
      })
      await client.connect()
      return new ImapSession(client)
    },

    async verifySmtp(server: MailServer, credentials: MailCredentials): Promise<void> {
      const transport = smtp(server, credentials)
      try {
        await transport.verify()
      } finally {
        transport.close()
      }
    },

    async send(server: MailServer, credentials: MailCredentials, envelope: SmtpEnvelope, raw: Buffer): Promise<string[]> {
      let handedOver = false
      const transport = smtp(server, credentials, () => (handedOver = true))
      try {
        const { rejected } = await transport.sendMail({ envelope: { from: envelope.from, to: envelope.to }, raw })
        return rejected.map(String)
      } catch (err) {
        // Refused in the server's words: not sent. No answer after all of it went over: nobody knows.
        if (handedOver && (err as { responseCode?: unknown }).responseCode === undefined) throw mailError('mail-unknown', (err as Error).message)
        throw err
      } finally {
        transport.close()
      }
    }
  }

  /** `onHandedOver`: the whole message is with the server (nodemailer says so only in its log). */
  function smtp(server: MailServer, credentials: MailCredentials, onHandedOver?: () => void) {
    const quiet = (): void => {}
    const info = (entry: { tnx?: string }): void => {
      if (entry.tnx === 'message') onHandedOver?.()
    }
    return nodemailer.createTransport({
      logger: { level: quiet, trace: quiet, debug: quiet, info, warn: quiet, error: quiet, fatal: quiet },
      host: server.host,
      port: server.port,
      secure: server.security === 'tls',
      requireTLS: server.security === 'starttls',
      tls: { ...opts.tls, rejectUnauthorized: true, servername: server.host },
      auth: credentials.accessToken === undefined ? { user: credentials.username, pass: credentials.password } : { type: 'OAuth2', user: credentials.username, accessToken: credentials.accessToken },
      connectionTimeout: TIMEOUTS.connectionTimeout,
      greetingTimeout: TIMEOUTS.greetingTimeout,
      // A large attachment over a slow line: minutes, not the default 10.
      socketTimeout: TIMEOUTS.socketTimeout
    })
  }
}

export const imapTransport: MailTransport = createImapTransport()
