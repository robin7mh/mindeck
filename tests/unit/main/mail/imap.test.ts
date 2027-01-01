import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const flow = vi.hoisted(() => ({ instances: [] as { opts: Record<string, unknown> }[], connect: vi.fn() }))
const mailer = vi.hoisted(() => ({ opts: [] as Record<string, unknown>[], verify: vi.fn(), close: vi.fn(), sendMail: vi.fn(async (_mail: unknown) => ({ rejected: [] as string[] })) }))
vi.mock('imapflow', () => ({
  ImapFlow: class extends EventEmitter {
    capabilities = new Map()
    constructor(public opts: Record<string, unknown>) {
      super()
      flow.instances.push(this)
    }
    connect = flow.connect
  }
}))
vi.mock('nodemailer', () => ({
  default: {
    createTransport: (opts: Record<string, unknown>) => {
      mailer.opts.push(opts)
      return { verify: mailer.verify, close: mailer.close, sendMail: mailer.sendMail }
    }
  }
}))

import { createImapTransport, hasAttachment, ImapSession, referencesOf, toEnvelope, toFolder, uidSet } from '../../../../electron/main/services/mail/imap'
import type { FetchMessageObject, ImapFlow, ListResponse, MessageStructureObject } from 'imapflow'

beforeEach(() => {
  flow.instances.length = 0
  mailer.opts.length = 0
})

describe('helpers', () => {
  it('finds attachments the way people mean them', () => {
    const node = (over: Partial<MessageStructureObject>): MessageStructureObject => ({ part: '1', type: 'text/plain', ...over }) as MessageStructureObject
    expect(hasAttachment(undefined)).toBe(false)
    expect(hasAttachment(node({ disposition: 'attachment' }))).toBe(true)
    expect(hasAttachment(node({ type: 'application/pdf', parameters: { name: 'a.pdf' } }))).toBe(true)
    expect(hasAttachment(node({ type: 'application/pdf', dispositionParameters: { filename: 'a.pdf' } }))).toBe(true)
    expect(hasAttachment(node({ type: 'image/png', parameters: { name: 'logo.png' }, disposition: 'inline' }))).toBe(false)
    expect(hasAttachment(node({ type: 'image/png' }))).toBe(false)
    expect(hasAttachment(node({ type: 'text/calendar', parameters: { name: 'x.ics' } }))).toBe(false)
    expect(hasAttachment(node({ type: 'multipart/mixed', childNodes: [node({}), node({ type: 'application/zip', parameters: { name: 'x.zip' } })] }))).toBe(true)
    expect(hasAttachment(node({ type: 'multipart/alternative', parameters: { name: 'x' } }))).toBe(false)
  })

  it('reads References, also folded over lines', () => {
    expect(referencesOf(undefined)).toEqual([])
    expect(referencesOf(Buffer.from('References: <a@x>\r\n\t<b@x>\r\n <c@x>\r\n\r\n'))).toEqual(['<a@x>', '<b@x>', '<c@x>'])
    expect(referencesOf(Buffer.from('Subject: x\r\n'))).toEqual([])
    expect(referencesOf(Buffer.from('references: nothing here\r\n'))).toEqual([])
  })

  it('turns what the server sends into envelopes and folders', () => {
    expect(
      toEnvelope({
        uid: 4,
        seq: 1,
        envelope: { date: new Date(5000), subject: 'S', messageId: '<m@x>', inReplyTo: '<p@x>', from: [{ name: 'Max', address: 'max@example.com' }], to: [{ address: 'a@example.com' }, { name: 'Gruppe' }], cc: [] },
        flags: new Set(['\\Seen']),
        size: 10,
        threadId: '77'
      } as unknown as FetchMessageObject)
    ).toEqual({ uid: 4, messageId: '<m@x>', inReplyTo: '<p@x>', references: [], gmailThread: '77', from: { name: 'Max', address: 'max@example.com' }, to: [{ address: 'a@example.com' }], cc: [], subject: 'S', date: 5000, flags: ['\\Seen'], size: 10, attachments: false })
    expect(toEnvelope({ uid: 1, seq: 1, internalDate: 'Mon, 01 Jan 2024 00:00:00 +0000' } as unknown as FetchMessageObject)).toMatchObject({ subject: '', date: 1704067200000, flags: [], size: 0, from: undefined, to: [] })
    expect(toEnvelope({ uid: 1, seq: 1, internalDate: 'kaputt' } as unknown as FetchMessageObject).date).toBe(0)
    expect(toEnvelope({ uid: 1, seq: 1 } as unknown as FetchMessageObject).date).toBe(0)
    const list = (over: Partial<ListResponse>): ListResponse => ({ path: 'P', name: 'P', delimiter: '/', flags: new Set(), ...over }) as ListResponse
    expect(toFolder(list({ specialUse: '\\Sent', status: { path: 'P', messages: 3, unseen: 1 } }))).toEqual({ path: 'P', name: 'P', delimiter: '/', role: 'sent', selectable: true, unread: 1, total: 3 })
    expect(toFolder(list({ specialUse: '\\Important', flags: new Set(['\\Noselect']) }))).toMatchObject({ role: undefined, selectable: false, unread: 0, total: 0 })
    expect(toFolder(list({ flags: new Set(['\\NonExistent']) })).selectable).toBe(false)
  })

  it('writes UID sets compactly', () => {
    expect(uidSet([7, 1, 3, 2, 2, 9, 10])).toBe('1:3,7,9:10')
    expect(uidSet([5])).toBe('5')
    expect(uidSet([])).toBe('')
  })
})

