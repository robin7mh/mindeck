// The real thing against a real server: MailService with imapflow and nodemailer, signed in over TLS
// to hoodiecrow-imap (an IMAP server for client tests, set up like Gmail) and smtp-server — on this
// machine, with made-up mail. IDLE, MOVE, flags, Gmail's extensions and a dropped connection included.
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { simpleParser } from 'mailparser'
import { SMTPServer } from 'smtp-server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcEvents } from '@shared/ipc/contract'
import { MailService } from '../../../../electron/main/services/mail/MailService'
import { createImapTransport } from '../../../../electron/main/services/mail/imap'
import { gmailStorage, rawMail } from './fixtures'

const require = createRequire(import.meta.url)
const hoodiecrow = require('hoodiecrow-imap') as (opts: Record<string, unknown>) => ImapServer
const certDir = join(dirname(require.resolve('hoodiecrow-imap/package.json')), 'cert')
const cert = readFileSync(join(certDir, 'server.crt'))
const key = readFileSync(join(certDir, 'server.key'))

interface ImapServer {
  listen(port: number, cb: () => void): void
  close(cb: () => void): void
  address(): { port: number }
  getMailbox(path: string): { messages: { uid: number; flags: string[]; raw: string }[] }
  appendMessage(path: string, flags: string[], date: Date, raw: string): void
  connections: Set<{ socket?: { destroy(): void } }>
}

const DAY = 86_400_000

