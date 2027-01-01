import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MailAccountStatus } from '@shared/types/mail'
import { AccountSync, ALIVE_MS, type AccountSyncDeps } from '@shared/mail/AccountSync'
import type { StoredAccount } from '@shared/mail/accounts'
import { MailCache, type CachedEnvelope } from '@shared/mail/cache'
import { FakeMailServer } from './fakeServer'
import { rawMail } from './fixtures'
import { diskFiles } from '../../../../electron/main/services/mail/files'
import { parseMessage } from '../../../../electron/main/services/mail/parse'

const DAY = 86_400_000
const account: StoredAccount = {
  id: 'a',
  name: 'Max',
  email: 'max@example.com',
  username: 'max@example.com',
  imap: { host: 'imap.example.com', port: 993, security: 'tls' },
  smtp: { host: 'smtp.example.com', port: 465, security: 'tls' },
  added: 1
}
const refused = (text = 'connect ECONNREFUSED') => Object.assign(new Error(text), { code: 'ECONNREFUSED' })

describe('AccountSync', () => {
  let dir: string
  let server: FakeMailServer
  let cache: MailCache
  let syncs: AccountSync[]
  let warn: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mindeck-mail-sync-'))
    server = new FakeMailServer([
      { path: 'INBOX', role: 'inbox' },
      { path: 'Sent', role: 'sent' },
      { path: 'Archiv', role: 'archive' },
      { path: 'Papierkorb', role: 'trash' },
      { path: 'Ordner', selectable: false }
    ])
    cache = new MailCache(diskFiles(join(dir, 'a')))
    await cache.load()
    syncs = []
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(async () => {
    for (const s of syncs) await s.stop()
    vi.useRealTimers()
    await rm(dir, { recursive: true, force: true })
  })

  function make(over: Partial<AccountSyncDeps> = {}) {
    const status: MailAccountStatus[] = []
    const changed: (string | undefined)[] = []
    const news: [string, CachedEnvelope[]][] = []
    const sync = new AccountSync({
      account,
      credentials: async () => ({ username: account.username, password: 'pw' }),
      transport: server.transport(),
      cache,
      parse: parseMessage,
      onStatus: (s) => status.push(s),
      onChanged: (p) => changed.push(p),
      onNew: (p, e) => news.push([p, e]),
      ...over
    })
    syncs.push(sync)
    return { sync, status, changed, news }
  }

  const subjects = (path: string) =>
    [...(cache.folder(path)?.items.values() ?? [])]
      .sort((a, b) => a.uid - b.uid)
      .map((e) => e.subject)

  it('signs in, watches the inbox, syncs its last 90 days and Sent, then fetches recent bodies for previews', async () => {
    const now = Date.now()
    server.deliver('INBOX', { subject: 'Alt', date: now - 100 * DAY })
    server.deliver('INBOX', { subject: 'Gelesen', date: now - 2 * DAY, flags: ['\\Seen'] }, rawMail({ text: 'Schon gelesen' }))
    server.deliver('INBOX', { subject: 'Neu', date: now - 1000 }, rawMail({ text: 'Hallo Welt' }))
    server.deliver('INBOX', { subject: 'Leer', date: now - DAY }, rawMail({ text: '' }))
    server.deliver('INBOX', { subject: 'Kaputt', date: now - DAY }, 'x')
    server.deliver('INBOX', { subject: 'Ohne Quelle', date: now - DAY })
    server.deliver('INBOX', { subject: 'Riesig', date: now - DAY, size: 3 * 1024 * 1024 }, rawMail())
    server.deliver('INBOX', { subject: 'Vor 40 Tagen', date: now - 40 * DAY }, rawMail())
    server.deliver('Sent', { subject: 'Antwort', date: now - DAY }, rawMail({ text: 'Gesendet' }))
    server.fail('source', new Error('gone'))
    const { sync, status, changed, news } = make()
    expect(sync.online).toBe(false)
    expect(sync.inbox).toBe('INBOX')
    await sync.connect()

    expect(status.map((s) => s.state)).toEqual(['connecting', 'online', 'online'])
    expect(status[1].syncedAt).toBeUndefined()
    expect(status[2].syncedAt).toBeGreaterThan(0)
    expect(sync.online).toBe(true)
    expect(server.session?.watched).toBe('INBOX')
    expect(subjects('INBOX')).toEqual(['Gelesen', 'Neu', 'Leer', 'Kaputt', 'Ohne Quelle', 'Riesig', 'Vor 40 Tagen'])
    expect(subjects('Sent')).toEqual(['Antwort'])
    expect(changed).toContain(undefined)
    expect(changed).toContain('INBOX')
    // The first sync tells of no "new" mail: it's all new.
    expect(news).toEqual([])
    expect(sync.role('trash')).toBe('Papierkorb')
    expect(sync.role('drafts')).toBeUndefined()

    await vi.waitFor(() => expect(cache.folder('Sent')?.items.get(1)?.preview).toBe('Gesendet'))
    const inbox = cache.folder('INBOX')!.items
    // (Two days old: the last one fetched.)
    await vi.waitFor(() => expect(inbox.get(2)?.preview).toBe('Schon gelesen'))
    const preview = (subject: string) => [...inbox.values()].find((e) => e.subject === subject)?.preview
    expect(preview('Gelesen')).toBe('Schon gelesen')
    expect(preview('Leer')).toBe(' ')
    expect(preview('Riesig')).toBe('')
    expect(preview('Vor 40 Tagen')).toBe('')
    expect(preview('Ohne Quelle')).toBe('')
    // The newest was asked first and failed (the server's 'gone'): its preview stays empty, the rest go on.
    expect(preview('Neu')).toBe('')
    expect(await cache.hasBody('INBOX', 2)).toBe(true)
  })

  it('tells of new unread mail that IDLE announces, and keeps opened folders current', async () => {
    const { sync, news, changed } = make()
    await sync.connect()
    const lists = () => server.log.filter((l) => l === 'folders').length
    const before = lists()
    server.deliver('INBOX', { subject: 'Ungelesen' })
    server.deliver('INBOX', { subject: 'Schon gelesen', flags: ['\\Seen'] })
    server.session!.change('INBOX')
    await vi.waitFor(() => expect(news).toHaveLength(1))
    expect(news[0][0]).toBe('INBOX')
    expect(news[0][1].map((e) => e.subject)).toEqual(['Ungelesen'])
    expect(subjects('INBOX')).toEqual(['Ungelesen', 'Schon gelesen'])
    // The unread counts follow new mail, a moment later.
    await vi.waitFor(() => expect(lists()).toBe(before + 1), { timeout: 3000 })

    // A folder never opened isn't synced on its own; one opened is.
    server.deliver('Archiv', { subject: 'Abgelegt' })
    server.session!.change('Archiv')
    await new Promise((r) => setTimeout(r, 350))
    expect(cache.folder('Archiv')).toBeUndefined()
    await sync.syncNow('Archiv')
    server.deliver('Archiv', { subject: 'Noch eins' })
    changed.length = 0
    server.session!.change('Archiv')
    await vi.waitFor(() => expect(subjects('Archiv')).toEqual(['Abgelegt', 'Noch eins']))
    expect(news).toHaveLength(1)
    // A sync that fails after a change is no error anywhere (the next one comes).
    server.fail('open', new Error('busy'))
    server.session!.change('INBOX')
    server.fail('open', new Error('busy'))
    server.session!.change('Archiv')
    await new Promise((r) => setTimeout(r, 350))
  })

  it('brings flags over with CONDSTORE, finds what was expunged, and starts over on a new UIDVALIDITY', async () => {
    server.deliver('INBOX', { subject: 'Eins' })
    server.deliver('INBOX', { subject: 'Zwei' })
    server.deliver('INBOX', { subject: 'Drei' })
    const { sync, changed, news } = make()
    await sync.connect()

    server.log.length = 0
    await sync.syncNow('INBOX')
    // Nothing changed: no flags fetched at all.
    expect(server.log.filter((l) => l.startsWith('flags'))).toEqual([])

    server.setFlags('INBOX', 1, ['\\Seen'])
    changed.length = 0
    await sync.syncNow('INBOX')
    expect(server.log.filter((l) => l.startsWith('flags'))).toEqual([expect.stringMatching(/^flags INBOX since \d+$/)])
    expect(cache.folder('INBOX')!.items.get(1)!.flags).toEqual(['\\Seen'])
    expect(changed).toEqual(['INBOX'])

    server.log.length = 0
    server.expunge('INBOX', 2)
    await sync.syncNow('INBOX')
    expect(server.log.filter((l) => l.startsWith('flags'))).toEqual(['flags INBOX'])
    expect(subjects('INBOX')).toEqual(['Eins', 'Drei'])

    // A server without CONDSTORE: all flags, every time.
    server.condstore = false
    server.log.length = 0
    await sync.syncNow('INBOX')
    expect(server.log.filter((l) => l.startsWith('flags'))).toEqual(['flags INBOX'])

    server.renumber('INBOX')
    await sync.syncNow('INBOX')
    expect([...cache.folder('INBOX')!.items.keys()].sort()).toEqual([1, 2])
    expect(cache.folder('INBOX')!.meta.uidValidity).toBe('2')
    expect(news).toEqual([])
  })

  it('fetches many new messages a page at a time and, cut off, the rest first next time', async () => {
    const { sync } = make()
    await sync.connect()
    for (let i = 0; i < 250; i++) server.deliver('INBOX', { subject: `M${i}` })
    const session = server.session!
    const envelopes = session.envelopes.bind(session)
    let calls = 0
    session.envelopes = async (path, uids) => {
      if (++calls === 2) throw refused('reset')
      return envelopes(path, uids)
    }
    await expect(sync.syncNow('INBOX')).rejects.toThrow('reset')
    expect(cache.folder('INBOX')!.items.size).toBe(200)
    expect(cache.folder('INBOX')!.meta.pending).toHaveLength(50)
    // The newest came first.
    expect(cache.folder('INBOX')!.items.has(250)).toBe(true)
    await sync.syncNow('INBOX')
    expect(cache.folder('INBOX')!.items.size).toBe(250)
    expect(cache.folder('INBOX')!.meta.pending).toEqual([])
  })

  it('loads older messages than the window on request, until there are none', async () => {
    const now = Date.now()
    server.deliver('INBOX', { subject: 'Sehr alt', date: now - 300 * DAY })
    server.deliver('INBOX', { subject: 'Alt', date: now - 120 * DAY })
    server.deliver('INBOX', { subject: 'Neu', date: now - DAY })
    const { sync } = make()
    expect(await sync.loadOlder('INBOX')).toBe(false)
    await sync.connect()
    expect(subjects('INBOX')).toEqual(['Neu'])
    expect(await sync.loadOlder('INBOX')).toBe(true)
    expect(subjects('INBOX')).toEqual(['Sehr alt', 'Alt', 'Neu'])
    expect(cache.folder('INBOX')!.meta.complete).toBe(true)
    server.log.length = 0
    expect(await sync.loadOlder('INBOX')).toBe(false)
    expect(server.log).toEqual([])
  })

  it('loads older messages by date, not by UID: mail moved into Archive in any order leaves no holes', async () => {
    const now = Date.now()
    // Moved there last (the highest UIDs), but the oldest of all.
    for (let i = 0; i < 230; i++) server.deliver('Archiv', { subject: `Neuer ${i}`, date: now - (600 + (i % 50)) * DAY })
    for (let i = 0; i < 210; i++) server.deliver('Archiv', { subject: `Uralt ${i}`, date: now - 4000 * DAY })
    const { sync } = make()
    await sync.connect()
    await sync.syncFolder('Archiv')
    expect(subjects('Archiv')).toEqual([])
    expect(await sync.loadOlder('Archiv')).toBe(true)
    expect(subjects('Archiv')).toHaveLength(230)
    expect(subjects('Archiv').every((s) => s.startsWith('Neuer'))).toBe(true)
    expect(cache.folder('Archiv')!.meta.complete).toBeUndefined()
    while (await sync.loadOlder('Archiv'));
    expect(subjects('Archiv')).toHaveLength(440)
    expect(cache.folder('Archiv')!.meta.complete).toBe(true)
  })

  it('loads everything older when more than a page has no date to go by', async () => {
    for (let i = 0; i < 201; i++) server.deliver('Archiv', { subject: `Ohne Datum ${i}`, date: -1 })
    const { sync } = make()
    await sync.connect()
    await sync.syncFolder('Archiv')
    expect(await sync.loadOlder('Archiv')).toBe(true)
    expect(subjects('Archiv')).toHaveLength(201)
    expect(cache.folder('Archiv')!.meta).toMatchObject({ complete: true, since: 0 })
  })

  it('reads a message from the cache, or from the server (kept when it is a cached one)', async () => {
    server.deliver('INBOX', { subject: 'Eins', date: Date.now() - 60 * DAY }, 'raw-1')
    server.deliver('INBOX', { subject: 'Ohne', date: Date.now() - 60 * DAY })
    const { sync } = make()
    await sync.connect()
    server.log.length = 0
    expect(String(await sync.source('INBOX', 1))).toBe('raw-1')
    expect(await cache.hasBody('INBOX', 1)).toBe(true)
    expect(String(await sync.source('INBOX', 1))).toBe('raw-1')
    expect(server.log.filter((l) => l.startsWith('source'))).toHaveLength(1)
    expect(await sync.source('INBOX', 2)).toBeNull()
    // Found by a search, never cached: read, not kept.
    server.deliver('Archiv', {}, 'raw-a')
    expect(String(await sync.source('Archiv', 1))).toBe('raw-a')
    expect(await cache.hasBody('Archiv', 1)).toBe(false)
  })

  it('flags and moves here at once and on the server right after; the unread counts follow', async () => {
    server.deliver('INBOX', { subject: 'Eins' })
    server.deliver('INBOX', { subject: 'Zwei' })
    const { sync, changed } = make()
    expect(() => sync.flag('INBOX', [1], ['\\Seen'], [])).toThrow(expect.objectContaining({ code: 'mail-not-found' }))
    expect(() => sync.move('INBOX', [1], 'Archiv')).toThrow(expect.objectContaining({ code: 'mail-not-found' }))
    await sync.connect()
    changed.length = 0
    sync.flag('INBOX', [1, 99], ['\\Seen', '\\Flagged'], [])
    expect(cache.folder('INBOX')!.items.get(1)!.flags).toEqual(['\\Seen', '\\Flagged'])
    expect(changed).toEqual(['INBOX'])
    sync.flag('INBOX', [1], [], ['\\Flagged'])
    sync.move('INBOX', [2], 'Archiv')
    expect(subjects('INBOX')).toEqual(['Eins'])
    await sync.flushQueue()
    expect(server.folder('INBOX').messages.get(1)!.env.flags).toEqual(['\\Seen'])
    expect([...server.folder('Archiv').messages.values()].map((m) => m.env.subject)).toEqual(['Zwei'])
    expect(cache.queued()).toEqual([])
    const lists = () => server.log.filter((l) => l === 'folders').length
    const before = lists()
    await vi.waitFor(() => expect(lists()).toBe(before + 1), { timeout: 3000 })
    // A count that can't be loaded is just not updated.
    server.fail('folders', new Error('busy'))
    sync.flag('INBOX', [1], ['\\Flagged'], [])
    await vi.waitFor(() => expect(lists()).toBe(before + 2), { timeout: 3000 })
  })

  it('keeps changes made offline in the queue, shows them over what a sync brings, and sends them when back', async () => {
    server.deliver('INBOX', { subject: 'Eins' })
    server.deliver('INBOX', { subject: 'Zwei' })
    server.deliver('INBOX', { subject: 'Drei' })
    server.condstore = false
    const { sync, status } = make()
    await sync.connect()

    // While the server is busy with a sync, changes queue up behind it — the sync's result doesn't undo them.
    const release = server.gate('search')
    const syncing = sync.syncNow('INBOX')
    await vi.waitFor(() => expect(server.log.at(-1)).toMatch(/^search INBOX/))
    sync.flag('INBOX', [1], ['\\Flagged'], [])
    sync.move('INBOX', [2], 'Archiv')
    cache.setQueue([
      ...cache.queued(),
      { kind: 'flag', path: 'Sent', uidValidity: '1', uids: [1], add: ['\\Seen'], remove: [] },
      { kind: 'flag', path: 'INBOX', uidValidity: '0', uids: [3], add: ['\\Seen'], remove: [] }
    ])
    release()
    await syncing
    expect(cache.folder('INBOX')!.items.get(1)!.flags).toEqual(['\\Flagged'])
    expect(subjects('INBOX')).toEqual(['Eins', 'Drei'])
    await sync.flushQueue()
    expect(cache.queued()).toEqual([])
    // The op for an older UIDVALIDITY is dropped unsent.
    expect(server.folder('INBOX').messages.get(3)!.env.flags).toEqual([])

    // Offline: changes wait.
    server.session!.drop(refused('read ECONNRESET'))
    expect(status.at(-1)).toMatchObject({ state: 'offline', error: 'mail-unreachable' })
    sync.flag('INBOX', [3], ['\\Seen'], [])
    expect(cache.queued()).toHaveLength(1)
    await expect(sync.refreshFolders()).rejects.toMatchObject({ code: 'mail-unreachable' })
    sync.resume()
    await vi.waitFor(() => expect(sync.online).toBe(true))
    await vi.waitFor(() => expect(cache.queued()).toEqual([]))
    expect(server.folder('INBOX').messages.get(3)!.env.flags).toEqual(['\\Seen'])

    // A change the server refuses is dropped (the next sync shows the truth); one cut off by a drop waits.
    server.fail('move', new Error('NO [TRYCREATE] no such folder'))
    sync.move('INBOX', [3], 'Weg')
    await sync.flushQueue()
    expect(warn).toHaveBeenCalledWith('[mail] the server refused a change, it is dropped:', 'NO [TRYCREATE] no such folder')
    expect(cache.queued()).toEqual([])
    const hold = server.gate('setFlags')
    sync.flag('INBOX', [1], ['\\Seen'], [])
    await vi.waitFor(() => expect(server.log.at(-1)).toMatch(/^setFlags/))
    server.session!.drop()
    hold()
    await vi.waitFor(() => expect(sync.online).toBe(false))
    await sync.flushQueue()
    expect(cache.queued()).toHaveLength(1)
    expect(status.at(-1)).toMatchObject({ state: 'offline', message: 'The connection was closed' })
  })

  it('puts a message into a folder and knows its UID — told, or found by its Message-ID; one being looked at shows it', async () => {
    const online = vi.fn()
    const { sync } = make({ onOnline: online })
    await sync.connect()
    expect(online).toHaveBeenCalledTimes(1)
    const raw = (id: string) => Buffer.from(rawMail({ subject: 'Entwurf', messageId: id }))
    expect(await sync.append('Archiv', raw('<a@x>'), ['\\Draft'], '<a@x>')).toEqual({ uidValidity: '1', uid: 1 })
    expect(server.folder('Archiv').messages.get(1)!.env).toMatchObject({ messageId: '<a@x>', flags: ['\\Draft'] })
    expect(cache.folder('Archiv')).toBeUndefined()
    // No UIDPLUS: found by its Message-ID — or not at all without one.
    server.uidplus = false
    expect(await sync.append('Archiv', raw('<b@x>'), [], '<b@x>')).toEqual({ uidValidity: '1', uid: 2 })
    expect(await sync.append('Archiv', raw('<c@x>'), [])).toEqual({ uidValidity: '1', uid: undefined })
    server.uidplus = true
    // The Sent folder is synced (cached): the copy shows there right away — a sync that fails then changes nothing.
    await sync.append('Sent', raw('<s@x>'), ['\\Seen'])
    await vi.waitFor(() => expect(subjects('Sent')).toEqual(['Entwurf']))
    server.fail('search', new Error('BAD'))
    await sync.append('Sent', raw('<t@x>'), ['\\Seen'])
    await vi.waitFor(() => expect(server.log.filter((l) => l.startsWith('search Sent')).length).toBeGreaterThan(1))
    await sync.syncNow('Sent')
    expect(subjects('Sent')).toEqual(['Entwurf', 'Entwurf'])
    // Afterwards the inbox is watched again.
    await vi.waitFor(() => expect(server.log.at(-1)).toBe('settle'))
  })

  it('takes messages away for good: here at once, on the server via the queue (also later) — only for the folder as it was', async () => {
    server.deliver('Sent', { subject: 'Alt' })
    server.deliver('Sent', { subject: 'Neu' })
    const { sync } = make()
    await sync.connect()
    expect(subjects('Sent')).toEqual(['Alt', 'Neu'])
    sync.expunge('Sent', '1', [1])
    expect(subjects('Sent')).toEqual(['Neu'])
    await sync.flushQueue()
    expect([...server.folder('Sent').messages.keys()]).toEqual([2])
    expect(server.log).toContain('expunge Sent 1')
    // Offline: it waits — and a sync meanwhile doesn't bring it back.
    server.session!.drop(refused())
    sync.expunge('Sent', '1', [2])
    expect(subjects('Sent')).toEqual([])
    sync.resume()
    await vi.waitFor(() => expect(cache.queued()).toEqual([]))
    expect(server.folder('Sent').messages.size).toBe(0)
    // A folder not cached, or started over since: nothing here, nothing there.
    const uid = server.deliver('Archiv', { subject: 'Bleibt' })
    sync.expunge('Archiv', '0', [uid])
    await sync.flushQueue()
    expect(server.folder('Archiv').messages.has(uid)).toBe(true)
  })

  it('searches the server: inbox, Sent and Archive by text — or Gmail’s All Mail with Gmail’s own search', async () => {
    const { sync } = make()
    expect(sync.gmail).toBe(false)
    expect(await sync.searchServer('x')).toEqual([])
    server.deliver('INBOX', { subject: 'Rechnung neu' })
    server.deliver('INBOX', { subject: 'Rechnung alt', date: Date.now() - 200 * DAY })
    server.deliver('Archiv', { subject: 'Rechnung abgelegt' })
    server.deliver('Papierkorb', { subject: 'Rechnung gelöscht' })
    await sync.connect()
    server.log.length = 0
    const found = await sync.searchServer('rechnung')
    expect(found.map((f) => [f.path, f.env.subject])).toEqual([
      ['INBOX', 'Rechnung neu'],
      ['INBOX', 'Rechnung alt'],
      ['Archiv', 'Rechnung abgelegt']
    ])
    // Cached ones are not fetched again; the rest is, in one go.
    expect(server.log.filter((l) => l.startsWith('envelopes'))).toEqual(['envelopes INBOX 1', 'envelopes Archiv 1'])
    expect(found[0].uidValidity).toBe('1')
    expect((await sync.searchServer('rechnung', 1)).map((f) => f.env.subject)).toEqual(['Rechnung alt', 'Rechnung abgelegt'])
    server.log.length = 0
    expect(await sync.searchServer('nichts')).toEqual([])
    expect(server.log.filter((l) => l.startsWith('envelopes'))).toEqual([])
    // A folder that started over: what is cached under the old UIDVALIDITY doesn't count.
    server.renumber('INBOX')
    expect((await sync.searchServer('neu')).map((f) => [f.uidValidity, f.env.subject])).toEqual([['2', 'Rechnung neu']])

    const gmail = new FakeMailServer([
      { path: 'INBOX', role: 'inbox' },
      { path: '[Gmail]', selectable: false },
      { path: '[Gmail]/Alle Nachrichten', role: 'all' },
      { path: '[Gmail]/Gesendet', role: 'sent' }
    ])
    gmail.gmail = true
    gmail.deliver('[Gmail]/Alle Nachrichten', { subject: 'Steuer 2025' })
    const g = new AccountSync({ account: { ...account, provider: 'gmail' }, credentials: async () => ({ username: account.username, password: 'pw' }), transport: gmail.transport(), cache: new MailCache(diskFiles(join(dir, 'g'))), parse: parseMessage, onStatus: () => {}, onChanged: () => {}, onNew: () => {} })
    syncs.push(g)
    expect(g.gmail).toBe(true)
    await g.connect()
    expect(g.gmail).toBe(true)
    expect((await g.searchServer('steuer')).map((f) => [f.path, f.env.subject])).toEqual([['[Gmail]/Alle Nachrichten', 'Steuer 2025']])
    expect(gmail.log).toContain('search [Gmail]/Alle Nachrichten {"gmail":"steuer"}')
    // Gmail without an All Mail folder (hidden from IMAP): searched like any server.
    expect(make({ account: { ...account, provider: 'workspace' } }).sync.gmail).toBe(true)
    expect(sync.gmail).toBe(false)
  })

  it('waits for the user when signing in is refused, and tries again with growing pauses when the server is away', async () => {
    const locked = make({ credentials: async () => undefined })
    await locked.sync.connect()
    expect(locked.status.at(-1)).toMatchObject({ state: 'error', error: 'mail-auth' })
    server.password = 'anderes'
    const wrong = make()
    await wrong.sync.connect()
    expect(wrong.status.at(-1)).toMatchObject({ state: 'error', error: 'mail-auth', message: 'Invalid credentials (Failure)' })
    // A wake doesn't retry a refused sign-in; "try again" does.
    server.log.length = 0
    wrong.sync.resume()
    expect(server.log).toEqual([])
    server.password = 'pw'
    await wrong.sync.syncNow()
    expect(wrong.sync.online).toBe(true)

    vi.useFakeTimers()
    const away = make()
    server.fail('connect', refused(), 9)
    await away.sync.connect()
    expect(away.status.at(-1)).toMatchObject({ state: 'offline', error: 'mail-unreachable' })
    const tries = () => server.log.filter((l) => l === 'connect').length
    const start = tries()
    for (const seconds of [2, 5, 15, 30, 60, 120, 300, 300]) {
      await vi.advanceTimersByTimeAsync(seconds * 1000 - 1)
      const now = tries()
      await vi.advanceTimersByTimeAsync(1)
      expect(tries()).toBe(now + 1)
    }
    expect(tries()).toBe(start + 8)
    // Woken up: at once, not after the pause.
    away.sync.resume()
    await vi.advanceTimersByTimeAsync(0)
    expect(tries()).toBe(start + 9)
    expect(away.sync.online).toBe(true)
    // Online, the poll keeps it current every 5 minutes.
    const lists = () => server.log.filter((l) => l === 'folders').length
    const before = lists()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(lists()).toBe(before + 1)
    expect(away.status.at(-1)).toMatchObject({ state: 'online' })
    // A wake while online syncs now.
    away.sync.resume()
    await vi.advanceTimersByTimeAsync(0)
    expect(lists()).toBe(before + 2)
  })

  it('lets go of a connection whose folders it can’t read, and of one that comes after stop', async () => {
    vi.useFakeTimers()
    server.fail('folders', refused('read ECONNRESET'))
    const { sync, status } = make()
    await sync.connect()
    expect(server.sessions[0].closed).toBe(true)
    expect(status.at(-1)).toMatchObject({ state: 'offline' })
    server.fail('watch', new Error('NO [NONEXISTENT]'))
    await vi.advanceTimersByTimeAsync(2000)
    expect(server.sessions[1].closed).toBe(true)
    expect(status.at(-1)).toMatchObject({ state: 'offline', error: 'mail-server' })
    await sync.stop()

    // Two connects at once are one.
    const twice = make()
    const release = server.gate('connect')
    const a = twice.sync.connect()
    const b = twice.sync.connect()
    expect(a).toBe(b)
    await twice.sync.stop()
    release()
    await a
    expect(server.sessions.at(-1)!.closed).toBe(true)
    expect(twice.sync.online).toBe(false)
    await twice.sync.connect()
    twice.sync.resume()
    expect(server.log.filter((l) => l === 'connect')).toHaveLength(3)

    // Stopped while a refused connect was under way: no retry.
    const late = make()
    const hold = server.gate('connect')
    server.fail('connect', refused())
    const c = late.sync.connect()
    await late.sync.stop()
    hold()
    await c
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(server.log.filter((l) => l === 'connect')).toHaveLength(4)
  })

  it('goes on with the other folders when one can’t be synced, and stops a sync whose connection dropped', async () => {
    const { sync } = make()
    await sync.connect()
    server.folders.set('Temp', { path: 'Temp', selectable: true, uidValidity: '1', next: 1, modseq: 1, messages: new Map() })
    await sync.syncNow('Temp')
    server.folders.delete('Temp')
    server.deliver('Sent', { subject: 'Später' })
    server.fail('folders', new Error('busy'))
    await sync.syncNow()
    expect(warn).toHaveBeenCalledWith('[mail] the folder list could not be loaded:', 'busy')
    expect(warn).toHaveBeenCalledWith('[mail] Temp could not be synced:', 'NONEXISTENT')
    expect(subjects('Sent')).toEqual(['Später'])

    await sync.stop()
    const second = make({ cache: new MailCache(diskFiles(join(dir, 'b'))) })
    const release = server.gate('search')
    server.log.length = 0
    const connecting = second.sync.connect()
    await vi.waitFor(() => expect(server.log.some((l) => l.startsWith('search INBOX'))).toBe(true))
    server.session!.drop(refused('read ECONNRESET'))
    release()
    await connecting
    expect(second.status.at(-1)).toMatchObject({ state: 'offline' })
    expect(warn).toHaveBeenCalledWith('[mail] INBOX could not be synced:', 'Connection not available')
  })

  it('fetches previews one round at a time, and stops when the connection is gone', async () => {
    const { sync } = make()
    // Nothing synced yet: nothing to fetch, and the inbox is called INBOX.
    cache.setFolderList([{ path: 'INBOX', name: 'INBOX', delimiter: '/', selectable: true, unread: 0, total: 0 }])
    await sync.prefetch()
    server.deliver('INBOX', { subject: 'Eins' }, rawMail({ text: 'eins' }))
    server.deliver('INBOX', { subject: 'Zwei' }, rawMail({ text: 'zwei' }))
    server.deliver('INBOX', { subject: 'Drei' }, rawMail({ text: 'drei' }))
    const release = server.gate('source')
    await sync.connect()
    await vi.waitFor(() => expect(server.log.at(-1)).toMatch(/^source INBOX 3/))
    // Already running: a second call doesn't start another round.
    await sync.prefetch()
    server.session!.drop()
    release()
    await vi.waitFor(() => expect(server.gate).toBeDefined())
    await new Promise((r) => setTimeout(r, 20))
    expect(server.log.filter((l) => l.startsWith('source'))).toEqual(['source INBOX 3'])
    expect(cache.folder('INBOX')!.items.get(1)!.preview).toBe('')
  })

  it('syncs an account without Sent, and a poll whose connection drops ends quietly', async () => {
    server.folders.delete('Sent')
    const { sync, status } = make()
    await sync.connect()
    expect(server.log).not.toContain('open Sent')
    // Back to the inbox after a command fails too: no error anywhere.
    server.fail('settle', new Error('gone'))
    await sync.syncNow('Archiv')
    const release = server.gate('folders')
    const ticking = sync.syncNow()
    await vi.waitFor(() => expect(server.log.at(-1)).toBe('folders'))
    const before = status.length
    server.session!.drop()
    release()
    await ticking
    expect(status.slice(before).map((s) => s.state)).toEqual(['offline'])
  })

  it('a folder an account should have is made when it is needed, once — below the inbox where the server keeps its folders there', async () => {
    server = new FakeMailServer([{ path: 'INBOX', role: 'inbox', delimiter: '.' }])
    server.root = 'INBOX.'
    server.deliver('INBOX', { subject: 'Weg' })
    const { sync } = make({ transport: server.transport() })
    await sync.connect()
    // The inbox alone says nothing about where: the other place is tried.
    expect(await Promise.all([sync.place('sent'), sync.place('sent')])).toEqual(['INBOX.Sent', 'INBOX.Sent'])
    expect(server.log.filter((l) => l.startsWith('create'))).toEqual(['create Sent', 'create INBOX.Sent'])
    expect(sync.role('sent')).toBe('INBOX.Sent')
    // Now it does. A message moved meanwhile waits for its folder.
    sync.move('INBOX', [1], { role: 'trash' })
    await vi.waitFor(() => expect(server.folder('INBOX.Trash').messages.size).toBe(1))
    expect(server.log.filter((l) => l.startsWith('create')).slice(2)).toEqual(['create INBOX.Trash'])
    // One whose kind the server doesn't tell: where it was made.
    expect(await sync.place('junk')).toBe('INBOX.Junk')
    server.fail('create', new Error('NO quota'))
    await expect(sync.place('archive')).rejects.toThrow('NO quota')

    // A server that tells no delimiter: a dot, as the old ones have it.
    const plain = new FakeMailServer([{ path: 'INBOX', role: 'inbox', delimiter: '' }])
    plain.root = 'INBOX.'
    const other = make({ transport: plain.transport(), cache: new MailCache(diskFiles(join(dir, 'b'))) })
    await other.sync.connect()
    expect(await other.sync.place('drafts')).toBe('INBOX.Drafts')
  })

  it('makes no folder beside Gmail’s own, and a move whose folder can’t be made is taken back', async () => {
    server.folders.delete('Papierkorb')
    server.deliver('INBOX', { subject: 'Eins' })
    const { sync } = make()
    await sync.connect()
    server.fail('create', new Error('NO permission'))
    sync.move('INBOX', [1], { role: 'trash' })
    expect(subjects('INBOX')).toEqual([])
    await vi.waitFor(() => expect(subjects('INBOX')).toEqual(['Eins']))
    server.gmail = true
    expect(await sync.place('trash')).toBeUndefined()
    expect(server.folders.has('Trash')).toBe(false)
  })

  it('a change the server refuses is taken back: the mail shows again, the flags as they are there', async () => {
    server.deliver('INBOX', { subject: 'Eins' })
    server.deliver('INBOX', { subject: 'Zwei' })
    const { sync } = make()
    await sync.connect()
    server.fail('move', new Error('NO [OVERQUOTA] the folder is full'))
    sync.move('INBOX', [1], 'Archiv')
    expect(subjects('INBOX')).toEqual(['Zwei'])
    await vi.waitFor(() => expect(subjects('INBOX')).toEqual(['Eins', 'Zwei']))
    server.fail('expunge', new Error('NO not permitted'))
    sync.expunge('INBOX', '1', [2])
    await vi.waitFor(() => expect(subjects('INBOX')).toEqual(['Eins', 'Zwei']))
    // (A cache from before this Mindeck knew what is still to fetch; and a change for a folder it doesn't hold.)
    cache.setMeta('INBOX', { pending: undefined })
    cache.setQueue([{ kind: 'flag', path: 'Papierkorb', uidValidity: '1', uids: [1], add: ['\\Seen'], remove: [] }])
    server.fail('setFlags', new Error('NO read-only'), 2)
    sync.flag('INBOX', [1], ['\\Flagged'], [])
    await vi.waitFor(() => expect(cache.queued()).toEqual([]))
    await vi.waitFor(() => expect(cache.folder('INBOX')!.items.get(1)!.flags).toEqual([]))
  })

  it('syncs two folders that change in the same moment', async () => {
    const { sync } = make()
    await sync.connect()
    await sync.syncFolder('Archiv')
    server.deliver('INBOX', { subject: 'Neu' })
    server.deliver('Archiv', { subject: 'Abgelegt' })
    server.session!.change('INBOX')
    server.session!.change('Archiv')
    await vi.waitFor(() => expect([subjects('INBOX'), subjects('Archiv')]).toEqual([['Neu'], ['Abgelegt']]))
  })

  it('after sleep: a connection that no longer answers is given up at once, and mail comes over a new one', async () => {
    const { sync, status } = make()
    await sync.connect()
    vi.useFakeTimers()
    const dead = server.session!
    server.gate('ping')
    server.deliver('INBOX', { subject: 'Über Nacht' })
    sync.resume()
    await vi.advanceTimersByTimeAsync(ALIVE_MS)
    expect(dead.closed).toBe(true)
    await vi.waitFor(() => expect(status.at(-1)).toMatchObject({ state: 'online' }))
    expect(server.session).not.toBe(dead)
    await vi.waitFor(() => expect(subjects('INBOX')).toEqual(['Über Nacht']))
  })

  it('stopped while a new connection reads its folders: the connection is let go', async () => {
    const { sync } = make()
    const release = server.gate('watch')
    const connecting = sync.connect()
    await vi.waitFor(() => expect(server.log.at(-1)).toBe('watch INBOX'))
    await sync.stop()
    release()
    await connecting
    expect(sync.online).toBe(false)
    expect(server.session).toBeUndefined()
  })

  it('gives mail that came later its preview too, also while previews load; a refused body is not asked for again', async () => {
    const { sync } = make()
    await sync.connect()
    const preview = (uid: number) => cache.folder('INBOX')!.items.get(uid)?.preview
    server.deliver('INBOX', { subject: 'Eins' }, rawMail({ text: 'eins' }))
    const release = server.gate('source')
    await sync.syncNow('INBOX')
    await vi.waitFor(() => expect(server.log).toContain('source INBOX 1'))
    // The second one's sync waits behind the first one's body on the one connection.
    server.deliver('INBOX', { subject: 'Zwei' }, rawMail({ text: 'zwei' }))
    server.deliver('INBOX', { subject: 'Leer' })
    const syncing = sync.syncNow('INBOX')
    void sync.prefetch()
    release()
    await syncing
    await vi.waitFor(() => expect([preview(1), preview(2)]).toEqual(['eins', 'zwei']))
    expect(server.log.filter((l) => l === 'source INBOX 1')).toHaveLength(1)
  })

  it('a message moved away while it comes in is no news', async () => {
    const { sync, news } = make()
    await sync.connect()
    server.deliver('INBOX', { subject: 'Kurz da' })
    const release = server.gate('envelopes')
    server.session!.change('INBOX')
    await vi.waitFor(() => expect(server.log.at(-1)).toMatch(/^envelopes INBOX/))
    sync.move('INBOX', [1], 'Archiv')
    release()
    await vi.waitFor(() => expect(server.folder('Archiv').messages.size).toBe(1))
    expect(news).toEqual([])
  })

  it('a wake while the connection just closes starts a new one, once', async () => {
    const { sync } = make()
    await sync.connect()
    vi.useFakeTimers()
    server.fail('ping', refused('read ECONNRESET'))
    sync.resume()
    await vi.advanceTimersByTimeAsync(ALIVE_MS * 2)
    expect(server.sessions).toHaveLength(1)
  })

  it('puts a copy into a folder once: one that is there already stays the only one', async () => {
    const { sync } = make()
    await sync.connect()
    const raw = Buffer.from('Message-ID: <x@example.com>\r\n\r\nHallo')
    expect(await sync.append('Sent', raw, ['\\Seen'], '<x@example.com>', true)).toMatchObject({ uid: 1 })
    expect(await sync.append('Sent', raw, ['\\Seen'], '<x@example.com>', true)).toMatchObject({ uid: 1 })
    expect(server.folder('Sent').messages.size).toBe(1)
  })

  it('stops: no session, no timers, the cache written', async () => {
    const { sync } = make()
    await sync.connect()
    const session = server.session!
    const flush = vi.spyOn(cache, 'flush')
    await sync.stop()
    expect(session.closed).toBe(true)
    expect(sync.online).toBe(false)
    expect(flush).toHaveBeenCalled()
    await sync.connect()
    sync.resume()
    expect(server.sessions).toHaveLength(1)
    // Stopped before it ever connected: nothing to close.
    await make().sync.stop()
  })
})
