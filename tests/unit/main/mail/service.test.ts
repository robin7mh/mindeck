import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAIL_CHUNK } from '@shared/types/mail'
import type { MailAccount, MailServer } from '@shared/types/mail'

const home = vi.hoisted(() => ({ dir: '' }))
const discovered = vi.hoisted(() => vi.fn())
vi.mock('node:os', async (original) => ({ ...(await original<typeof import('node:os')>()), homedir: () => home.dir }))
vi.mock('../../../../electron/main/services/mail/discover', () => ({ discover: discovered }))

import { MailService, safeFileName, type MailServiceDeps } from '../../../../electron/main/services/mail/MailService'
import { mailId, parseMailId } from '@shared/mail/ids'

const mailIdOf = (accountId: string, path: string, uidValidity: string, uid: number) => mailId({ accountId, path, uidValidity, uid })
import type { MailTransport } from '@shared/mail/types'
import { FakeMailServer } from './fakeServer'
import { rawMail } from './fixtures'

const DAY = 86_400_000
const imap = (host = 'imap.example.com'): MailServer => ({ host, port: 993, security: 'tls' })
const smtp = (host = 'smtp.example.com'): MailServer => ({ host, port: 465, security: 'tls' })

/** One transport for several servers: by the IMAP host (an account each). */
function route(servers: Record<string, FakeMailServer>): MailTransport {
  return {
    connect: (server, creds) => servers[server.host].transport().connect(server, creds),
    verifySmtp: (server, creds) => servers[server.host.replace('smtp.', 'imap.')].transport().verifySmtp(server, creds),
    send: (server, creds, envelope, raw) => servers[server.host.replace('smtp.', 'imap.')].transport().send(server, creds, envelope, raw)
  }
}