describe('mail against a real IMAP server', () => {
  let imap: ImapServer
  let smtp: SMTPServer
  let dir: string
  let mail: MailService
  let events: { channel: keyof IpcEvents; payload: unknown }[]
  /** What the SMTP server took: who from and to (the envelope), and the mail as it came. */
  let received: { from: string; to: string[]; raw: Buffer }[]
  /** The connection breaks once the SMTP server has the whole mail: it is there, its answer isn't. */
  let cut: boolean
  const notify = vi.fn()
  const secrets = new Map<string, string>()

  beforeEach(async () => {
    const now = Date.now()
    imap = hoodiecrow({
      secureConnection: true,
      plugins: ['ID', 'IDLE', 'SPECIAL-USE', 'MOVE', 'ENABLE', 'CONDSTORE', 'UIDPLUS', 'X-GM-EXT-1', 'LIST-STATUS'],
      storage: gmailStorage([
        // Gmail's own thread id groups the conversation (X-GM-THRID).
        { raw: rawMail({ subject: 'Angebot', messageId: '<a1@example.com>', date: new Date(now - 3 * DAY) }), internaldate: new Date(now - 3 * DAY), flags: ['\\Seen'], 'X-GM-THRID': '1700000000000000001' },
        {
          raw: rawMail({ subject: 'Re: Angebot', messageId: '<a2@example.com>', inReplyTo: '<a1@example.com>', references: ['<a1@example.com>'], date: new Date(now - 2 * DAY) }),
          internaldate: new Date(now - 2 * DAY),
          'X-GM-THRID': '1700000000000000001'
        },
        {
          raw: rawMail({
            subject: 'Rechnung März',
            from: 'Shop <rechnung@shop.example>',
            html: '<p>Ihre Rechnung</p><img src="https://tracker.example/p.gif"><script>alert(1)</script>',
            attachment: { filename: 'rechnung.pdf', contentType: 'application/pdf', content: '%PDF-1.4 test' },
            date: new Date(now - DAY)
          }),
          internaldate: new Date(now - DAY)
        },
        { raw: rawMail({ subject: 'Uralt', date: new Date(now - 200 * DAY) }), internaldate: new Date(now - 200 * DAY), flags: ['\\Seen'] }
      ])
    })
    await new Promise<void>((resolve) => imap.listen(0, resolve))
    received = []
    cut = false
    smtp = new SMTPServer({
      secure: true,
      key,
      cert,
      logger: false,
      onAuth(auth, _session, cb) {
        if (auth.username === 'testuser' && auth.password === 'testpass') cb(null, { user: 'testuser' })
        else cb(new Error('Invalid username or password'))
      },
      onRcptTo: (address, _session, cb) => cb(address.address.startsWith('weg@') ? Object.assign(new Error('No such user here'), { responseCode: 550 }) : null),
      onData(stream, session, cb) {
        const chunks: Buffer[] = []
        stream.on('data', (c: Buffer) => chunks.push(c))
        stream.on('end', () => {
          const from = session.envelope.mailFrom
          received.push({ from: from ? from.address : '', to: session.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(chunks) })
          if (cut) for (const c of (smtp as unknown as { connections: Set<{ _socket: { destroy(): void } }> }).connections) c._socket.destroy()
          else cb()
        })
      }
    })
    await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', resolve))
    dir = await mkdtemp(join(tmpdir(), 'mindeck-mail-live-'))
    events = []
    notify.mockReset()
    secrets.clear()
    mail = new MailService({
      dir,
      secrets: { get: async (k) => secrets.get(k), set: async (k, v) => void (v === null ? secrets.delete(k) : secrets.set(k, v)) },
      publish: (channel, payload) => events.push({ channel, payload }),
      notify,
      locale: () => 'de',
      transport: createImapTransport({ tls: { ca: cert } }),
      downloads: join(dir, 'Downloads'),
      openPath: vi.fn(async () => {}),
      undoMs: 300
    })
    await mail.init()
  })

  afterEach(async () => {
    await mail.dispose()
    await new Promise<void>((resolve) => imap.close(resolve))
    await new Promise<void>((resolve) => smtp.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })

  const servers = () => ({
    imap: { host: 'localhost', port: imap.address().port, security: 'tls' as const },
    smtp: { host: 'localhost', port: (smtp.server.address() as { port: number }).port, security: 'tls' as const }
  })

  const addAccount = async () => {
    const account = await mail.addAccount({ email: 'testuser@example.com', password: 'testpass', username: 'testuser', name: 'Test', ...servers() })
    await vi.waitFor(() => expect(mail.accounts()[0].status.syncedAt).toBeGreaterThan(0), { timeout: 10_000 })
    return account
  }

  it('signs in, finds Gmail’s folders, lists the last 90 days and keeps no password in its files', async () => {
    const account = await addAccount()
    expect(account.status.state).not.toBe('error')
    const folders = mail.folders(account.id)
    expect(folders.map((f) => [f.path, f.role])).toEqual([
      ['INBOX', 'inbox'],
      ['[Gmail]/Drafts', 'drafts'],
      ['[Gmail]/Sent Mail', 'sent'],
      ['[Gmail]/All Mail', 'all'],
      ['[Gmail]/Spam', 'junk'],
      ['[Gmail]/Trash', 'trash'],
      ['Rechnungen', undefined]
    ])
    expect(folders[0].unread).toBe(2)
    const list = await mail.list({ accountId: account.id, role: 'inbox' })
    expect(list.items.map((e) => e.subject)).toEqual(['Rechnung März', 'Re: Angebot', 'Angebot'])
    expect(list.items[0]).toMatchObject({ seen: false, hasAttachments: true, from: { name: 'Shop', address: 'rechnung@shop.example' } })
    expect(list.more).toBe(true)
    // The password is in the secrets only.
    expect(secrets.get(`mail:${account.id}`)).toBe('testpass')
    expect(await readFile(join(dir, 'accounts.json'), 'utf8')).not.toContain('testpass')
  })

  it('reads a message safely — no script, the tracking image held back — and saves its attachment', async () => {
    const account = await addAccount()
    const [invoice] = (await mail.list({ accountId: account.id, role: 'inbox' })).items
    const message = await mail.message(invoice.id)
    expect(message.html).toContain('Ihre Rechnung')
    expect(message.html).not.toContain('script')
    expect(message.html).toContain('data-mindeck-src="https://tracker.example/p.gif"')
    expect(message.images).toBe('blocked')
    expect(message.attachments).toEqual([{ part: '0', filename: 'rechnung.pdf', contentType: 'application/pdf', size: 13, inline: false }])
    const file = await mail.attachment(invoice.id, '0', 'save')
    expect(file).toBe(join(dir, 'Downloads', 'rechnung.pdf'))
    expect(await readFile(file, 'utf8')).toBe('%PDF-1.4 test')
  })

  it('shows a conversation, marks read on the server and archives into Gmail’s All Mail', async () => {
    const account = await addAccount()
    const items = (await mail.list({ accountId: account.id, role: 'inbox' })).items
    const reply = items.find((e) => e.subject === 'Re: Angebot')!
    expect(mail.thread(reply.id).map((e) => e.subject)).toEqual(['Angebot', 'Re: Angebot'])

    mail.flag([reply.id], true)
    await vi.waitFor(() => expect(imap.getMailbox('INBOX').messages.find((m) => m.raw.includes('Re: Angebot'))?.flags).toContain('\\Seen'), { timeout: 5000 })

    mail.move([reply.id], 'archive')
    await vi.waitFor(() => expect(imap.getMailbox('[Gmail]/All Mail').messages.some((m) => m.raw.includes('Re: Angebot'))).toBe(true), { timeout: 5000 })
    expect(imap.getMailbox('INBOX').messages.some((m) => m.raw.includes('Re: Angebot'))).toBe(false)
    expect((await mail.list({ accountId: account.id, role: 'inbox' })).items.map((e) => e.subject)).toEqual(['Rechnung März', 'Angebot'])
  })

  it('gets new mail over IDLE within seconds and tells about it', async () => {
    const account = await addAccount()
    imap.appendMessage('INBOX', [], new Date(), rawMail({ subject: 'Neu da', from: 'Erika Beispiel <erika@example.com>' }))
    await vi.waitFor(async () => expect((await mail.list({ accountId: account.id, role: 'inbox' })).items[0].subject).toBe('Neu da'), { timeout: 5000 })
    expect(notify).toHaveBeenCalledWith('Erika Beispiel', 'Neu da', expect.any(Function))
    // The click opens that message.
    notify.mock.calls[0][2]()
    expect(events.at(-1)).toMatchObject({ channel: 'mail:open' })
  })

  // imapflow goes back to IDLE only after 15 quiet seconds by default: after reading (a body fetched),
  // marking read and the counts refreshing, new mail took that long. Mindeck sets a second.
  it('still gets new mail over IDLE within seconds after reading, marking read and the counts refreshing (as the app does)', async () => {
    const account = await addAccount()
    const items = (await mail.list({ accountId: account.id, role: 'inbox' })).items
    for (const item of items) {
      await mail.message(item.id)
      mail.flag([item.id], true)
    }
    // The unread counts come again 1.5 s after a change.
    await new Promise((r) => setTimeout(r, 2500))
    const sent = Date.now()
    imap.appendMessage('INBOX', [], new Date(), rawMail({ subject: 'Nach dem Lesen' }))
    await vi.waitFor(async () => expect((await mail.list({ accountId: account.id, role: 'inbox' })).items[0].subject).toBe('Nach dem Lesen'), { timeout: 8000 })
    expect(Date.now() - sent).toBeLessThan(5000)
  })

  it('finds mail in the cache and with Gmail’s own search on the server', async () => {
    const account = await addAccount()
    expect((await mail.search('rechnung')).map((e) => e.subject)).toContain('Rechnung März')
    // Older than the 90 days synced: found on the server (Gmail's All Mail).
    imap.appendMessage('[Gmail]/All Mail', ['\\Seen'], new Date(Date.now() - 300 * DAY), rawMail({ subject: 'Steuer 2025', date: new Date(Date.now() - 300 * DAY) }))
    const hits = await mail.search('Steuer', account.id)
    expect(hits.map((e) => e.subject)).toEqual(['Steuer 2025'])
    expect((await mail.message(hits[0].id)).subject).toBe('Steuer 2025')
  })

  it('loads older messages than the window when the list reaches them', async () => {
    const account = await addAccount()
    const first = await mail.list({ accountId: account.id, role: 'inbox' })
    const older = await mail.list({ accountId: account.id, role: 'inbox', before: first.items.at(-1)!.date })
    expect(older.items.map((e) => e.subject)).toEqual(['Uralt'])
    expect((await mail.list({ accountId: account.id, role: 'inbox', before: older.items[0].date })).more).toBe(false)
  })

  it('connects again by itself when the connection drops', async () => {
    const account = await addAccount()
    for (const c of imap.connections) c.socket?.destroy()
    await vi.waitFor(() => expect(mail.accounts()[0].status.state).toBe('offline'), { timeout: 5000 })
    await vi.waitFor(() => expect(mail.accounts()[0].status.state).toBe('online'), { timeout: 10_000 })
    imap.appendMessage('INBOX', [], new Date(), rawMail({ subject: 'Nach der Pause' }))
    await vi.waitFor(async () => expect((await mail.list({ accountId: account.id, role: 'inbox' })).items[0].subject).toBe('Nach der Pause'), { timeout: 5000 })
  })

  it('answers: the draft in Drafts while written, sent through SMTP in the conversation, the original answered — Gmail keeps Sent itself', async () => {
    const account = await addAccount()
    const { items } = await mail.list({ accountId: account.id, role: 'inbox' })
    const original = items.find((e) => e.subject === 'Re: Angebot')!
    const draft = await mail.compose({ reply: { id: original.id, kind: 'replyAll' } })
    expect(draft).toMatchObject({ subject: 'Re: Angebot', to: [{ name: 'Max Beispiel', address: 'max@example.com' }] })
    await mail.saveDraft({ id: draft.id, text: 'Passt, danke! Grüße', close: true })
    await vi.waitFor(() => expect(imap.getMailbox('[Gmail]/Drafts').messages).toHaveLength(1), { timeout: 5000 })
    expect(imap.getMailbox('[Gmail]/Drafts').messages[0].flags).toEqual(expect.arrayContaining(['\\Draft', '\\Seen']))

    const sentBefore = imap.getMailbox('[Gmail]/Sent Mail').messages.length
    await mail.send({ id: draft.id })
    await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 5000 })
    expect(received[0]).toMatchObject({ from: 'testuser@example.com', to: ['max@example.com'] })
    const got = await simpleParser(received[0].raw)
    expect(got.subject).toBe('Re: Angebot')
    expect(got.inReplyTo).toBe('<a2@example.com>')
    expect(got.references).toEqual(['<a1@example.com>', '<a2@example.com>'])
    expect(got.text).toContain('Passt, danke! Grüße')
    expect(got.text).toContain('> Hallo, wie geht es dir?')
    await vi.waitFor(() => expect(imap.getMailbox('INBOX').messages.find((m) => m.raw.includes('<a2@example.com>'))!.flags).toContain('\\Answered'), { timeout: 5000 })
    await vi.waitFor(() => expect(imap.getMailbox('[Gmail]/Drafts').messages).toHaveLength(0), { timeout: 5000 })
    expect(imap.getMailbox('[Gmail]/Sent Mail').messages).toHaveLength(sentBefore)
  })

  it('sends through a plain IMAP account (no UIDPLUS): umlauts, attachment, Bcc — the copy in Sent with the Bcc', async () => {
    const plain = hoodiecrow({
      secureConnection: true,
      plugins: ['ID', 'IDLE', 'SPECIAL-USE', 'ENABLE'],
      // (ASCII names: hoodiecrow doesn't decode IMAP's UTF-7 folder names — real servers and imapflow do.)
      storage: { INBOX: { messages: [] }, '': { separator: '/', folders: { Gesendet: { 'special-use': '\\Sent' }, Entwuerfe: { 'special-use': '\\Drafts' } } } }
    })
    await new Promise<void>((resolve) => plain.listen(0, resolve))
    try {
      const account = await mail.addAccount({ email: 'testuser@example.com', password: 'testpass', username: 'testuser', name: 'Test', ...servers(), imap: { host: 'localhost', port: plain.address().port, security: 'tls' } })
      await vi.waitFor(() => expect(mail.accounts()[0].status.syncedAt).toBeGreaterThan(0), { timeout: 10_000 })
      const draft = await mail.compose({ accountId: account.id })
      // In two pieces, as a phone sends a big one — cut in the middle of the ü.
      const bytes = Buffer.from('Zahlen für März')
      mail.attachPiece(draft.id, 'u1', 0, bytes.subarray(0, 9).toString('base64'))
      await mail.attach(draft.id, 'Übersicht.txt', 'text/plain', bytes.subarray(9).toString('base64'), 'u1')
      await mail.saveDraft({ id: draft.id, to: [{ name: 'Jörg Müller', address: 'joerg@example.org' }], bcc: [{ address: 'chef@example.org' }], subject: 'Grüße aus Köln', text: 'Hallo **Jörg**', close: true })
      await vi.waitFor(() => expect(plain.getMailbox('Entwuerfe').messages).toHaveLength(1), { timeout: 5000 })
      // Changed once more: the copy is replaced, found without UIDPLUS.
      await mail.saveDraft({ id: draft.id, text: 'Hallo **Jörg**, anbei die Zahlen.', close: true })
      await vi.waitFor(() => expect(plain.getMailbox('Entwuerfe').messages.map((m) => m.raw.includes('anbei'))).toEqual([true]), { timeout: 5000 })
      await mail.send({ id: draft.id })
      await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 5000 })
      expect(received[0].to).toEqual(['joerg@example.org', 'chef@example.org'])
      const got = await simpleParser(received[0].raw)
      expect(got.subject).toBe('Grüße aus Köln')
      expect(got.bcc).toBeUndefined()
      expect(got.html).toContain('Hallo <strong>Jörg</strong>, anbei die Zahlen.')
      expect(got.attachments.map((a) => [a.filename, a.content.toString()])).toEqual([['Übersicht.txt', 'Zahlen für März']])
      await vi.waitFor(() => expect(plain.getMailbox('Gesendet').messages).toHaveLength(1), { timeout: 5000 })
      const copy = plain.getMailbox('Gesendet').messages[0]
      expect(copy.flags).toContain('\\Seen')
      const kept = await simpleParser(Buffer.from(copy.raw))
      expect(kept.bcc && !Array.isArray(kept.bcc) && kept.bcc.value[0].address).toBe('chef@example.org')
      expect(kept.messageId).toBe(got.messageId)
      await vi.waitFor(() => expect(plain.getMailbox('Entwuerfe').messages).toHaveLength(0), { timeout: 5000 })
    } finally {
      await mail.dispose()
      await new Promise<void>((resolve) => plain.close(resolve))
    }
  })

  it('a new mailbox with nothing but the inbox: Drafts, Sent and Trash are made when they are needed', async () => {
    const bare = hoodiecrow({ secureConnection: true, plugins: ['IDLE', 'UIDPLUS'], storage: { INBOX: { messages: [{ raw: 'From: a@example.org\r\nSubject: Weg damit\r\n\r\nx' }] }, '': { separator: '/' } } })
    await new Promise<void>((resolve) => bare.listen(0, resolve))
    try {
      const account = await mail.addAccount({ email: 'testuser@example.com', password: 'testpass', username: 'testuser', ...servers(), imap: { host: 'localhost', port: bare.address().port, security: 'tls' } })
      await vi.waitFor(() => expect(mail.accounts()[0].status.syncedAt).toBeGreaterThan(0), { timeout: 10_000 })
      const draft = await mail.compose({ accountId: account.id })
      await mail.saveDraft({ id: draft.id, to: [{ address: 'joerg@example.org' }], subject: 'Hallo', text: 'x', close: true })
      await vi.waitFor(() => expect(bare.getMailbox('Drafts').messages).toHaveLength(1), { timeout: 5000 })
      await mail.send({ id: draft.id })
      await vi.waitFor(() => expect(bare.getMailbox('Sent').messages).toHaveLength(1), { timeout: 5000 })
      const [item] = (await mail.list({ accountId: account.id })).items
      mail.move([item.id], 'trash')
      await vi.waitFor(() => expect(bare.getMailbox('Trash').messages).toHaveLength(1), { timeout: 5000 })
      await vi.waitFor(() => expect(mail.folders(account.id).map((f) => f.role)).toEqual(['inbox', 'drafts', 'sent', 'trash']), { timeout: 5000 })
    } finally {
      await mail.dispose()
      await new Promise<void>((resolve) => bare.close(resolve))
    }
  })

  it('never sends a mail twice: the connection broke after the server had it — said so, and left to the user', async () => {
    const account = await addAccount()
    const draft = await mail.compose({ accountId: account.id })
    cut = true
    await mail.send({ id: draft.id, to: [{ address: 'lena@example.org' }], subject: 'Einmal', text: 'Nur einmal.' })
    await vi.waitFor(() => expect(mail.outbox()).toEqual([expect.objectContaining({ state: 'failed', error: 'mail-unknown' })]), { timeout: 5000 })
    cut = false
    await mail.syncNow()
    await new Promise((r) => setTimeout(r, 300))
    expect(received).toHaveLength(1)
  })

  it('a server that refuses one of several recipients: sent to the others, and said who did not get it', async () => {
    const transport = createImapTransport({ tls: { ca: cert } })
    const to = { host: 'localhost', port: (smtp.server.address() as { port: number }).port, security: 'tls' as const }
    const login = { username: 'testuser', password: 'testpass' }
    expect(await transport.send(to, login, { from: 'test@example.com', to: ['lena@example.org', 'weg@example.org'] }, Buffer.from('Subject: x\r\n\r\nx'))).toEqual(['weg@example.org'])
    expect(received.map((r) => r.to)).toEqual([['lena@example.org']])
    await expect(transport.send(to, login, { from: 'test@example.com', to: ['weg@example.org'] }, Buffer.from('x'))).rejects.toMatchObject({ responseCode: 550 })
  })

  it('refuses a wrong password at once, with the reason', async () => {
    await expect(mail.addAccount({ email: 'other@example.com', password: 'falsch', username: 'other', ...servers() })).rejects.toMatchObject({ code: 'mail-auth' })
    expect(mail.accounts()).toEqual([])
  })
}, 60_000)