/** An imapflow client as far as ImapSession uses it. */
function fakeClient() {
  const client = Object.assign(new EventEmitter(), {
    capabilities: new Map<string, boolean>(),
    mailbox: { uidValidity: 7n, exists: 3, highestModseq: 99n } as unknown,
    list: vi.fn(async () => [{ path: 'INBOX', name: 'INBOX', delimiter: '/', flags: new Set(), specialUse: '\\Inbox' }]),
    getMailboxLock: vi.fn(async () => ({ release: vi.fn() })),
    mailboxOpen: vi.fn(async () => ({})),
    search: vi.fn(async (): Promise<number[] | false> => [1, 2]),
    fetchAll: vi.fn(async () => [{ uid: 1, seq: 1, flags: new Set(['\\Seen']) }]),
    fetchOne: vi.fn(async (): Promise<unknown> => ({ uid: 1, source: Buffer.from('raw') })),
    messageFlagsAdd: vi.fn(async () => true),
    messageFlagsRemove: vi.fn(async () => true),
    messageMove: vi.fn(async () => ({})),
    mailboxCreate: vi.fn(async (path: string) => ({ path: `INBOX.${path}`, created: true })),
    append: vi.fn(async (): Promise<unknown> => ({ destination: 'Drafts', uid: 12, uidValidity: 7n })),
    messageDelete: vi.fn(async () => true),
    noop: vi.fn(async () => {}),
    logout: vi.fn(async () => {}),
    close: vi.fn()
  })
  return client
}