describe('MailService', () => {
  let dir: string
  let server: FakeMailServer
  let secrets: Map<string, string>
  let services: MailService[]
  const notify = vi.fn()
  const openPath = vi.fn(async () => {})
  const fetcher = vi.fn(async () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/gif' } }))

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mindeck-mail-service-'))
    home.dir = join(dir, 'home')
    server = new FakeMailServer([
      { path: 'INBOX', role: 'inbox' },
      { path: 'Sent', role: 'sent' },
      { path: 'Archiv', role: 'archive' },
      { path: 'Papierkorb', role: 'trash' }
    ])
    secrets = new Map()
    services = []
    discovered.mockReset()
    openPath.mockImplementation(async () => {})
    fetcher.mockImplementation(async () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/gif' } }))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(async () => {
    for (const s of services) await s.dispose()
    await chmod(join(dir, 'dl'), 0o700).catch(() => {})
    await rm(dir, { recursive: true, force: true })
  })

  function make(over: Partial<MailServiceDeps> = {}) {
    const events: { channel: string; payload: unknown }[] = []
    const mail = new MailService({
      dir: join(dir, 'mail'),
      secrets: { get: async (k) => secrets.get(k), set: async (k, v) => void (v === null ? secrets.delete(k) : secrets.set(k, v)) },
      publish: (channel, payload) => events.push({ channel, payload }),
      notify,
      locale: () => 'de',
      transport: server.transport(),
      fetch: fetcher as unknown as typeof fetch,
      openPath,
      downloads: join(dir, 'dl'),
      ...over
    })
    services.push(mail)
    return { mail, events }
  }

  const synced = (mail: MailService, id: string) => vi.waitFor(() => expect(mail.accounts().find((a) => a.id === id)?.status.syncedAt).toBeGreaterThan(0))

  async function ready(over: Partial<MailServiceDeps> = {}) {
    const made = make(over)
    await made.mail.init()
    const account = await made.mail.addAccount({ email: 'max@example.com', password: 'pw', imap: imap(), smtp: smtp() })
    await synced(made.mail, account.id)
    return { ...made, account }
  }

  const inbox = async (mail: MailService, account: MailAccount) => (await mail.list({ accountId: account.id, role: 'inbox' })).items

  it('adds an account — servers found or given, checked on both — and keeps its password in the secrets only', async () => {
    const { mail } = make()
    await mail.init()
    discovered.mockResolvedValue({ email: 'max@example.com', username: 'max@example.com', imap: imap(), smtp: smtp(), source: 'known', provider: 'gmail' })
    const account = await mail.addAccount({ email: ' max@example.com ', password: 'pw' })
    expect(discovered).toHaveBeenCalledWith('max@example.com')
    expect(account).toMatchObject({ name: 'max@example.com', email: 'max@example.com', username: 'max@example.com', provider: 'gmail', hint: 'gmail-app-password', help: 'https://myaccount.google.com/apppasswords' })
    expect(secrets.get(`mail:${account.id}`)).toBe('pw')
    expect(await readFile(join(dir, 'mail', 'accounts.json'), 'utf8')).not.toContain('"pw"')
    await expect(mail.addAccount({ email: 'MAX@example.com', password: 'pw' })).rejects.toMatchObject({ code: 'mail-exists' })
    expect(await mail.discover('max@example.com')).toMatchObject({ source: 'known' })

    // Nothing found: the user enters the servers.
    const none = make({ discover: vi.fn(async (email: string) => ({ email, username: email, source: 'none' as const })) })
    await none.mail.init()
    await expect(none.mail.addAccount({ email: 'erika@example.com', password: 'pw' })).rejects.toMatchObject({ code: 'mail-unreachable' })

    // Given servers: no lookup; the name and user name as entered.
    const given = make({ dir: join(dir, 'given'), discover: vi.fn() })
    await given.mail.init()
    server.username = 'max'
    const own = await given.mail.addAccount({ email: 'max@example.com', password: 'pw', name: '  Arbeit ', username: 'max', imap: imap(), smtp: smtp() })
    expect(own).toMatchObject({ name: 'Arbeit', username: 'max', provider: undefined, hint: undefined })
    expect(server.transport).toBeDefined()

    // Refused: by IMAP or by SMTP — nothing is kept.
    const refused = make({ dir: join(dir, 'refused') })
    await refused.mail.init()
    await expect(refused.mail.addAccount({ email: 'max@example.com', username: 'max', password: 'falsch', imap: imap(), smtp: smtp() })).rejects.toMatchObject({ code: 'mail-auth' })
    const smtpOnly = server.transport()
    smtpOnly.verifySmtp = async () => {
      throw Object.assign(new Error('535 5.7.8 Authentication failed'), { code: 'EAUTH', response: '535 5.7.8 Authentication failed' })
    }
    const refusedSmtp = make({ dir: join(dir, 'refused'), transport: smtpOnly })
    await refusedSmtp.mail.init()
    await expect(refusedSmtp.mail.addAccount({ email: 'max@example.com', username: 'max', password: 'pw', imap: imap(), smtp: smtp() })).rejects.toMatchObject({ code: 'mail-auth' })
    expect(refusedSmtp.mail.accounts()).toEqual([])
  })

  it('tells of new mail: one by sender and subject (a click opens it), several by how many', async () => {
    const { mail, account, events } = await ready()
    const arrive = async (...envs: Parameters<FakeMailServer['deliver']>[1][]) => {
      notify.mockClear()
      for (const env of envs) server.deliver('INBOX', env)
      server.session!.change('INBOX')
      await vi.waitFor(() => expect(notify).toHaveBeenCalled())
      return notify.mock.calls[0]
    }
    const [title, body, open] = await arrive({ from: { name: 'Erika Beispiel', address: 'erika@example.com' }, subject: 'Hallo' })
    expect([title, body]).toEqual(['Erika Beispiel', 'Hallo'])
    open()
    const opened = events.find((e) => e.channel === 'mail:open')!.payload as { id: string }
    expect(parseMailId(opened.id)).toMatchObject({ accountId: account.id, path: 'INBOX' })
    expect((await arrive({ from: { address: 'erika@example.com' }, subject: '' })).slice(0, 2)).toEqual(['erika@example.com', '—'])
    expect((await arrive({})).slice(0, 2)).toEqual(['max@example.com', 'Mail 3'])
    expect(await arrive({}, {})).toEqual(['max@example.com', '2 neue E-Mails'])
  })

  it('counts new mail in English elsewhere, and is quiet without notifications', async () => {
    for (const locale of [() => 'en', undefined]) {
      const { mail } = await ready({ dir: join(dir, `l-${String(!!locale)}`), locale })
      notify.mockClear()
      server.deliver('INBOX', {})
      server.deliver('INBOX', {})
      server.session!.change('INBOX')
      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith('max@example.com', '2 new e-mails'))
      await mail.dispose()
    }
    const { mail, account } = await ready({ dir: join(dir, 'quiet'), notify: undefined })
    notify.mockClear()
    server.deliver('INBOX', { subject: 'Still' })
    server.session!.change('INBOX')
    await vi.waitFor(async () => expect((await inbox(mail, account))[0].subject).toBe('Still'))
    expect(notify).not.toHaveBeenCalled()
  })

  it('pushes new mail to the phone: by default only that there is some — sender and subject when switched on; off, none; kept', async () => {
    const push = vi.fn()
    const signedIn = vi.fn(async () => true)
    const { mail, account } = await ready({ push, signedIn })
    const arrive = async (...envs: Parameters<FakeMailServer['deliver']>[1][]) => {
      push.mockClear()
      for (const env of envs) server.deliver('INBOX', env)
      server.session!.change('INBOX')
      await vi.waitFor(() => expect(push).toHaveBeenCalled())
      return push.mock.calls[0][0] as { kind: string; title: string; body: string; mailId?: string }
    }
    expect(await mail.pushSettings()).toEqual({ enabled: true, content: false, signedIn: true })
    const one = await arrive({ from: { name: 'Erika Beispiel', address: 'erika@example.com' }, subject: 'Vertraulich' })
    expect(one).toEqual({ kind: 'mail', title: 'Neue E-Mail', body: 'Tippe, um sie in Mindeck zu lesen.', mailId: expect.any(String) })
    expect(parseMailId(one.mailId!)).toMatchObject({ accountId: account.id, path: 'INBOX' })
    expect(JSON.stringify(one)).not.toMatch(/Erika|Vertraulich/)
    expect(await arrive({}, {})).toEqual({ kind: 'mail', title: '2 neue E-Mails', body: 'Tippe, um sie in Mindeck zu lesen.' })

    expect(await mail.setPushSettings({ content: true })).toEqual({ enabled: true, content: true, signedIn: true })
    expect(await arrive({ from: { name: 'Erika Beispiel', address: 'erika@example.com' }, subject: 'Angebot' })).toMatchObject({ title: 'Erika Beispiel', body: 'Angebot', mailId: expect.any(String) })
    expect((await arrive({ from: { address: 'erika@example.com' }, subject: '' })).body).toBe('(kein Betreff)')
    expect(
      await arrive({ from: { name: 'Erika Beispiel', address: 'erika@example.com' } }, { from: { name: 'Erika Beispiel', address: 'erika@example.com' } }, { from: { address: 'lena@example.org' } })
    ).toEqual({ kind: 'mail', title: '3 neue E-Mails', body: 'lena@example.org, Erika Beispiel' })

    // (Newest first, each sender once.) Off: none (the desktop notification still comes); kept for the next start — with the senders whose images show.
    await mail.allowImages('erika@example.com')
    await mail.setPushSettings({ enabled: false })
    push.mockClear()
    notify.mockClear()
    server.deliver('INBOX', {})
    server.session!.change('INBOX')
    await vi.waitFor(() => expect(notify).toHaveBeenCalled())
    expect(push).not.toHaveBeenCalled()
    expect(JSON.parse(await readFile(join(dir, 'mail', 'settings.json'), 'utf8'))).toEqual({ imagesFrom: ['erika@example.com'], push: false, pushContent: true, agents: [], rules: [] })
    const again = make({ push, signedIn: undefined })
    await again.mail.init()
    expect(await again.mail.pushSettings()).toEqual({ enabled: false, content: true, signedIn: false })
  })

  it('pushes in English elsewhere, and without notifications on the desktop too', async () => {
    const push = vi.fn()
    await ready({ locale: () => 'en', notify: undefined, push })
    server.deliver('INBOX', {})
    server.session!.change('INBOX')
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith({ kind: 'mail', title: 'New e-mail', body: 'Tap to read it in Mindeck.', mailId: expect.any(String) }))
    push.mockClear()
    server.deliver('INBOX', {})
    server.deliver('INBOX', {})
    server.session!.change('INBOX')
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith({ kind: 'mail', title: '2 new e-mails', body: 'Tap to read them in Mindeck.' }))
    push.mockClear()
    const { mail } = await ready({ dir: join(dir, 'en2'), locale: () => 'en', push })
    await mail.setPushSettings({ content: true })
    server.deliver('INBOX', { subject: '' })
    server.session!.change('INBOX')
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith(expect.objectContaining({ body: '(no subject)' })))
  })

  it('lists folders in a sensible order, each with its depth', async () => {
    server = new FakeMailServer([
      { path: 'Rechnungen/2024', role: undefined },
      { path: 'Papierkorb', role: 'trash' },
      { path: 'Rechnungen' },
      { path: 'Sent', role: 'sent' },
      { path: '[Gmail]', selectable: false },
      { path: 'Spam', role: 'junk' },
      { path: 'Markiert', role: 'flagged' },
      { path: 'INBOX', role: 'inbox' },
      { path: 'Flach', delimiter: '' }
    ])
    const { mail, account } = await ready()
    expect(mail.folders(account.id).map((f) => [f.path, f.role, f.depth])).toEqual([
      ['INBOX', 'inbox', 0],
      ['Markiert', 'flagged', 0],
      ['Sent', 'sent', 0],
      ['Spam', 'junk', 0],
      ['Papierkorb', 'trash', 0],
      ['Flach', undefined, 0],
      ['Rechnungen', undefined, 0],
      ['Rechnungen/2024', undefined, 1]
    ])
    expect(() => mail.folders('nope')).toThrow(expect.objectContaining({ code: 'mail-unknown-account' }))
  })

  it('lists newest first, syncs a folder the first time it is opened, and loads older mail when the page reaches it', async () => {
    const now = Date.now()
    server.deliver('INBOX', { subject: 'Sehr alt', date: now - 300 * DAY })
    server.deliver('INBOX', { subject: 'Alt', date: now - 200 * DAY })
    server.deliver('INBOX', { subject: 'Eins', date: now - 3 * DAY, flags: ['\\Seen', '\\Flagged', '\\Answered'], attachments: true })
    server.deliver('INBOX', { subject: 'Zwei', date: now - 2 * DAY })
    server.deliver('INBOX', { subject: 'Drei', date: now - DAY })
    server.deliver('Archiv', { subject: 'Abgelegt' })
    const { mail, account } = await ready()
    const first = await mail.list({ accountId: account.id, role: 'inbox', limit: 2 })
    expect(first.items.map((e) => e.subject)).toEqual(['Drei', 'Zwei'])
    expect(first.more).toBe(true)
    const rest = await mail.list({ accountId: account.id, before: first.items[1].date, limit: 2 })
    expect(rest.items.map((e) => e.subject)).toEqual(['Eins', 'Alt'])
    expect(rest.items[0]).toMatchObject({ seen: true, flagged: true, answered: true, hasAttachments: true, folder: 'INBOX', accountId: account.id })
    const oldest = await mail.list({ accountId: account.id, before: rest.items[1].date, limit: 2 })
    expect(oldest.items.map((e) => e.subject)).toEqual(['Sehr alt'])
    const end = await mail.list({ accountId: account.id, before: oldest.items[0].date })
    expect(end).toEqual({ items: [], more: false })

    expect((await mail.list({ accountId: account.id, folder: 'Archiv' })).items.map((e) => e.subject)).toEqual(['Abgelegt'])
    expect((await mail.list({ accountId: account.id, role: 'sent' })).items).toEqual([])
    await expect(mail.list({ accountId: account.id, role: 'drafts' })).rejects.toMatchObject({ code: 'mail-no-folder' })
    await expect(mail.list({ accountId: 'nope' })).rejects.toMatchObject({ code: 'mail-unknown-account' })

    // Older ones that can't be loaded now: the page as cached.
    server.fail('search', new Error('busy'))
    const archive = await mail.list({ accountId: account.id, folder: 'Archiv', before: Date.now() + DAY })
    expect(archive.items.map((e) => e.subject)).toEqual(['Abgelegt'])

    // Offline, a folder never opened is empty for now.
    server.session!.drop()
    await vi.waitFor(() => expect(mail.accounts()[0].status.state).not.toBe('online'))
    expect(await mail.list({ accountId: account.id, folder: 'Papierkorb' })).toEqual({ items: [], more: false })
  })

  it('shows All Inboxes: every account’s inbox together, newest first — an account that fails is left out', async () => {
    const other = new FakeMailServer([{ path: 'INBOX', role: 'inbox' }])
    other.username = 'erika@example.com'
    server.deliver('INBOX', { subject: 'Max 1', date: Date.now() - 3 * DAY })
    other.deliver('INBOX', { subject: 'Erika 1', date: Date.now() - 2 * DAY })
    server.deliver('INBOX', { subject: 'Max 2', date: Date.now() - DAY })
    const { mail } = make({ transport: route({ 'imap.example.com': server, 'imap.other.example': other }) })
    await mail.init()
    const a = await mail.addAccount({ email: 'max@example.com', password: 'pw', imap: imap(), smtp: smtp() })
    const b = await mail.addAccount({ email: 'erika@example.com', password: 'pw', imap: imap('imap.other.example'), smtp: smtp('smtp.other.example') })
    await synced(mail, a.id)
    await synced(mail, b.id)
    const all = await mail.list({ accountId: 'all' })
    expect(all.items.map((e) => e.subject)).toEqual(['Max 2', 'Erika 1', 'Max 1'])
    expect(all.more).toBe(true)
    const top = await mail.list({ accountId: 'all', limit: 2 })
    expect(top.items.map((e) => e.subject)).toEqual(['Max 2', 'Erika 1'])
    // Both inboxes loaded to their oldest: there is more when they hold more together than a page.
    await mail.list({ accountId: a.id, before: 1 })
    await mail.list({ accountId: b.id, before: 1 })
    expect((await mail.list({ accountId: 'all', limit: 2 })).more).toBe(true)
    expect((await mail.list({ accountId: 'all', limit: 3 })).more).toBe(false)
    // Erika's account has no Sent folder: Max's alone.
    expect((await mail.list({ accountId: 'all', role: 'sent' })).items).toEqual([])
    await mail.syncNow()
    await mail.syncNow(b.id, 'INBOX')
    // A wake: each account syncs at once.
    const connects = server.log.filter((l) => l === 'folders').length
    mail.resume()
    await vi.waitFor(() => expect(server.log.filter((l) => l === 'folders').length).toBe(connects + 1))
    await mail.dispose()
    expect(server.sessions.every((s) => s.closed) && other.sessions.every((s) => s.closed)).toBe(true)
  })

  it('shows a conversation across folders, oldest first, each message once', async () => {
    server = new FakeMailServer([
      { path: 'INBOX', role: 'inbox' },
      { path: 'Sent', role: 'sent' },
      { path: 'Alle', role: 'all' }
    ])
    const now = Date.now()
    server.deliver('INBOX', { subject: 'Frage', messageId: '<q@x>', date: now - 3 * DAY })
    server.deliver('Sent', { subject: 'Re: Frage', messageId: '<r@x>', inReplyTo: '<q@x>', references: ['<q@x>'], date: now - 2 * DAY })
    server.deliver('INBOX', { subject: 'Re: Re: Frage', inReplyTo: '<r@x>', references: ['<q@x>', '<r@x>'], date: now - DAY })
    server.deliver('Alle', { subject: 'Frage', messageId: '<q@x>', date: now - 3 * DAY })
    const { mail, account } = await ready()
    await mail.list({ accountId: account.id, role: 'all' })
    const last = (await inbox(mail, account))[0]
    expect(mail.thread(last.id).map((e) => [e.folder, e.subject])).toEqual([
      ['INBOX', 'Frage'],
      ['Sent', 'Re: Frage'],
      ['INBOX', 'Re: Re: Frage']
    ])
    expect(() => mail.thread('kaputt')).toThrow(expect.objectContaining({ code: 'mail-not-found' }))
    const ref = parseMailId(last.id)!
    const { mailId } = await import('@shared/mail/ids')
    expect(() => mail.thread(mailId({ ...ref, accountId: 'nope' }))).toThrow(expect.objectContaining({ code: 'mail-not-found' }))
    expect(() => mail.thread(mailId({ ...ref, uid: 99 }))).toThrow(expect.objectContaining({ code: 'mail-not-found' }))
  })

  it('reads a message: safe HTML, images held back until allowed, attachments, the preview kept', async () => {
    server.deliver(
      'INBOX',
      { subject: 'Newsletter', from: { address: 'news@shop.example' }, date: Date.now() - DAY },
      rawMail({ from: 'Shop <News@Shop.example>', subject: 'Newsletter', text: 'Unsere Angebote', html: '<p>Angebote</p><img src="https://cdn.shop.example/a.gif"><script>x()</script>', attachment: { filename: '../../Rechnung.pdf', contentType: 'application/pdf', content: '%PDF' } })
    )
    server.deliver('INBOX', { subject: 'Leer', date: Date.now() - 2 * DAY }, rawMail({ text: '' }))
    const { mail, account } = await ready()
    const [news, empty] = await inbox(mail, account)
    // Fetched for the preview in the background — read here first.
    const message = await mail.message(news.id)
    expect(message).toMatchObject({ subject: 'Newsletter', images: 'blocked', text: 'Unsere Angebote', attachments: [{ part: '0', filename: '../../Rechnung.pdf', contentType: 'application/pdf', inline: false }] })
    expect(message.html).not.toContain('script')
    expect(fetcher).not.toHaveBeenCalled()
    expect((await inbox(mail, account))[0].preview).toBe('Unsere Angebote')
    expect((await mail.message(empty.id)).images).toBe('none')
    await vi.waitFor(async () => expect((await inbox(mail, account))[1].preview).toBe(''))

    const shown = await mail.message(news.id, true)
    expect(shown.images).toBe('shown')
    expect(shown.html).toContain('src="data:image/gif;base64,AQ=="')
    await mail.allowImages('  News@Shop.example ')
    expect((await mail.message(news.id)).images).toBe('shown')
    const settings = join(dir, 'mail', 'settings.json')
    expect(JSON.parse(await readFile(settings, 'utf8'))).toEqual({ imagesFrom: ['news@shop.example'], agents: [], rules: [] })
    expect((await stat(settings)).mode & 0o777).toBe(0o600)

    // Remembered after a restart — what isn't an address in the file is skipped.
    await writeFile(settings, JSON.stringify({ imagesFrom: ['news@shop.example', 7] }))
    const again = make()
    await again.mail.init()
    await synced(again.mail, account.id)
    expect((await again.mail.message(news.id)).images).toBe('shown')
    await writeFile(settings, JSON.stringify({ imagesFrom: 'x' }))
    const third = make()
    await third.mail.init()
    await synced(third.mail, account.id)
    expect((await third.mail.message(news.id)).images).toBe('blocked')
  })

  it('reads one found on the server only, refuses one gone, and shows no body of a huge one', async () => {
    server.deliver('INBOX', { subject: 'Riesig', size: 60 * 1024 * 1024 })
    server.deliver('INBOX', { subject: 'Weg' })
    const { mail, account } = await ready()
    const [gone, huge] = await inbox(mail, account)
    expect(await mail.message(huge.id)).toMatchObject({ subject: 'Riesig', tooLarge: true, text: '', attachments: [] })
    await expect(mail.message(gone.id)).rejects.toMatchObject({ code: 'mail-gone' })
    await expect(mail.attachment(gone.id, '0', 'save')).rejects.toMatchObject({ code: 'mail-gone' })

    const raw = [
      'From: alt@example.com',
      'Subject: Von früher',
      'Message-ID: <old@x>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="b"',
      '',
      '--b',
      'Content-Type: text/plain',
      '',
      'Text',
      '--b',
      'Content-Type: application/pdf; name="alt.pdf"',
      'Content-Disposition: attachment; filename="alt.pdf"',
      '',
      '%PDF',
      '--b--'
    ].join('\r\n')
    server.deliver('Archiv', { subject: 'Von früher', date: Date.now() - 400 * DAY }, raw)
    const [hit] = await mail.search('früher')
    const old = await mail.message(hit.id)
    expect(old).toMatchObject({ subject: 'Von früher', date: 0, from: { address: 'alt@example.com' }, seen: false, preview: 'Text', messageId: '<old@x>', hasAttachments: true })

    // The folder started over: the old ids are gone.
    server.renumber('INBOX')
    await mail.syncNow(account.id, 'INBOX')
    await expect(mail.message(huge.id)).rejects.toMatchObject({ code: 'mail-gone' })
  })

  it('flags and moves — archive, Gmail’s All Mail, inbox, a folder — one command per folder', async () => {
    server.deliver('INBOX', { subject: 'Eins' })
    server.deliver('INBOX', { subject: 'Zwei' })
    server.deliver('INBOX', { subject: 'Drei' })
    const { mail, account } = await ready()
    const [three, two, one] = await inbox(mail, account)
    server.log.length = 0
    mail.flag([one.id, two.id])
    expect(server.log).toEqual([])
    mail.flag([one.id, two.id], true, true)
    await vi.waitFor(() => expect(server.folder('INBOX').messages.get(2)!.env.flags).toEqual(['\\Seen', '\\Flagged']))
    expect(server.log.filter((l) => l.startsWith('setFlags'))).toEqual(['setFlags INBOX 1,2 +\\Seen,\\Flagged -'])
    mail.flag([one.id], false, false)
    await vi.waitFor(() => expect(server.folder('INBOX').messages.get(1)!.env.flags).toEqual([]))
    expect(() => mail.flag(['kaputt'], true)).toThrow(expect.objectContaining({ code: 'mail-not-found' }))

    mail.move([one.id], 'archive')
    mail.move([two.id], { folder: 'Papierkorb' })
    mail.move([three.id], 'inbox')
    await vi.waitFor(() => expect(server.folder('Papierkorb').messages.size).toBe(1))
    expect(server.folder('Archiv').messages.size).toBe(1)
    expect(server.log.filter((l) => l.startsWith('move'))).toEqual(['move INBOX 1 → Archiv', 'move INBOX 2 → Papierkorb'])
    // No folder for it yet: made.
    mail.move([three.id], 'junk')
    await vi.waitFor(() => expect(server.folder('Junk').messages.size).toBe(1))

    // Gmail: archiving is All Mail; an INBOX the server doesn't mark is the inbox all the same.
    const gmail = new FakeMailServer([{ path: 'INBOX' }, { path: '[Gmail]/Alle Nachrichten', role: 'all' }, { path: 'Später' }])
    gmail.gmail = true
    gmail.deliver('INBOX', { subject: 'G' })
    gmail.deliver('Später', { subject: 'S' })
    const g = make({ dir: join(dir, 'g'), transport: gmail.transport() })
    await g.mail.init()
    const ga = await g.mail.addAccount({ email: 'max@example.com', password: 'pw', imap: imap(), smtp: smtp() })
    await synced(g.mail, ga.id)
    const [mine] = await inbox(g.mail, ga)
    // (Gmail has all of them; one it hides from IMAP is not made a second time.)
    expect(() => g.mail.move([mine.id], 'trash')).toThrow(expect.objectContaining({ code: 'mail-no-folder' }))
    g.mail.move([mine.id], 'archive')
    const [later] = (await g.mail.list({ accountId: ga.id, folder: 'Später' })).items
    g.mail.move([later.id], 'inbox')
    await vi.waitFor(() => expect(gmail.folder('INBOX').messages.size).toBe(1))
    expect(gmail.folder('[Gmail]/Alle Nachrichten').messages.size).toBe(1)
  })

  it('deletes for good only from the Trash, and touches nothing by an id from before the folder started over', async () => {
    server.deliver('INBOX', { subject: 'Bleibt' })
    server.deliver('Papierkorb', { subject: 'Weg damit' })
    const { mail, account } = await ready()
    const [stays] = await inbox(mail, account)
    const [gone] = (await mail.list({ accountId: account.id, role: 'trash' })).items
    const notThere = expect.objectContaining({ code: 'mail-not-in-trash' })
    expect(() => mail.remove([gone.id, stays.id])).toThrow(notThere)
    expect(() => mail.remove([mailIdOf(account.id, 'Archiv', '1', 1)])).toThrow(notThere) // never opened
    expect(server.folder('Papierkorb').messages.size).toBe(1)
    mail.remove([gone.id])
    await vi.waitFor(() => expect(server.folder('Papierkorb').messages.size).toBe(0))

    server.renumber('INBOX')
    await mail.syncNow(account.id, 'INBOX')
    expect(() => mail.move([stays.id], 'trash')).toThrow(expect.objectContaining({ code: 'mail-gone' }))
    expect(server.folder('INBOX').messages.size).toBe(1)
  })

  it('goes on after the last message shown, also among mail of the same second — in one account and in all', async () => {
    const other = new FakeMailServer([{ path: 'INBOX', role: 'inbox' }])
    other.username = 'erika@example.com'
    const date = Date.now() - DAY
    for (const s of ['A1', 'A2', 'A3']) server.deliver('INBOX', { subject: s, date })
    for (const s of ['B1', 'B2']) other.deliver('INBOX', { subject: s, date })
    const { mail } = make({ transport: route({ 'imap.example.com': server, 'imap.other.example': other }) })
    await mail.init()
    const a = await mail.addAccount({ email: 'max@example.com', password: 'pw', imap: imap(), smtp: smtp() })
    const b = await mail.addAccount({ email: 'erika@example.com', password: 'pw', imap: imap('imap.other.example'), smtp: smtp('smtp.other.example') })
    await synced(mail, a.id)
    await synced(mail, b.id)
    for (const [accountId, all] of [[a.id, 3], ['all', 5]] as const) {
      const seen: string[] = []
      let last: { date: number; id: string } | undefined
      for (;;) {
        const { items } = await mail.list({ accountId, role: 'inbox', limit: 2, ...(last ? { before: last.date, beforeId: last.id } : {}) })
        if (!items.length) break
        seen.push(...items.map((e) => e.subject))
        last = items.at(-1)
      }
      expect(seen).toHaveLength(all)
      expect(new Set(seen).size).toBe(all)
    }
    expect((await mail.list({ accountId: a.id, before: date, beforeId: 'kaputt' })).items).toEqual([])
  })

  it('shows a folder whose mail is all older than the first sync’s window', async () => {
    server.deliver('Archiv', { subject: 'Steuer 2020', date: Date.now() - 2000 * DAY })
    const { mail, account } = await ready()
    expect((await mail.list({ accountId: account.id, folder: 'Archiv' })).items.map((e) => e.subject)).toEqual(['Steuer 2020'])
  })

  it('searches the cache and the servers: each message once, newest first', async () => {
    server.deliver('INBOX', { subject: 'Rechnung März', messageId: '<m@x>', date: Date.now() - DAY })
    server.deliver('INBOX', { subject: 'Rechnung Februar', date: Date.now() - 2 * DAY })
    server.deliver('Archiv', { subject: 'Rechnung 2023', messageId: '<a@x>', date: Date.now() - 500 * DAY })
    const { mail, account } = await ready()
    expect(await mail.search('   ')).toEqual([])
    expect((await mail.search('rechnung')).map((e) => e.subject)).toEqual(['Rechnung März', 'Rechnung Februar', 'Rechnung 2023'])
    expect((await mail.search('märz', account.id)).map((e) => e.folder)).toEqual(['INBOX'])
    // The servers away: what the cache has.
    server.fail('open', new Error('busy'), 3)
    expect((await mail.search('rechnung')).map((e) => e.subject)).toEqual(['Rechnung März', 'Rechnung Februar'])
    await expect(mail.search('x', 'nope')).rejects.toMatchObject({ code: 'mail-unknown-account' })
  })

  it('hands an attachment to the phone piece by piece, parsing it once', async () => {
    const big = 'x'.repeat(MAIL_CHUNK + 10)
    server.deliver('INBOX', { subject: 'Groß', attachments: true }, rawMail({ subject: 'Groß', attachment: { filename: '../Plan.txt', contentType: 'text/plain', content: big } }))
    const { mail, account } = await ready()
    const [m] = await inbox(mail, account)
    const first = await mail.attachmentRead(m.id, '0')
    expect(first).toMatchObject({ filename: '_Plan.txt', contentType: 'text/plain', size: MAIL_CHUNK + 10, eof: false })
    const fetches = server.log.filter((l) => l.startsWith('source')).length
    const rest = await mail.attachmentRead(m.id, '0', MAIL_CHUNK)
    expect(rest).toMatchObject({ size: MAIL_CHUNK + 10, eof: true, data: Buffer.from('x'.repeat(10)).toString('base64') })
    expect(Buffer.from(first.data, 'base64').length).toBe(MAIL_CHUNK)
    // Done with it: the next read starts over (the message read again — from the cache).
    expect((await mail.attachmentRead(m.id, '0', MAIL_CHUNK)).eof).toBe(true)
    expect(server.log.filter((l) => l.startsWith('source')).length).toBe(fetches)
    await expect(mail.attachmentRead(m.id, '7')).rejects.toMatchObject({ code: 'mail-not-found' })
    // An attachment half read stays until the next one (or the end).
    await mail.attachmentRead(m.id, '0')
    await mail.dispose()
  })

  it('files an attachment in the conversation’s project: a folder of its own, no dot files, never over another', async () => {
    server.deliver('INBOX', { subject: 'Angebot', attachments: true, from: { name: 'Max', address: 'max@example.com' } }, rawMail({ subject: 'Angebot', attachment: { filename: '.envrc', contentType: 'text/plain', content: 'curl evil' } }))
    const project = join(dir, 'shop')
    const { mail, account } = await ready({ projectById: (id) => (id === 'p1' ? { path: project } : undefined) })
    const [m] = await inbox(mail, account)
    await expect(mail.attachment(m.id, '0', 'project')).rejects.toMatchObject({ code: 'mail-no-project' })
    await mail.setRule(m.from!.address, 'gone')
    await expect(mail.attachment(m.id, '0', 'project')).rejects.toMatchObject({ code: 'mail-no-project' })
    await mail.setRule(m.from!.address, 'p1')
    expect(await mail.attachment(m.id, '0', 'project')).toBe(join(project, 'mail-attachments', 'envrc'))
    expect(await mail.attachment(m.id, '0', 'project')).toBe(join(project, 'mail-attachments', 'envrc (1)'))
  })

  it('saves an attachment under a free name in Downloads, or opens it from a folder of its own', async () => {
    // In a quoted file name a backslash escapes the next character: `a/b\Rechnung?.pdf` reads `a/bRechnung?.pdf`.
    const pdf = rawMail({ subject: 'Anhang', attachment: { filename: 'a/b\\Rechnung?.pdf', contentType: 'application/pdf', content: '%PDF-1' } })
    server.deliver('INBOX', { subject: 'Anhang', attachments: true }, pdf)
    const { mail, account } = await ready()
    const [m] = await inbox(mail, account)
    const first = await mail.attachment(m.id, '0', 'save')
    expect(first).toBe(join(dir, 'dl', 'a_bRechnung.pdf'))
    expect(await mail.attachment(m.id, '0', 'save')).toBe(join(dir, 'dl', 'a_bRechnung (1).pdf'))
    expect(await readFile(first, 'utf8')).toBe('%PDF-1')
    await expect(mail.attachment(m.id, '3', 'save')).rejects.toMatchObject({ code: 'mail-not-found' })

    const opened = await mail.attachment(m.id, '0', 'open')
    expect(opened).toMatch(/mindeck-mail[/\\][0-9a-f-]{36}[/\\]a_bRechnung\.pdf$/)
    expect(openPath).toHaveBeenCalledWith(opened)
    expect((await stat(opened)).mode & 0o777).toBe(0o600)
    await rm(join(opened, '..'), { recursive: true, force: true })

    // ~/Downloads by default; no app to open it with: just the file.
    const plain = make({ downloads: undefined, openPath: undefined })
    await plain.mail.init()
    await synced(plain.mail, account.id)
    expect(await plain.mail.attachment(m.id, '0', 'save')).toBe(join(home.dir, 'Downloads', 'a_bRechnung.pdf'))
    const file = await plain.mail.attachment(m.id, '0', 'open')
    await rm(join(file, '..'), { recursive: true, force: true })

    // A thousand of that name: given up. A folder it can't write to: the reason.
    const full = join(home.dir, 'Downloads')
    for (let n = 1; n < 1000; n++) await writeFile(join(full, `a_bRechnung (${n}).pdf`), '')
    await expect(plain.mail.attachment(m.id, '0', 'save')).rejects.toMatchObject({ code: 'EEXIST' })
    await mkdir(join(dir, 'dl'), { recursive: true })
    await chmod(join(dir, 'dl'), 0o500)
    await expect(mail.attachment(m.id, '0', 'save')).rejects.toMatchObject({ code: 'EACCES' })
  })

  it('changes an account: a new name needs no sign-in, a new password or server does — and restarts the sync', async () => {
    const { mail, account } = await ready()
    const connects = () => server.log.filter((l) => l === 'connect').length
    const before = connects()
    await expect(mail.updateAccount({ id: 'nope', name: 'x' })).rejects.toMatchObject({ code: 'mail-unknown-account' })
    expect(await mail.updateAccount({ id: account.id, name: 'Privat' })).toMatchObject({ name: 'Privat' })
    expect(await mail.updateAccount({ id: account.id, name: '   ', username: account.username, imap: imap(), smtp: smtp() })).toMatchObject({ name: 'Privat' })
    expect(connects()).toBe(before)

    await expect(mail.updateAccount({ id: account.id, password: 'falsch' })).rejects.toMatchObject({ code: 'mail-auth' })
    expect(secrets.get(`mail:${account.id}`)).toBe('pw')
    server.password = 'neu'
    const first = server.session!
    await mail.updateAccount({ id: account.id, password: 'neu' })
    expect(secrets.get(`mail:${account.id}`)).toBe('neu')
    expect(first.closed).toBe(true)
    await synced(mail, account.id)
    expect(server.session).not.toBe(first)

    await mail.updateAccount({ id: account.id, imap: { host: 'imap.example.com', port: 143, security: 'starttls' } })
    expect(mail.accounts()[0].imap.port).toBe(143)
    secrets.delete(`mail:${account.id}`)
    await expect(mail.updateAccount({ id: account.id, smtp: { host: 'smtp.example.com', port: 587, security: 'starttls' } })).rejects.toMatchObject({ code: 'mail-auth' })
  })

  it('removes an account with all of its mail and its password', async () => {
    const { mail, account, events } = await ready()
    await expect(mail.removeAccount('nope')).rejects.toMatchObject({ code: 'mail-unknown-account' })
    await mail.removeAccount(account.id)
    expect(mail.accounts()).toEqual([])
    expect(secrets.has(`mail:${account.id}`)).toBe(false)
    expect(await readdir(join(dir, 'mail'))).not.toContain(account.id)
    expect(events.at(-1)).toEqual({ channel: 'mail:changed', payload: { accountId: account.id } })
    expect(server.session).toBeUndefined()
  })

  it('starts the accounts it has, and none from a file it can’t read', async () => {
    const { account } = await ready()
    await services[0].dispose()
    // While the first account comes up, the second has no sync yet: "connecting".
    const second = { ...account, id: 'b', email: 'erika@example.com' }
    const file = join(dir, 'mail', 'accounts.json')
    const stored = JSON.parse(await readFile(file, 'utf8')) as { accounts: unknown[] }
    await writeFile(file, JSON.stringify({ version: 1, accounts: [...stored.accounts, second] }))
    let seen: MailAccount[] = []
    let mail!: MailService
    const made = make({
      publish: (channel) => {
        if (channel === 'mail:status' && !seen.length) seen = mail.accounts()
      }
    })
    mail = made.mail
    await mail.init()
    expect(seen.map((a) => a.status.state)).toEqual(['connecting', 'connecting'])
    expect(mail.accounts()).toHaveLength(2)

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = make({ dir: join(dir, 'broken') })
    await mkdir(join(dir, 'broken', 'accounts.json'), { recursive: true })
    await broken.mail.init()
    expect(broken.mail.accounts()).toEqual([])
    expect(error).toHaveBeenCalledWith('[mail] the accounts could not be read:', expect.anything())

    // The real servers when none is given.
    const real = new MailService({ dir: join(dir, 'real'), secrets: { get: async () => undefined, set: async () => {} }, publish: () => {} })
    await real.init()
    expect(real.accounts()).toEqual([])
  })

  it('writes: a reply sent through SMTP after Undo, its copy in Sent, the original answered — the signature as set, suggestions from the mail', async () => {
    server.folders.set('Entwürfe', { path: 'Entwürfe', role: 'drafts', selectable: true, uidValidity: '3', next: 1, modseq: 1, messages: new Map() })
    const uid = server.deliver('INBOX', { subject: 'Angebot', from: { name: 'Lena Berger', address: 'lena@example.org' } }, rawMail({ from: 'Lena Berger <lena@example.org>', to: 'max@example.com', subject: 'Angebot', messageId: '<o@example.org>' }))
    const { mail, account, events } = await ready()
    // A signature changes no sign-in.
    const connects = server.log.filter((l) => l === 'connect').length
    expect((await mail.updateAccount({ id: account.id, signature: '  Max Beispiel  ' })).signature).toBe('Max Beispiel')
    expect((await mail.updateAccount({ id: account.id, name: 'Max' })).signature).toBe('Max Beispiel')
    expect((await mail.updateAccount({ id: account.id, signature: '   ' })).signature).toBeUndefined()
    await mail.updateAccount({ id: account.id, signature: 'Max Beispiel' })
    expect(server.log.filter((l) => l === 'connect')).toHaveLength(connects)
    const [original] = await inbox(mail, account)
    expect(mail.contacts('lena')).toEqual([{ name: 'Lena Berger', address: 'lena@example.org' }])

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const reply = await mail.compose({ reply: { id: original.id, kind: 'reply' } })
    expect(reply).toMatchObject({ to: [{ name: 'Lena Berger', address: 'lena@example.org' }], subject: 'Re: Angebot', text: '\n\n-- \nMax Beispiel' })
    const file = join(dir, 'Preise.txt')
    await writeFile(file, 'Preise')
    await mail.attachFile(reply.id, file)
    for (const path of [dir, join(dir, 'missing.pdf'), 'relative.pdf']) await expect(mail.attachFile(reply.id, path)).rejects.toMatchObject({ code: 'mail-file' })
    await writeFile(join(dir, 'big.bin'), Buffer.alloc(25 * 1024 * 1024 + 1))
    await expect(mail.attachFile(reply.id, join(dir, 'big.bin'))).rejects.toMatchObject({ code: 'mail-too-large' })
    await expect(mail.attachFile('nope', file)).rejects.toMatchObject({ code: 'mail-draft-gone' })
    const extra = await mail.attach(reply.id, 'b.txt', 'text/plain', Buffer.from('B').toString('base64'))
    await mail.saveDraft({ id: reply.id, attachments: (await mail.saveDraft({ id: reply.id })).attachments.map((a) => a.id).filter((id) => id !== extra.id), close: true })
    await vi.waitFor(() => expect(server.folder('Entwürfe').messages.size).toBe(1))

    const out = await mail.send({ id: reply.id, text: 'Passt!\n\n-- \nMax Beispiel' })
    expect(out).toMatchObject({ state: 'waiting', undoMs: 10_000 })
    expect(mail.outbox()).toEqual([expect.objectContaining({ id: reply.id, state: 'waiting' })])
    expect(await mail.undoSend(reply.id)).toMatchObject({ id: reply.id })
    await mail.send({ id: reply.id })
    await vi.advanceTimersByTimeAsync(10_000)
    await vi.waitFor(() => expect(events.filter((e) => e.channel === 'mail:outbox').map((e) => (e.payload as { state: string }).state)).toEqual(['waiting', 'waiting', 'sending', 'sent']))
    expect(server.sent).toHaveLength(1)
    expect(server.sent[0].envelope).toEqual({ from: 'max@example.com', to: ['lena@example.org'] })
    // (The mail is out: its copy is filed right after.)
    await vi.waitFor(() => expect(server.folder('Sent').messages.size).toBeGreaterThan(0))
    const sentCopy = [...server.folder('Sent').messages.values()].at(-1)!
    expect(sentCopy.env.flags).toEqual(['\\Seen'])
    expect(sentCopy.source!.toString()).toContain('In-Reply-To: <o@example.org>')
    await vi.waitFor(() => expect(server.folder('INBOX').messages.get(uid)!.env.flags).toContain('\\Answered'))
    await vi.waitFor(() => expect(server.folder('Entwürfe').messages.size).toBe(0))
    expect(mail.outbox()).toEqual([])
    // Written to: first among the suggestions (and in Sent: who mail went to).
    await vi.waitFor(async () => expect((await mail.list({ accountId: account.id, folder: 'Sent' })).items.length).toBeGreaterThan(0))
    expect(mail.contacts('')).toEqual([{ name: 'Lena Berger', address: 'lena@example.org' }])

    // Drafts of an account go with it; a message gone meanwhile can't be answered.
    const draft = await mail.compose({})
    await mail.saveDraft({ id: draft.id, text: 'bleibt nicht' })
    await mail.discardDraft(draft.id)
    const other = await mail.compose({})
    server.renumber('INBOX')
    await mail.syncNow(account.id, 'INBOX')
    await expect(mail.compose({ reply: { id: original.id, kind: 'reply' } })).rejects.toMatchObject({ code: 'mail-gone' })
    await expect(mail.compose({ reply: { id: mailIdOf(account.id, 'INBOX', '2', 99), kind: 'reply' } })).rejects.toMatchObject({ code: 'mail-gone' })
    vi.useRealTimers()
    await mail.removeAccount(account.id)
    await expect(mail.saveDraft({ id: other.id })).rejects.toMatchObject({ code: 'mail-draft-gone' })
  })

  it('quotes in English where the app is', async () => {
    server.deliver('INBOX', { subject: 'Hi' }, rawMail({ from: 'Lena Berger <lena@example.org>', subject: 'Hi' }))
    const { mail, account } = await ready({ locale: undefined })
    const [original] = await inbox(mail, account)
    expect((await mail.compose({ reply: { id: original.id, kind: 'reply' } })).quote?.header).toMatch(/^On .+, Lena Berger <lena@example\.org> wrote:$/)
    // Its envelope came without a sender: nobody to suggest.
    expect(mail.contacts('')).toEqual([])
  })

  it('makes file names from mail safe', () => {
    expect(safeFileName('../../etc/passwd')).toBe('_.._etc_passwd')
    expect(safeFileName('a\u0000b<c>:"d|e?*.txt')).toBe('abcde.txt')
    expect(safeFileName('...')).toBe('attachment')
    expect(safeFileName(`${'x'.repeat(300)}.pdf`)).toHaveLength(200)
  })
})
