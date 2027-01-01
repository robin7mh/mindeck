import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { simpleParser, type ParsedMail } from 'mailparser'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MailOutgoing } from '@shared/types/mail'
import type { StoredAccount } from '@shared/mail/accounts'
import type { AccountSync } from '@shared/mail/AccountSync'
import { mailError } from '@shared/mail/errors'
import { mailId, parseMailId } from '@shared/mail/ids'
import { parseMessage } from '../../../../electron/main/services/mail/parse'
import type { SmtpEnvelope } from '@shared/mail/types'
import { SENT_LATER_MS, MAX_ATTACHMENTS, MailWriter, UNDO_MS, UPLOAD_GONE_MS, UPLOAD_MS, type WriterDeps } from '@shared/mail/writer'
import { rawMail } from './fixtures'
import { diskFiles } from '../../../../electron/main/services/mail/files'
import { buildMime } from '../../../../electron/main/services/mail/build'
import { detectMimeType } from 'nodemailer/lib/mime-funcs'
import { randomUUID } from 'node:crypto'

const account = (extra: Partial<StoredAccount> = {}): StoredAccount => ({
  id: 'a1',
  name: 'Max Beispiel',
  email: 'max@example.com',
  username: 'max@example.com',
  imap: { host: 'imap.example.com', port: 993, security: 'tls' },
  smtp: { host: 'smtp.example.com', port: 465, security: 'tls' },
  added: 0,
  ...extra
})

const lena = 'Lena Berger <lena@example.org>'

/** A sync as the writer sees it: roles, online, append (a UID each) and expunge — recorded. */
function fakeSync() {
  let uid = 0
  const sync = {
    online: true,
    gmail: false,
    roles: { drafts: 'Drafts', sent: 'Sent' } as Record<string, string | undefined>,
    appended: [] as { path: string; raw: Buffer; flags: string[]; messageId?: string; uid?: number }[],
    expunged: [] as { path: string; uidValidity: string; uids: number[] }[],
    /** The server gives no UID back. */
    noUid: false,
    role(r: string) {
      return sync.roles[r]
    },
    place: vi.fn(async (r: string): Promise<string> => {
      const path = sync.roles[r]
      if (!path) throw new Error('NO [CANNOT]')
      return path
    }),
    append: vi.fn(async (path: string, raw: Buffer, flags: string[], messageId?: string) => {
      const placed = sync.noUid ? undefined : ++uid
      sync.appended.push({ path, raw, flags, messageId, uid: placed })
      return { uidValidity: '7', uid: placed }
    }),
    expunge: vi.fn((path: string, uidValidity: string, uids: number[]) => void sync.expunged.push({ path, uidValidity, uids }))
  }
  return sync
}