describe('ImapSession', () => {
  it('runs each command in its folder and tells about changes and the end', async () => {
    const client = fakeClient()
    const session = new ImapSession(client as unknown as ImapFlow)
    const changes: string[] = []
    const closes: (Error | undefined)[] = []
    session.onChange((p) => changes.push(p))
    session.onClose((e) => closes.push(e))
    expect(session.gmail).toBe(false)
    client.capabilities.set('X-GM-EXT-1', true)
    expect(session.gmail).toBe(true)

    expect(await session.folders()).toMatchObject([{ path: 'INBOX', role: 'inbox' }])
    expect(await session.open('INBOX')).toEqual({ uidValidity: '7', exists: 3, highestModseq: '99' })
    client.mailbox = { uidValidity: 8n, exists: 0 }
    expect(await session.open('INBOX')).toEqual({ uidValidity: '8', exists: 0, highestModseq: undefined })
    client.mailbox = false
    await expect(session.open('Weg')).rejects.toThrow('Weg could not be selected')
    client.mailbox = { uidValidity: 7n, exists: 3 }

    expect(await session.search('INBOX', { gmail: 'has:attachment' })).toEqual([1, 2])
    expect(client.search).toHaveBeenLastCalledWith({ gmraw: 'has:attachment' }, { uid: true })
    await session.search('INBOX', { uids: '1:5', since: new Date(1), before: new Date(2), text: 'x' })
    expect(client.search).toHaveBeenLastCalledWith({ uid: '1:5', since: new Date(1), before: new Date(2), text: 'x' }, { uid: true })
    client.search.mockResolvedValueOnce(false)
    expect(await session.search('INBOX', {})).toEqual([])
    expect(client.search).toHaveBeenLastCalledWith({ all: true }, { uid: true })

    expect(await session.envelopes('INBOX', [])).toEqual([])
    expect(await session.envelopes('INBOX', [1])).toMatchObject([{ uid: 1, flags: ['\\Seen'] }])
    expect(client.fetchAll).toHaveBeenLastCalledWith('1', expect.objectContaining({ threadId: true, headers: ['references'] }), { uid: true })
    expect(await session.flags('INBOX', [])).toEqual([])
    expect(await session.flags('INBOX', [1, 2])).toEqual([{ uid: 1, flags: ['\\Seen'] }])
    expect(client.fetchAll).toHaveBeenLastCalledWith('1:2', { uid: true, flags: true }, { uid: true })
    client.fetchAll.mockResolvedValueOnce([{ uid: 2, seq: 1 }] as never)
    expect(await session.flags('INBOX', [2], '42')).toEqual([{ uid: 2, flags: [] }])
    expect(client.fetchAll).toHaveBeenLastCalledWith('2', { uid: true, flags: true }, { uid: true, changedSince: 42n })

    expect(String(await session.source('INBOX', 1))).toBe('raw')
    client.fetchOne.mockResolvedValueOnce(false)
    expect(await session.source('INBOX', 1)).toBeNull()
    client.fetchOne.mockResolvedValueOnce({ uid: 1 })
    expect(await session.source('INBOX', 1)).toBeNull()

    await session.setFlags('INBOX', [1], ['\\Seen'], [])
    await session.setFlags('INBOX', [1], [], ['\\Flagged'])
    expect(client.messageFlagsAdd).toHaveBeenCalledTimes(1)
    expect(client.messageFlagsRemove).toHaveBeenCalledWith('1', ['\\Flagged'], { uid: true })
    await session.move('INBOX', [1, 2], 'Archiv')
    expect(client.messageMove).toHaveBeenCalledWith('1:2', 'Archiv', { uid: true })
    // A folder made: where the server has it (its prefix before the name).
    expect(await session.create('Sent')).toBe('INBOX.Sent')
    // APPEND: its UID where the server tells; expunged: only those UIDs.
    expect(await session.append('Drafts', Buffer.from('raw'), ['\\Draft'])).toBe(12)
    expect(client.append).toHaveBeenLastCalledWith('Drafts', Buffer.from('raw'), ['\\Draft'])
    client.append.mockResolvedValueOnce({ destination: 'Drafts' })
    expect(await session.append('Drafts', Buffer.from('raw'), [])).toBeUndefined()
    client.append.mockResolvedValueOnce(false)
    expect(await session.append('Drafts', Buffer.from('raw'), [])).toBeUndefined()
    await session.expunge('Drafts', [])
    expect(client.messageDelete).not.toHaveBeenCalled()
    await session.expunge('Drafts', [3, 4])
    expect(client.messageDelete).toHaveBeenCalledWith('3:4', { uid: true })
    await session.search('Drafts', { messageId: '<d@x>' })
    expect(client.search).toHaveBeenLastCalledWith({ header: { 'message-id': '<d@x>' } }, { uid: true })

    // IDLE watches the inbox; after a command in another folder, settle selects it again.
    await session.settle()
    expect(client.mailboxOpen).not.toHaveBeenCalled()
    await session.watch('INBOX')
    await session.settle()
    expect(client.mailboxOpen).toHaveBeenCalledTimes(1)
    await session.open('INBOX')
    await session.settle()
    expect(client.mailboxOpen).toHaveBeenCalledTimes(1)
    client.mailbox = { uidValidity: 1n, exists: 0 }
    await session.open('Sent')
    await session.settle()
    expect(client.mailboxOpen).toHaveBeenCalledTimes(2)
    expect(changes).toEqual(['INBOX'])
    for (const event of ['exists', 'expunge', 'flags']) client.emit(event, { path: 'INBOX' })
    expect(changes).toHaveLength(4)

    client.emit('error', new Error('reset'))
    client.emit('close')
    expect(closes).toEqual([new Error('reset')])

    await session.ping()
    expect(client.noop).toHaveBeenCalledTimes(1)
    // Given up: closed without a word, the reason told.
    session.abort(new Error('silent'))
    expect(client.close).toHaveBeenCalledTimes(1)
    client.emit('close')
    expect(closes.at(-1)).toEqual(new Error('silent'))

    await session.close()
    expect(client.logout).toHaveBeenCalled()
    client.logout.mockRejectedValueOnce(new Error('gone'))
    await session.close()
    expect(client.close).toHaveBeenCalledTimes(2)
  })
})

