import { randomUUID } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MailContacts } from '@shared/mail/contacts'
import { DraftStore, type StoredDraft } from '@shared/mail/drafts'
import { diskFiles } from '../../../../electron/main/services/mail/files'

const draft = (id: string, extra: Partial<StoredDraft> = {}): StoredDraft => ({
  id,
  accountId: 'a1',
  kind: 'new',
  to: [],
  cc: [],
  bcc: [],
  subject: 'Hallo',
  text: '',
  attachments: [],
  references: [],
  saved: 1,
  onServer: false,
  ...extra
})

describe('DraftStore', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mindeck-drafts-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('keeps drafts and their files (0600 in 0700), loads them again, drops files no longer listed', async () => {
    const store = new DraftStore(diskFiles(join(dir, 'drafts')), randomUUID)
    await store.load()
    const id = store.newId()
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    await store.save(draft(id))
    const a = await store.addFile(id, 'a.txt', 'text/plain', Buffer.from('eins'))
    const b = await store.addFile(id, 'b.txt', 'text/plain', Buffer.from('zwei'))
    expect(a).toMatchObject({ filename: 'a.txt', contentType: 'text/plain', size: 4 })
    await store.save({ ...store.get(id)!, attachments: [a, b] })
    expect((await stat(join(dir, 'drafts', id))).mode & 0o777).toBe(0o700)
    expect((await stat(join(dir, 'drafts', id, 'draft.json'))).mode & 0o777).toBe(0o600)
    expect((await stat(join(dir, 'drafts', id, 'files', a.id))).mode & 0o777).toBe(0o600)
    expect((await store.file(id, b.id)).toString()).toBe('zwei')

    const again = new DraftStore(diskFiles(join(dir, 'drafts')), randomUUID)
    await again.load()
    expect(again.list().map((d) => d.attachments.length)).toEqual([2])
    const kept = { ...again.get(id)!, attachments: [b] }
    await again.save(kept)
    await again.prune(kept)
    expect(await readdir(join(dir, 'drafts', id, 'files'))).toEqual([b.id])
    await again.remove(id)
    expect(again.get(id)).toBeUndefined()
    expect(await readdir(join(dir, 'drafts'))).toEqual([])
    // A draft without its folder of files: nothing to prune.
    await again.prune(draft(store.newId()))
  })

  it('leaves alone what isn’t a draft: other names, damaged files, a draft under another id', async () => {
    const root = join(dir, 'drafts')
    const good = '11111111-1111-1111-1111-111111111111'
    const broken = '22222222-2222-2222-2222-222222222222'
    const moved = '33333333-3333-3333-3333-333333333333'
    for (const id of [good, broken, moved, 'notes']) await mkdir(join(root, id), { recursive: true })
    await writeFile(join(root, good, 'draft.json'), JSON.stringify(draft(good)))
    await writeFile(join(root, broken, 'draft.json'), '{')
    await writeFile(join(root, moved, 'draft.json'), JSON.stringify(draft(good)))
    await writeFile(join(root, 'notes', 'draft.json'), JSON.stringify(draft('notes')))
    const store = new DraftStore(diskFiles(root), randomUUID)
    await store.load()
    expect(store.list().map((d) => d.id)).toEqual([good])
  })
})

describe('MailContacts', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mindeck-contacts-'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    await chmod(join(dir, 'contacts.json'), 0o600).catch(() => {})
    await rm(dir, { recursive: true, force: true })
  })

  const own = (a: string) => a === 'max@example.com'

  it('people written to first (by how often), then the ones mail came from (by how often, then how new); never oneself or machines', async () => {
    const file = join(dir, 'contacts.json')
    const contacts = new MailContacts(diskFiles(dir))
    await contacts.load()
    await contacts.record([{ name: 'Lena Berger', address: 'lena@example.org' }, { address: 'anna@example.org' }], 10)
    await contacts.record([{ address: 'Lena@example.org' }], 20)
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    const seen = [
      { address: 'shop@example.net', name: 'Shop', date: 5 },
      { address: 'shop@example.net', date: 6 },
      { address: 'news@example.net', date: 9 },
      { address: 'anna@example.org', name: 'Anna Muster', date: 30 },
      { address: 'noreply@example.net', date: 40 },
      { address: 'no-reply+x@example.net', date: 40 },
      { address: 'notifications@example.net', date: 40 },
      { address: 'max@example.com', date: 50 }
    ]
    expect(contacts.suggest('', seen, own)).toEqual([
      { name: 'Lena Berger', address: 'lena@example.org' },
      { name: 'Anna Muster', address: 'anna@example.org' },
      { name: 'Shop', address: 'shop@example.net' },
      { address: 'news@example.net' }
    ])
    expect(contacts.suggest(' MUSTER ', seen, own)).toEqual([{ name: 'Anna Muster', address: 'anna@example.org' }])
    expect(contacts.suggest('example.net', seen, own, 1)).toEqual([{ name: 'Shop', address: 'shop@example.net' }])

    // Kept: loaded again as they were.
    const again = new MailContacts(diskFiles(dir))
    await again.load()
    expect(again.suggest('', [], own)).toEqual([{ name: 'Lena Berger', address: 'lena@example.org' }, { address: 'anna@example.org' }])
    expect(JSON.parse(await readFile(file, 'utf8')).written).toHaveLength(2)
  })

  it('a damaged file starts empty; one that can’t be read right now is never written over', async () => {
    const file = join(dir, 'contacts.json')
    await writeFile(file, JSON.stringify({ written: [{ address: 'a@example.org', count: 1, last: 1 }, { address: 5 }, null] }))
    const contacts = new MailContacts(diskFiles(dir))
    await contacts.load()
    expect(contacts.suggest('', [], own)).toEqual([{ address: 'a@example.org' }])

    await writeFile(file, JSON.stringify({ written: 'kaputt' }))
    const odd = new MailContacts(diskFiles(dir))
    await odd.load()
    expect(odd.suggest('', [], own)).toEqual([])

    await writeFile(file, JSON.stringify({ written: [{ address: 'keep@example.org', count: 3, last: 1 }] }))
    await chmod(file, 0o000)
    const locked = new MailContacts(diskFiles(dir))
    await locked.load()
    await locked.record([{ address: 'new@example.org' }], 2)
    await chmod(file, 0o600)
    expect(JSON.parse(await readFile(file, 'utf8')).written).toEqual([{ address: 'keep@example.org', count: 3, last: 1 }])
    // Readable again: the next record loads it first and keeps what was there.
    await locked.record([{ address: 'new@example.org' }], 3)
    expect(locked.suggest('', [], own).map((c) => c.address)).toEqual(['keep@example.org', 'new@example.org'])
  })

  it('a draft thrown away while it is being saved stays away — also after a restart', async () => {
    for (let i = 0; i < 20; i++) {
      const store = new DraftStore(diskFiles(join(dir, 'race')), randomUUID)
      await store.load()
      const draft = { id: store.newId(), text: 'x'.repeat(50_000), attachments: [], references: [] } as unknown as StoredDraft
      const saves = [store.save(draft), store.addFile(draft.id, 'a.txt', 'text/plain', Buffer.from('a')), store.save({ ...draft, text: 'y' })]
      const gone = store.remove(draft.id)
      await Promise.all([...saves, gone])
      const again = new DraftStore(diskFiles(join(dir, 'race')), randomUUID)
      await again.load()
      expect(again.list()).toEqual([])
      expect(await readdir(join(dir, 'race'))).toEqual([])
    }
  })
})