describe('MailWriter', () => {
  let dir: string
  let accounts: StoredAccount[]
  let sync: ReturnType<typeof fakeSync>
  let originals: Map<string, string>
  let clock: number
  let password: string | undefined
  let sent: { envelope: SmtpEnvelope; raw: Buffer }[]
  let send: ReturnType<typeof vi.fn>
  let published: MailOutgoing[]
  let mark: ReturnType<typeof vi.fn<(id: string, flag: string) => void>>
  let writers: MailWriter[]

  const deps = (): WriterDeps => ({
    platform: { files: diskFiles(dir), uuid: randomUUID, parse: parseMessage, build: buildMime, typeOf: detectMimeType },
    account: (id) => accounts.find((a) => a.id === id),
    accounts: () => accounts,
    credentials: async (id) => (password === undefined ? undefined : { username: accounts.find((a) => a.id === id)!.username, password }),
    sync: (id) => {
      if (!accounts.some((a) => a.id === id)) throw mailError('mail-unknown-account', 'gone')
      return sync as unknown as AccountSync
    },
    original: async (id) => {
      const raw = originals.get(id)
      if (!raw) throw mailError('mail-gone', 'gone')
      return { ref: parseMailId(id)!, parsed: await parseMessage(Buffer.from(raw)) }
    },
    mark,
    seen: () => [{ address: 'shop@example.net', name: 'Shop', date: 1 }],
    transport: { connect: vi.fn(), verifySmtp: vi.fn(), send: send as unknown as WriterDeps['transport']['send'] },
    publish: (o) => void published.push(o),
    locale: () => 'de',
    now: () => clock
  })

  const make = async (): Promise<MailWriter> => {
    const w = new MailWriter(deps())
    writers.push(w)
    await w.init()
    return w
  }

  /** A message on the server to answer: its mail id. */
  const original = (raw: string, uid = 1, path = 'INBOX'): string => {
    const id = mailId({ accountId: 'a1', path, uidValidity: '1', uid })
    originals.set(id, raw)
    return id
  }

  const parsed = (raw: Buffer): Promise<ParsedMail> => simpleParser(raw)
  const states = () => published.map((o) => o.state)
  const exists = (path: string) => stat(path).then(() => true, () => false)

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    dir = await mkdtemp(join(tmpdir(), 'mindeck-writer-'))
    accounts = [account()]
    sync = fakeSync()
    originals = new Map()
    clock = Date.UTC(2026, 11, 24, 9)
    password = 'pw'
    sent = []
    send = vi.fn(async (_server: unknown, _creds: unknown, envelope: SmtpEnvelope, raw: Buffer) => (sent.push({ envelope, raw }), []))
    published = []
    mark = vi.fn<(id: string, flag: string) => void>()
    writers = []
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(async () => {
    for (const w of writers) w.dispose()
    vi.useRealTimers()
    // What was still on its way to Drafts ends first, or it writes into the folder that goes.
    for (const w of writers) await Promise.all((w as unknown as { uploads: Map<string, Promise<void>> }).uploads.values())
    await chmod(join(dir, 'outbox.json'), 0o600).catch(() => {})
    await rm(dir, { recursive: true, force: true })
  })

  it('a new mail: from the account asked for, else the first; the signature below room to write; kept in a folder of its own', async () => {
    const w = await make()
    const plain = await w.compose({})
    expect(plain).toMatchObject({ accountId: 'a1', kind: 'new', to: [], cc: [], bcc: [], subject: '', text: '', attachments: [], saved: clock, onServer: false })
    expect(plain).not.toHaveProperty('references')
    expect((await stat(join(dir, 'drafts', plain.id))).mode & 0o777).toBe(0o700)
    accounts.push(account({ id: 'a2', email: 'max@example.net', signature: '  Max Beispiel\nBeispiel GmbH  ' }))
    expect((await w.compose({ accountId: 'a2' })).text).toBe('\n\n-- \nMax Beispiel\nBeispiel GmbH')
    await expect(w.compose({ accountId: 'x' })).rejects.toMatchObject({ code: 'mail-unknown-account' })
    accounts = []
    await expect(w.compose({})).rejects.toMatchObject({ code: 'mail-unknown-account' })
  })

  it('a reply: to the sender, "Re:", the quote, the thread; to all: the others in Cc — never oneself', async () => {
    accounts = [account({ signature: 'Max' })]
    const w = await make()
    const id = original(
      rawMail({
        from: lena,
        to: 'Max Beispiel <max@example.com>, anna@example.org',
        headers: { Cc: 'team@example.org, MAX@example.com' },
        subject: 'Entwurf',
        messageId: '<o@example.org>',
        references: ['<r@example.org>'],
        text: 'Wie findest du ihn?',
        html: '<p>Wie findest du <b>ihn</b>? <img src="https://example.org/t.png"></p>'
      })
    )
    const reply = await w.compose({ reply: { id, kind: 'reply' } })
    expect(reply).toMatchObject({ kind: 'reply', to: [{ name: 'Lena Berger', address: 'lena@example.org' }], cc: [], subject: 'Re: Entwurf', text: '\n\n-- \nMax', attachments: [] })
    expect(reply.quote?.header).toMatch(/^Am \d\d\.\d\d\.\d{4} um \d\d:\d\d schrieb Lena Berger <lena@example\.org>:$/)
    expect(reply.quote?.text).toBe('Wie findest du ihn?')
    const all = await w.compose({ reply: { id, kind: 'replyAll' } })
    expect(all.to).toEqual([{ name: 'Lena Berger', address: 'lena@example.org' }, { address: 'anna@example.org' }])
    expect(all.cc).toEqual([{ address: 'team@example.org' }])

    // Sent: In-Reply-To and References, the quote cited with the original's HTML (its image as it was); the original answered.
    await w.send({ id: reply.id, text: 'Gefällt mir!' })
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(() => expect(states()).toContain('sent'))
    const mail = await parsed(sent[0].raw)
    expect(mail.inReplyTo).toBe('<o@example.org>')
    expect(mail.references).toEqual(['<r@example.org>', '<o@example.org>'])
    expect(mail.text).toContain('Gefällt mir!\n\nAm ')
    expect(mail.text).toContain('> Wie findest du ihn?')
    expect(mail.html).toContain('<blockquote type="cite"')
    expect(mail.html).toContain('<img src="https://example.org/t.png" />')
    await vi.waitFor(() => expect(mark).toHaveBeenCalledWith(id, '\\Answered'))
  })

  it('a forward: "Fwd:", nobody yet, the header lines and the original’s attachments; sent, the original is marked forwarded', async () => {
    const w = await make()
    // Its inline image stays in the HTML, only the file goes along.
    const id = original(
      [
        'From: Lena Berger <lena@example.org>',
        'To: Test <testuser@example.com>',
        'Subject: Rechnung',
        'Date: Tue, 22 Dec 2026 10:00:00 +0000',
        'Message-ID: <f@example.org>',
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary="mix"',
        '',
        '--mix',
        'Content-Type: multipart/related; boundary="rel"',
        '',
        '--rel',
        'Content-Type: text/html; charset=utf-8',
        '',
        '<p>Logo <img src="cid:logo@x"></p>',
        '--rel',
        'Content-Type: image/png',
        'Content-ID: <logo@x>',
        'Content-Disposition: inline; filename="logo.png"',
        'Content-Transfer-Encoding: base64',
        '',
        'iVBORw0KGgo=',
        '--rel--',
        '--mix',
        'Content-Type: application/pdf; name="Rechnung.pdf"',
        'Content-Disposition: attachment; filename="Rechnung.pdf"',
        'Content-Transfer-Encoding: base64',
        '',
        'JVBERi0xLjQ=',
        '--mix--'
      ].join('\r\n')
    )
    const fwd = await w.compose({ reply: { id, kind: 'forward' } })
    expect(fwd).toMatchObject({ kind: 'forward', to: [], cc: [], subject: 'Fwd: Rechnung' })
    expect(fwd.quote?.header.split('\n')[0]).toBe('---------- Weitergeleitete Nachricht ----------')
    expect(fwd.attachments).toMatchObject([{ filename: 'Rechnung.pdf', contentType: 'application/pdf', size: 8 }])
    await w.send({ id: fwd.id, to: [{ address: 'buchhaltung@example.org' }] })
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(() => expect(states()).toContain('sent'))
    const mail = await parsed(sent[0].raw)
    expect(mail.inReplyTo).toBeUndefined()
    expect(mail.attachments.map((a) => [a.filename, a.content.toString()])).toEqual([['Rechnung.pdf', '%PDF-1.4']])
    await vi.waitFor(() => expect(mark).toHaveBeenCalledWith(id, '$Forwarded'))
    // An original that is gone: nothing to answer.
    await expect(w.compose({ reply: { id: mailId({ accountId: 'a1', path: 'INBOX', uidValidity: '1', uid: 99 }), kind: 'reply' } })).rejects.toMatchObject({ code: 'mail-gone' })
  })

  it('a message in Drafts: its own draft (by where its copy is, or by its Message-ID), else a new one made from it', async () => {
    const w = await make()
    const draft = await w.compose({})
    await w.saveDraft({ id: draft.id, subject: 'Mein Entwurf', close: true })
    await vi.waitFor(() => expect(sync.appended).toHaveLength(1))
    const copy = sync.appended[0]
    expect(copy).toMatchObject({ path: 'Drafts', flags: ['\\Draft', '\\Seen'], messageId: `<draft.${clock}.${draft.id}@mindeck.invalid>` })
    // By the copy's place …
    const there = original(copy.raw.toString(), copy.uid, 'Drafts').replace(/.*/, (s) => s)
    const byPlace = mailId({ accountId: 'a1', path: 'Drafts', uidValidity: '7', uid: copy.uid! })
    originals.set(byPlace, copy.raw.toString())
    expect((await w.compose({ draft: byPlace })).id).toBe(draft.id)
    // … or by its Message-ID (the folder started over: another UID).
    expect(there).toBeTruthy()
    expect((await w.compose({ draft: original(copy.raw.toString(), 50, 'Drafts') })).id).toBe(draft.id)

    // Without a Message-ID: by where it is only (a new one here).
    const bare = original(rawMail({ subject: 'Ohne Kennung' }).replace(/^Message-ID:.*\r\n/m, ''), 9, 'Drafts')
    expect((await w.compose({ draft: bare })).subject).toBe('Ohne Kennung')
    // Written elsewhere: a new draft from it, its attachments along; it stands in for that copy.
    const foreign = original(
      rawMail({ from: 'max@example.com', to: lena, subject: 'Von unterwegs', text: 'Angefangen am Handy', inReplyTo: '<p@example.org>', references: ['<p@example.org>'], attachment: { filename: 'a.txt', contentType: 'text/plain', content: 'A' } }),
      3,
      'Drafts'
    )
    const goOn = await w.compose({ draft: foreign })
    expect(goOn).toMatchObject({ kind: 'new', to: [{ name: 'Lena Berger', address: 'lena@example.org' }], subject: 'Von unterwegs', text: 'Angefangen am Handy', onServer: true })
    expect(goOn.attachments.map((a) => a.filename)).toEqual(['a.txt'])
    expect((await w.compose({ draft: foreign })).id).toBe(goOn.id)
    await w.saveDraft({ id: goOn.id, text: 'Fertig geschrieben', close: true })
    await vi.waitFor(() => expect(sync.expunged).toContainEqual({ path: 'Drafts', uidValidity: '1', uids: [3] }))
    const continued = await parsed(sync.appended.at(-1)!.raw)
    expect(continued.inReplyTo).toBe('<p@example.org>')
    expect(continued.attachments.map((a) => a.filename)).toEqual(['a.txt'])
  })

  it('saving: only what is given changes; nothing given: the draft as it is; the quote out, attachments kept by id, another account', async () => {
    accounts.push(account({ id: 'a2', email: 'max@example.net' }))
    const w = await make()
    const id = original(rawMail({ from: lena, subject: 'Frage' }))
    const draft = await w.compose({ reply: { id, kind: 'reply' } })
    const a = await w.attach(draft.id, 'a.txt', 'text/plain', Buffer.from('A').toString('base64'))
    const b = await w.attach(draft.id, 'b.txt', undefined, Buffer.from('B').toString('base64'))
    expect(b.contentType).toBe('text/plain')
    clock += 1000
    expect(await w.saveDraft({ id: draft.id })).toMatchObject({ subject: 'Re: Frage', attachments: [a, b] })
    const saved = await w.saveDraft({ id: draft.id, cc: [{ address: 'cc@example.org' }], bcc: [{ address: 'bcc@example.org' }], quote: null, attachments: [b.id] })
    expect(saved).toMatchObject({ subject: 'Re: Frage', cc: [{ address: 'cc@example.org' }], bcc: [{ address: 'bcc@example.org' }], attachments: [b], saved: clock, onServer: false })
    expect(saved.quote).toBeUndefined()
    expect(await readdir(join(dir, 'drafts', draft.id, 'files'))).toEqual([b.id])

    // To the other account: the copy in the first one's Drafts goes.
    await vi.advanceTimersByTimeAsync(UPLOAD_MS)
    await vi.waitFor(() => expect(sync.appended).toHaveLength(1))
    expect(await w.saveDraft({ id: draft.id, accountId: 'a2' })).toMatchObject({ accountId: 'a2' })
    expect(sync.expunged).toEqual([{ path: 'Drafts', uidValidity: '7', uids: [1] }])
    expect(await w.saveDraft({ id: draft.id, accountId: 'a2', subject: 'x' })).toMatchObject({ accountId: 'a2', subject: 'x' })
    await expect(w.saveDraft({ id: draft.id, accountId: 'nope' })).rejects.toMatchObject({ code: 'mail-unknown-account' })
    await expect(w.saveDraft({ id: 'nope', text: 'x' })).rejects.toMatchObject({ code: 'mail-draft-gone' })
  })

  it('closed unchanged, a draft is not kept; changed, it goes to Drafts at once', async () => {
    const w = await make()
    const untouched = await w.compose({})
    await w.saveDraft({ id: untouched.id, close: true })
    expect(await exists(join(dir, 'drafts', untouched.id))).toBe(false)
    const written = await w.compose({})
    await w.saveDraft({ id: written.id, text: 'Hallo' })
    expect(sync.append).not.toHaveBeenCalled()
    expect((await w.saveDraft({ id: written.id, close: true })).text).toBe('Hallo')
    await vi.waitFor(() => expect(sync.append).toHaveBeenCalledTimes(1))
    // Closed once more, unchanged and on the server: nothing goes again.
    await w.saveDraft({ id: written.id, close: true })
    await vi.advanceTimersByTimeAsync(UPLOAD_MS)
    expect(sync.append).toHaveBeenCalledTimes(1)
  })

  it('the Drafts folder: a moment after the last change, replacing the copy before; offline or without the folder once the account is back', async () => {
    const w = await make()
    const draft = await w.compose({})
    await w.saveDraft({ id: draft.id, text: 'eins' })
    await vi.advanceTimersByTimeAsync(UPLOAD_MS - 1)
    await w.saveDraft({ id: draft.id, text: 'zwei' })
    await vi.advanceTimersByTimeAsync(UPLOAD_MS - 1)
    expect(sync.append).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await vi.waitFor(() => expect(sync.appended).toHaveLength(1))
    expect((await parsed(sync.appended[0].raw)).text).toBe('zwei\n')
    await vi.waitFor(async () => expect((await w.saveDraft({ id: draft.id })).onServer).toBe(true))
    await w.saveDraft({ id: draft.id, text: 'drei', close: true })
    await vi.waitFor(() => expect(sync.expunged).toEqual([{ path: 'Drafts', uidValidity: '7', uids: [1] }]))

    // Offline: it waits for the account.
    sync.online = false
    await w.saveDraft({ id: draft.id, text: 'vier', close: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(sync.appended).toHaveLength(2)
    sync.online = true
    w.online('other')
    await vi.advanceTimersByTimeAsync(0)
    expect(sync.appended).toHaveLength(2)
    w.online('a1')
    await vi.waitFor(() => expect(sync.appended).toHaveLength(3))
    // No Drafts folder, and the server won't have one: only here.
    sync.roles.drafts = undefined
    await w.saveDraft({ id: draft.id, text: 'fünf', close: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(sync.appended).toHaveLength(3)
    sync.roles.drafts = 'Drafts'

    // The server refuses: kept here, tried again with the next change.
    sync.append.mockRejectedValueOnce(Object.assign(new Error('NO [OVERQUOTA]'), { responseText: 'Quota exceeded' }))
    await w.saveDraft({ id: draft.id, text: 'sechs', close: true })
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalledWith('[mail] a draft could not be saved in Drafts:', 'Quota exceeded'))
    expect((await w.saveDraft({ id: draft.id })).onServer).toBe(false)
    // No UID from the server: the copy isn't tracked (nothing to replace next time).
    sync.noUid = true
    await w.saveDraft({ id: draft.id, text: 'sieben', close: true })
    await vi.waitFor(() => expect(sync.appended.at(-1)?.uid).toBeUndefined())
    const expunged = sync.expunged.length
    sync.noUid = false
    await w.saveDraft({ id: draft.id, text: 'acht', close: true })
    await vi.waitFor(() => expect(sync.appended.at(-1)?.uid).toBeDefined())
    expect(sync.expunged).toHaveLength(expunged)
  })

  it('a draft changed or thrown away while its copy goes up: not marked on the server; thrown away, the copy goes too', async () => {
    const w = await make()
    const draft = await w.compose({})
    let release!: () => void
    sync.append.mockImplementationOnce(async (path: string, raw: Buffer, flags: string[]) => {
      await new Promise<void>((r) => (release = r))
      sync.appended.push({ path, raw, flags, uid: 40 })
      return { uidValidity: '7', uid: 40 }
    })
    await w.saveDraft({ id: draft.id, text: 'eins', close: true })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    clock += 1
    await w.saveDraft({ id: draft.id, text: 'zwei' })
    release()
    await vi.waitFor(() => expect(sync.appended).toHaveLength(1))
    await vi.waitFor(async () => expect((await readFile(join(dir, 'drafts', draft.id, 'draft.json'), 'utf8')).includes('"uid":40')).toBe(true))
    expect((await w.saveDraft({ id: draft.id })).onServer).toBe(false)

    // Thrown away while its folder is being made: nothing goes up.
    const early = await w.compose({})
    sync.place.mockImplementationOnce(async () => {
      await new Promise<void>((r) => (release = r))
      return 'Drafts'
    })
    const places = sync.place.mock.calls.length
    await w.saveDraft({ id: early.id, text: 'doch nicht', close: true })
    await vi.waitFor(() => expect(sync.place).toHaveBeenCalledTimes(places + 1))
    await w.discardDraft(early.id)
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(sync.append).toHaveBeenCalledTimes(1)

    const gone = await w.compose({})
    sync.append.mockImplementationOnce(async () => {
      await new Promise<void>((r) => (release = r))
      return { uidValidity: '7', uid: 41 }
    })
    await w.saveDraft({ id: gone.id, text: 'weg damit', close: true })
    await vi.waitFor(() => expect(sync.append).toHaveBeenCalledTimes(2))
    await w.discardDraft(gone.id)
    release()
    await vi.waitFor(() => expect(sync.expunged).toContainEqual({ path: 'Drafts', uidValidity: '7', uids: [41] }))
    // Sent meanwhile — no UID back: nothing to take away.
    const quick = await w.compose({})
    sync.append.mockImplementationOnce(async () => {
      await new Promise<void>((r) => (release = r))
      return { uidValidity: '7', uid: undefined }
    })
    await w.saveDraft({ id: quick.id, to: [{ address: 'a@example.org' }], close: true })
    await vi.waitFor(() => expect(sync.append).toHaveBeenCalledTimes(3))
    await w.send({ id: quick.id })
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(sync.expunged).toHaveLength(1)
  })

  it('attachments: 25 MB together at most', async () => {
    const w = await make()
    const draft = await w.compose({})
    expect(await w.attachBytes(draft.id, 'Angebot März.pdf', Buffer.from('%PDF'))).toMatchObject({ filename: 'Angebot März.pdf', contentType: 'application/pdf', size: 4 })
    expect(await w.attach(draft.id, '../x/evil.sh', undefined, Buffer.from('#!').toString('base64'))).toMatchObject({ filename: '_x_evil.sh' })
    await expect(w.attach(draft.id, 'b.bin', undefined, Buffer.alloc(MAX_ATTACHMENTS - 5).toString('base64'))).rejects.toMatchObject({ code: 'mail-too-large' })
    await expect(w.attach('nope', 'a', undefined, '')).rejects.toMatchObject({ code: 'mail-draft-gone' })
    expect(() => w.open('nope')).toThrow(expect.objectContaining({ code: 'mail-draft-gone' }))
    expect((await w.saveDraft({ id: draft.id })).attachments).toHaveLength(2)
  })

  it('takes a big file in pieces, in order, for its own draft only — and forgets one nobody finishes', async () => {
    const w = await make()
    const draft = await w.compose({})
    const other = await w.compose({})
    const b64 = (s: string) => Buffer.from(s).toString('base64')
    w.attachPiece(draft.id, 'u1', 0, b64('left over'))
    // From the start again: what came before is gone.
    w.attachPiece(draft.id, 'u1', 0, b64('eins '))
    w.attachPiece(draft.id, 'u1', 5, b64('zwei '))
    const file = await w.attach(draft.id, 'a.txt', undefined, b64('drei'), 'u1')
    expect(file).toMatchObject({ filename: 'a.txt', size: 14 })
    expect(await readFile(join(dir, 'drafts', draft.id, 'files', file.id), 'utf8')).toBe('eins zwei drei')
    // Used up; a gap; another draft's; too much; one that broke off.
    await expect(w.attach(draft.id, 'a.txt', undefined, '', 'u1')).rejects.toMatchObject({ code: 'mail-file' })
    w.attachPiece(draft.id, 'u2', 0, b64('eins'))
    expect(() => w.attachPiece(draft.id, 'u2', 9, b64('x'))).toThrow('do not fit')
    w.attachPiece(draft.id, 'u3', 0, b64('eins'))
    await expect(w.attach(other.id, 'a.txt', undefined, '', 'u3')).rejects.toMatchObject({ code: 'mail-file' })
    expect(() => w.attachPiece(draft.id, 'u4', 0, Buffer.alloc(MAX_ATTACHMENTS + 1).toString('base64'))).toThrow('25 MB')
    await vi.advanceTimersByTimeAsync(UPLOAD_GONE_MS)
    await expect(w.attach(draft.id, 'a.txt', undefined, '', 'u3')).rejects.toMatchObject({ code: 'mail-file' })
    expect(() => w.attachPiece('nope', 'u5', 0, '')).toThrow()
    w.attachPiece(draft.id, 'u6', 0, b64('x'))
    w.dispose()
  })

  it('sending is held back by a timer for Undo — a clock that jumps changes nothing; then SMTP, the copy in Sent with Bcc, the draft gone', async () => {
    const w = await make()
    const draft = await w.compose({})
    await w.saveDraft({ id: draft.id, text: 'erst mal', close: true })
    await vi.waitFor(() => expect(sync.appended).toHaveLength(1))
    const out = await w.send({ id: draft.id, to: [{ name: 'Lena Berger', address: 'lena@example.org' }], cc: [{ address: 'LENA@example.org' }], bcc: [{ address: 'bcc@example.org' }], subject: 'Grüße', text: 'Hallo **Lena**' })
    expect(out).toMatchObject({ id: draft.id, accountId: 'a1', subject: 'Grüße', to: [{ name: 'Lena Berger', address: 'lena@example.org' }], state: 'waiting', undoMs: UNDO_MS })
    expect(published).toEqual([out])
    // Waiting: it can't change, nor be thrown away.
    await expect(w.saveDraft({ id: draft.id, text: 'x' })).rejects.toMatchObject({ code: 'mail-sent-already' })
    await expect(w.discardDraft(draft.id)).rejects.toMatchObject({ code: 'mail-sent-already' })
    await expect(w.attach(draft.id, 'a', undefined, '')).rejects.toMatchObject({ code: 'mail-sent-already' })
    expect(() => w.open(draft.id)).toThrow(expect.objectContaining({ code: 'mail-sent-already' }))
    // A day forward: still waiting, Undo still possible (the timer decides).
    clock += 86_400_000
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1)
    expect(send).not.toHaveBeenCalled()
    expect(w.outboxList()).toEqual([expect.objectContaining({ state: 'waiting', undoMs: 0 })])
    const back = await w.undoSend(draft.id)
    expect(back).toMatchObject({ id: draft.id, subject: 'Grüße' })
    expect(w.outboxList()).toEqual([])
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    expect(send).not.toHaveBeenCalled()

    // Again, a day back: it goes after Undo's time all the same.
    clock -= 2 * 86_400_000
    await w.send({ id: draft.id })
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(() => expect(states().slice(-2)).toEqual(['sending', 'sent']))
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0]).toEqual(accounts[0].smtp)
    expect(send.mock.calls[0][1]).toEqual({ username: 'max@example.com', password: 'pw' })
    expect(sent[0].envelope).toEqual({ from: 'max@example.com', to: ['lena@example.org', 'bcc@example.org'] })
    const mail = await parsed(sent[0].raw)
    expect(mail.subject).toBe('Grüße')
    expect(mail.bcc).toBeUndefined()
    expect(mail.from?.value).toEqual([{ name: 'Max Beispiel', address: 'max@example.com' }])
    expect(mail.html).toContain('Hallo <strong>Lena</strong>')
    const copy = sync.appended.at(-1)!
    expect(copy).toMatchObject({ path: 'Sent', flags: ['\\Seen'] })
    const kept = await parsed(copy.raw)
    expect(kept.bcc && !Array.isArray(kept.bcc) && kept.bcc.value).toEqual([{ name: '', address: 'bcc@example.org' }])
    expect(kept.messageId).toBe(mail.messageId)
    expect(mail.messageId).toMatch(/@example\.com>$/)
    // The draft is gone, here and in Drafts; the people written to are suggested first.
    await vi.waitFor(async () => expect(await exists(join(dir, 'drafts', draft.id))).toBe(false))
    expect(sync.expunged).toContainEqual({ path: 'Drafts', uidValidity: '7', uids: [1] })
    expect(w.suggest('')).toEqual([{ name: 'Lena Berger', address: 'lena@example.org' }, { address: 'bcc@example.org' }, { name: 'Shop', address: 'shop@example.net' }])
    expect(w.suggest('lena', 1)).toEqual([{ name: 'Lena Berger', address: 'lena@example.org' }])
    await expect(w.undoSend(draft.id)).rejects.toMatchObject({ code: 'mail-sent-already' })
    expect(w.outboxList()).toEqual([])
  })

  it('Microsoft may put it into Sent itself: our copy follows a minute later, only where none is there', async () => {
    accounts = [account({ provider: 'microsoft365' })]
    const w = await make()
    const d = await w.compose({})
    await w.send({ id: d.id, to: [{ address: 'lena@example.org' }] })
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(() => expect(states()).toContain('sent'))
    const copies = () => readdir(join(dir, 'copies'))
    const toSent = () => sync.append.mock.calls.filter(([path]) => path === 'Sent')
    clock += SENT_LATER_MS - 1
    w.online('a1')
    await vi.advanceTimersByTimeAsync(0)
    await new Promise((r) => setImmediate(r))
    expect(await copies()).toHaveLength(1)
    expect(toSent()).toEqual([])
    clock += 1
    w.online('a1')
    await vi.waitFor(async () => expect(await copies()).toEqual([]))
    expect(toSent()).toEqual([['Sent', expect.any(Buffer), ['\\Seen'], (await parsed(sent[0].raw)).messageId, true]])
  })

  it('a copy in Sent: none where the provider keeps one (Gmail); kept here while the server has no folder for it; an account without a name sends without one', async () => {
    const w = await make()
    const go = async () => {
      const d = await w.compose({})
      await w.send({ id: d.id, to: [{ address: 'a@example.org' }] })
      await vi.advanceTimersByTimeAsync(UNDO_MS)
      await vi.waitFor(() => expect(published.at(-1)?.state).toBe('sent'))
    }
    sync.gmail = true
    await go()
    accounts = [account({ provider: 'gmail', name: 'max@example.com' })]
    sync.gmail = false
    await go()
    accounts = [account({ name: 'max@example.com' })]
    sync.roles.sent = undefined
    await go()
    expect(sync.append).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalledWith('[mail] the copy for Sent could not be saved:', 'NO [CANNOT]'))
    const waiting = await readdir(join(dir, 'copies'))
    expect(waiting).toHaveLength(1)
    await rm(join(dir, 'copies', waiting[0]))
    expect((await parsed(sent.at(-1)!.raw)).from?.value).toEqual([{ name: '', address: 'max@example.com' }])
    // A Sent copy that fails, a mark that fails: the mail is sent all the same.
    sync.roles.sent = 'Sent'
    sync.append.mockRejectedValueOnce(new Error('offline'))
    const id = original(rawMail({ from: lena }))
    mark.mockImplementationOnce(() => {
      throw mailError('mail-not-found', 'The folder is not synced')
    })
    const reply = await w.compose({ reply: { id, kind: 'reply' } })
    await w.send({ id: reply.id })
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalledWith('[mail] the original could not be marked:', 'The folder is not synced'))
    expect(console.warn).toHaveBeenCalledWith('[mail] the copy for Sent could not be saved:', 'offline')
    expect(published.at(-1)?.state).toBe('sent')

    // The copy waits on this machine — also over a quit — and goes once the account is back.
    const copies = () => readdir(join(dir, 'copies'))
    expect(await copies()).toHaveLength(1)
    expect((await stat(join(dir, 'copies', (await copies())[0]))).mode & 0o777).toBe(0o600)
    w.dispose()
    const again = await make()
    sync.roles.sent = undefined
    again.online('a1')
    await vi.advanceTimersByTimeAsync(0)
    expect(await copies()).toHaveLength(1)
    sync.roles.sent = 'Sent'
    again.online('a1')
    await vi.waitFor(async () => expect(await copies()).toEqual([]))
    const messageId = (await parsed(sent.at(-1)!.raw)).messageId
    expect(sync.append).toHaveBeenLastCalledWith('Sent', expect.any(Buffer), ['\\Seen'], messageId, true)

    // The account removed: its copies go, too.
    sync.append.mockRejectedValueOnce(new Error('offline'))
    const last = await again.compose({})
    await again.send({ id: last.id, to: [{ address: 'a@example.org' }] })
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(async () => expect(await copies()).toHaveLength(1))
    expect(again.suggest('a@ex')).toContainEqual({ address: 'a@example.org' })
    accounts.push(account({ id: 'a2', email: 'zwei@example.com' }))
    await again.removeAccount('a1')
    expect(await copies()).toEqual([])
    expect(again.suggest('a@ex')).toContainEqual({ address: 'a@example.org' })
    // With the last one, whom it wrote to.
    accounts.shift()
    await again.removeAccount('a2')
    expect(again.suggest('')).toEqual([{ name: 'Shop', address: 'shop@example.net' }])
    expect(await exists(join(dir, 'contacts.json'))).toBe(false)
  })

  it('not sent: failed with the reason, kept (in Drafts too); a passing reason goes again once the account is back — with the same Message-ID', async () => {
    const w = await make()
    const draft = await w.compose({})
    send.mockRejectedValueOnce(Object.assign(new Error('535 5.7.8 Authentication failed'), { code: 'EAUTH', response: '535 5.7.8 Authentication failed' }))
    await w.send({ id: draft.id, to: [{ address: 'a@example.org' }], text: 'Hallo' })
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(() => expect(published.at(-1)).toMatchObject({ state: 'failed', error: 'mail-auth', message: '535 5.7.8 Authentication failed' }))
    expect(w.outboxList()).toEqual([expect.objectContaining({ id: draft.id, state: 'failed', error: 'mail-auth' })])
    await vi.waitFor(() => expect(sync.appended.map((a) => a.path)).toEqual(['Drafts']))
    // Failed: it can be changed, and Undo gives it back as it is.
    expect(await w.undoSend(draft.id)).toMatchObject({ id: draft.id })
    expect(w.outboxList()).toHaveLength(1)
    // The password typed in again: not by itself (the reason doesn't pass); sent by hand.
    w.online('a1')
    await vi.advanceTimersByTimeAsync(0)
    expect(send).toHaveBeenCalledTimes(1)

    send.mockRejectedValueOnce(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))
    await w.send({ id: draft.id })
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(() => expect(published.at(-1)).toMatchObject({ state: 'failed', error: 'mail-unreachable' }))
    // Back twice in a row: it goes once.
    w.online('a1')
    w.online('a1')
    await vi.waitFor(() => expect(published.at(-1)?.state).toBe('sent'))
    expect(send).toHaveBeenCalledTimes(3)
    const ids = await Promise.all(send.mock.calls.map(async (c) => (await parsed(c[3] as Buffer)).messageId))
    expect(new Set(ids).size).toBe(1)
  })

  it('a mail that wasn’t sent and is open again (or changed) waits for the user: never sent half-written once the account is back', async () => {
    const w = await make()
    const fail = async () => {
      const draft = await w.compose({})
      send.mockRejectedValueOnce(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))
      await w.send({ id: draft.id, to: [{ address: 'a@example.org' }], text: 'Hallo' })
      await vi.advanceTimersByTimeAsync(UNDO_MS)
      await vi.waitFor(() => expect(published.at(-1)).toMatchObject({ id: draft.id, state: 'failed' }))
      return draft.id
    }
    const opened = await fail()
    await w.undoSend(opened)
    const changed = await fail()
    await w.saveDraft({ id: changed, text: 'Hallo, ich schreibe noch' })
    w.online('a1')
    await vi.advanceTimersByTimeAsync(0)
    expect(send).toHaveBeenCalledTimes(2)
    // Also after a restart.
    w.dispose()
    const again = await make()
    again.online('a1')
    await vi.advanceTimersByTimeAsync(0)
    expect(send).toHaveBeenCalledTimes(2)
    // Sent by hand it goes, as the same mail.
    await again.send({ id: opened })
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(() => expect(published.at(-1)).toMatchObject({ id: opened, state: 'sent' }))
  })

  it('a mail handed over whose answer never came is "unknown": never sent again by itself', async () => {
    const w = await make()
    const draft = await w.compose({})
    send.mockRejectedValueOnce(mailError('mail-unknown', 'Timeout'))
    await w.send({ id: draft.id, to: [{ address: 'a@example.org' }] })
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(() => expect(published.at(-1)).toMatchObject({ state: 'failed', error: 'mail-unknown' }))
    w.online('a1')
    await vi.advanceTimersByTimeAsync(0)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('not sent either: no recipient (refused at once), no password (the keychain locked), the account gone', async () => {
    const w = await make()
    const draft = await w.compose({})
    await expect(w.send({ id: draft.id, subject: 'Ohne Empfänger' })).rejects.toMatchObject({ code: 'mail-no-recipient' })
    expect(published).toEqual([])
    password = undefined
    await w.send({ id: draft.id, bcc: [{ address: 'a@example.org' }] })
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(() => expect(published.at(-1)).toMatchObject({ state: 'failed', error: 'mail-auth' }))
    password = 'pw'
    await w.send({ id: draft.id })
    accounts = []
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(() => expect(published.at(-1)).toMatchObject({ state: 'failed', error: 'mail-unknown-account' }))
    // Thrown away after it failed: gone, outbox too.
    accounts = [account()]
    await w.discardDraft(draft.id)
    expect(w.outboxList()).toEqual([])
    await w.discardDraft(draft.id)
    await expect(w.undoSend(draft.id)).rejects.toMatchObject({ code: 'mail-sent-already' })
  })

  it('sent, but the server refused someone: said who; flush sends what waits for Undo at once', async () => {
    const w = await make()
    send.mockResolvedValueOnce(['weg@example.org'])
    const draft = await w.compose({})
    await w.send({ id: draft.id, to: [{ address: 'a@example.org' }, { address: 'weg@example.org' }] })
    await w.flush()
    expect(published.at(-1)).toMatchObject({ state: 'sent', refused: ['weg@example.org'] })
    await w.flush()
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('while it is going: no second delivery, no undo; a draft never sent comes back from Undo as it is', async () => {
    const w = await make()
    const draft = await w.compose({})
    expect(await w.undoSend(draft.id)).toMatchObject({ id: draft.id })
    let release!: () => void
    send.mockImplementationOnce(() => new Promise<string[]>((r) => (release = () => r([]))))
    await w.send({ id: draft.id, to: [{ address: 'a@example.org' }] })
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(() => expect(published.at(-1)?.state).toBe('sending'))
    await expect(w.undoSend(draft.id)).rejects.toMatchObject({ code: 'mail-sent-already' })
    await expect(w.send({ id: draft.id })).rejects.toMatchObject({ code: 'mail-sent-already' })
    w.online('a1')
    release()
    await vi.waitFor(() => expect(published.at(-1)?.state).toBe('sent'))
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('after a quit: waiting mail goes at once (no later than Undo, whatever the clock); mail that was going is "unknown"', async () => {
    const first = await make()
    const now = await first.compose({})
    const later = await first.compose({})
    const going = await first.compose({})
    for (const d of [now, later, going]) await first.saveDraft({ id: d.id, to: [{ address: 'a@example.org' }] })
    first.dispose()
    const entry = (id: string, state: string, sendAt: number) => ({ id, accountId: 'a1', state, sendAt, messageId: `<${id}@example.com>` })
    await writeFile(
      join(dir, 'outbox.json'),
      JSON.stringify({ entries: [entry(now.id, 'waiting', clock - 1000), entry(later.id, 'waiting', clock + 86_400_000), entry(going.id, 'sending', clock - 5000), entry('gone', 'waiting', clock)] })
    )
    const second = await make()
    expect(second.outboxList().map((o) => [o.id, o.state, o.error])).toEqual([
      [now.id, 'waiting', undefined],
      [later.id, 'waiting', undefined],
      [going.id, 'failed', 'mail-unknown']
    ])
    expect(JSON.parse(await readFile(join(dir, 'outbox.json'), 'utf8')).entries.map((e: { state: string }) => e.state)).toEqual(['waiting', 'waiting', 'failed'])
    await vi.advanceTimersByTimeAsync(0)
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect((await parsed(sent[0].raw)).messageId).toBe(`<${now.id}@example.com>`)
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(second.outboxList().map((o) => o.state)).toEqual(['failed'])
  })

  it('an outbox that can’t be read is never written over; a damaged one starts empty', async () => {
    await writeFile(join(dir, 'outbox.json'), '{"entries":"kaputt"}')
    const damaged = await make()
    expect(damaged.outboxList()).toEqual([])
    damaged.dispose()
    await writeFile(join(dir, 'outbox.json'), 'KEEP')
    await chmod(join(dir, 'outbox.json'), 0o000)
    const w = await make()
    expect(console.error).toHaveBeenCalledWith('[mail] the outbox could not be read:', expect.stringContaining('EACCES'))
    const draft = await w.compose({})
    await w.send({ id: draft.id, to: [{ address: 'a@example.org' }] })
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    await vi.waitFor(() => expect(published.at(-1)?.state).toBe('sent'))
    await chmod(join(dir, 'outbox.json'), 0o600)
    expect(await readFile(join(dir, 'outbox.json'), 'utf8')).toBe('KEEP')
  })

  it('an account removed: its drafts and its mail waiting go with it; others stay', async () => {
    accounts.push(account({ id: 'a2', email: 'max@example.net' }))
    const w = await make()
    const one = await w.compose({ accountId: 'a1' })
    const two = await w.compose({ accountId: 'a2' })
    await w.saveDraft({ id: two.id, text: 'bleibt' })
    await w.send({ id: one.id, to: [{ address: 'a@example.org' }] })
    await w.removeAccount('a1')
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    expect(send).not.toHaveBeenCalled()
    expect(w.outboxList()).toEqual([])
    expect(await exists(join(dir, 'drafts', one.id))).toBe(false)
    expect((await w.saveDraft({ id: two.id })).text).toBe('bleibt')
    // Its copy in Drafts can't go either (the account is gone): nothing breaks.
    accounts = accounts.filter((a) => a.id !== 'a2')
    await mkdir(join(dir, 'x'), { recursive: true })
    await expect(w.discardDraft(two.id)).resolves.toBeUndefined()
  })
})