describe('createImapTransport', () => {
  const creds = { username: 'max', password: 'pw' }

  it('always checks certificates — TLS or STARTTLS, IMAP and SMTP', async () => {
    const transport = createImapTransport({ tls: { ca: 'CA', rejectUnauthorized: false } })
    await transport.connect({ host: 'imap.example.com', port: 993, security: 'tls' }, creds)
    await transport.connect({ host: 'imap.example.com', port: 143, security: 'starttls' }, creds)
    expect(flow.instances[0].opts).toMatchObject({ secure: true, doSTARTTLS: undefined, servername: 'imap.example.com', tls: { ca: 'CA', rejectUnauthorized: true }, auth: { user: 'max', pass: 'pw' }, autoIdleDelay: 1000 })
    expect(flow.instances[1].opts).toMatchObject({ secure: false, doSTARTTLS: true })

    await transport.connect({ host: 'imap.gmail.com', port: 993, security: 'tls' }, { username: 'max', accessToken: 'token' })
    expect(flow.instances[2].opts).toMatchObject({ auth: { user: 'max', accessToken: 'token' } })

    await transport.verifySmtp({ host: 'smtp.example.com', port: 587, security: 'starttls' }, creds)
    expect(mailer.opts[0]).toMatchObject({ secure: false, requireTLS: true, tls: { ca: 'CA', rejectUnauthorized: true, servername: 'smtp.example.com' } })
    mailer.verify.mockRejectedValueOnce(new Error('535'))
    await expect(createImapTransport().verifySmtp({ host: 'smtp.example.com', port: 465, security: 'tls' }, creds)).rejects.toThrow('535')
    expect(mailer.opts[1]).toMatchObject({ secure: true, requireTLS: false, tls: { rejectUnauthorized: true } })
    expect(mailer.close).toHaveBeenCalledTimes(2)
    await transport.verifySmtp({ host: 'smtp.gmail.com', port: 465, security: 'tls' }, { username: 'max', accessToken: 'token' })
    expect(mailer.opts[2]).toMatchObject({ auth: { type: 'OAuth2', user: 'max', accessToken: 'token' } })
  })

  it('sends a finished mail as it is, to every recipient of the envelope — the connection closed, also when it fails', async () => {
    const transport = createImapTransport()
    const server = { host: 'smtp.example.com', port: 465, security: 'tls' as const }
    await transport.send(server, creds, { from: 'max@example.com', to: ['a@example.org', 'bcc@example.org'] }, Buffer.from('raw'))
    expect(mailer.sendMail).toHaveBeenCalledWith({ envelope: { from: 'max@example.com', to: ['a@example.org', 'bcc@example.org'] }, raw: Buffer.from('raw') })
    expect(mailer.opts[0]).toMatchObject({ secure: true, auth: { user: 'max', pass: 'pw' }, socketTimeout: 300_000, tls: { rejectUnauthorized: true, servername: 'smtp.example.com' } })
    mailer.sendMail.mockRejectedValueOnce(Object.assign(new Error('552 too big'), { responseCode: 552 }))
    const closed = mailer.close.mock.calls.length
    await expect(transport.send(server, creds, { from: 'max@example.com', to: ['a@example.org'] }, Buffer.from('raw'))).rejects.toThrow('552')
    expect(mailer.close).toHaveBeenCalledTimes(closed + 1)
  })

  it('says "unknown" when the server had the whole mail and never answered — a refusal stays a refusal', async () => {
    const transport = createImapTransport()
    const server = { host: 'smtp.example.com', port: 465, security: 'tls' as const }
    const handOver = () => (mailer.opts.at(-1) as { logger: { info(e: object): void; debug(e: object): void } }).logger
    const go = () => transport.send(server, creds, { from: 'max@example.com', to: ['a@example.org'] }, Buffer.from('raw'))
    mailer.sendMail.mockImplementationOnce(async () => {
      handOver().debug({ tnx: 'server' })
      handOver().info({ tnx: 'message' })
      throw Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT' })
    })
    await expect(go()).rejects.toMatchObject({ code: 'mail-unknown', message: 'Timeout' })
    mailer.sendMail.mockImplementationOnce(async () => {
      handOver().info({ tnx: 'message' })
      throw Object.assign(new Error('554 spam'), { code: 'EMESSAGE', responseCode: 554 })
    })
    await expect(go()).rejects.toMatchObject({ code: 'EMESSAGE' })
    mailer.sendMail.mockImplementationOnce(async () => {
      handOver().info({ tnx: 'smtp' })
      throw Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT' })
    })
    await expect(go()).rejects.toMatchObject({ code: 'ETIMEDOUT' })
    await transport.verifySmtp(server, creds)
    handOver().info({ tnx: 'message' }) // nobody asked: nothing happens
  })
})
