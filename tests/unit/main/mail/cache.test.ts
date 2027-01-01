import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MailCache, folderKey, type CachedEnvelope } from '@shared/mail/cache'
import type { RemoteFolder } from '@shared/mail/types'
import { diskFiles } from '../../../../electron/main/services/mail/files'

const env = (uid: number, over: Partial<CachedEnvelope> = {}): CachedEnvelope => ({
  uid,
  references: [],
  to: [],
  cc: [],
  subject: `m${uid}`,
  date: uid,
  flags: [],
  size: 1,
  attachments: false,
  preview: '',
  ...over
})
const folder = (path: string): RemoteFolder => ({ path, name: path, delimiter: '/', selectable: true, unread: 0, total: 0 })

describe('MailCache', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mindeck-mail-cache-'))
  })
  afterEach(async () => {
    vi.useRealTimers()
    await rm(dir, { recursive: true, force: true })
  })

  it('keeps folders, envelopes, flags, previews and the queue on disk — and loads them again', async () => {
    const cache = new MailCache(diskFiles(join(dir, 'acc')))
    await cache.load()
    expect(cache.folderList()).toEqual([])
    expect(cache.queued()).toEqual([])
    cache.setFolderList([folder('INBOX'), folder('[Gmail]/Gesendet')])
    const inbox = cache.reset('INBOX', '7', 100)
    expect(inbox.meta).toEqual({ path: 'INBOX', uidValidity: '7', exists: 0, since: 100 })
    expect(cache.version('INBOX')).toBe(1)
    cache.put('INBOX', [env(2), env(1, { preview: 'Hallo' })])
    // A sync's envelope has no preview: the one read before stays.
    cache.put('INBOX', [env(1)])
    expect(cache.folder('INBOX')?.items.get(1)?.preview).toBe('Hallo')
    cache.put('Nirgends', [env(1)])
    cache.setFlags('INBOX', 1, ['\\Seen'])
    const v = cache.version('INBOX')
    cache.setFlags('INBOX', 1, ['\\Seen'])
    cache.setFlags('INBOX', 9, ['\\Seen'])
    expect(cache.version('INBOX')).toBe(v)
    cache.setPreview('INBOX', 2, 'Zweite')
    cache.setPreview('INBOX', 2, 'Zweite')
    cache.setPreview('INBOX', 9, 'x')
    cache.setMeta('INBOX', { exists: 2, modseq: '55' })
    cache.setMeta('Nirgends', { exists: 2 })
    cache.reset('[Gmail]/Gesendet', '1', 0)
    cache.setQueue([{ kind: 'move', path: 'INBOX', uidValidity: '7', uids: [2], to: 'Archiv' }])
    expect(cache.all().map(([p]) => p)).toEqual(['INBOX', '[Gmail]/Gesendet'])
    await cache.flush()

    const key = folderKey('INBOX')
    expect(key).toMatch(/^[0-9a-f]{16}$/)
    expect((await readFile(join(dir, 'acc', 'folders', key, 'envelopes.jsonl'), 'utf8')).split('\n').map((l) => JSON.parse(l).uid)).toEqual([1, 2])
    expect((await stat(join(dir, 'acc', 'folders', key, 'meta.json'))).mode & 0o777).toBe(0o600)
    expect((await stat(join(dir, 'acc', 'folders'))).mode & 0o777).toBe(0o700)

    const again = new MailCache(diskFiles(join(dir, 'acc')))
    await again.load()
    expect(again.folderList().map((f) => f.path)).toEqual(['INBOX', '[Gmail]/Gesendet'])
    expect(again.folder('INBOX')?.meta).toMatchObject({ exists: 2, modseq: '55' })
    expect(again.folder('INBOX')?.items.get(1)).toMatchObject({ flags: ['\\Seen'], preview: 'Hallo' })
    expect(again.folder('INBOX')?.items.get(2)?.preview).toBe('Zweite')
    expect(again.queued()).toEqual([{ kind: 'move', path: 'INBOX', uidValidity: '7', uids: [2], to: 'Archiv' }])
  })

  it('keeps bodies 0600, removes them with their message and with a reset', async () => {
    const cache = new MailCache(diskFiles(join(dir, 'acc')))
    await cache.load()
    cache.reset('INBOX', '7', 0)
    cache.put('INBOX', [env(1), env(2)])
    expect(await cache.body('INBOX', 1)).toBeNull()
    expect(await cache.hasBody('INBOX', 1)).toBe(false)
    await cache.saveBody('INBOX', 1, Buffer.from('raw-1'))
    await cache.saveBody('INBOX', 2, Buffer.from('raw-2'))
    expect(String(await cache.body('INBOX', 1))).toBe('raw-1')
    expect(await cache.hasBody('INBOX', 1)).toBe(true)
    expect((await stat(join(dir, 'acc', 'folders', folderKey('INBOX'), 'bodies', '1.eml'))).mode & 0o777).toBe(0o600)
    const v = cache.version('INBOX')
    cache.remove('INBOX', [])
    cache.remove('Nirgends', [1])
    expect(cache.version('INBOX')).toBe(v)
    cache.remove('INBOX', [1])
    await vi.waitFor(async () => expect(await cache.hasBody('INBOX', 1)).toBe(false))
    expect([...cache.folder('INBOX')!.items.keys()]).toEqual([2])
    cache.reset('INBOX', '8', 0)
    await vi.waitFor(async () => expect(await cache.hasBody('INBOX', 2)).toBe(false))

    // A body saved right after a reset (twice in a row) waits for the old ones to go, and stays.
    await cache.saveBody('INBOX', 3, Buffer.from('alt'))
    cache.reset('INBOX', '9', 0)
    cache.reset('INBOX', '10', 0)
    await cache.saveBody('INBOX', 3, Buffer.from('neu'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(String(await cache.body('INBOX', 3))).toBe('neu')
  })

  it('two resets in a row: a slow first removal does not take a body saved after the second', async () => {
    const files = diskFiles(join(dir, 'slow'))
    let slow = true
    let broken = false
    const cache = new MailCache({ ...files, remove: async (path) => {
      if (slow) {
        slow = false
        await new Promise((resolve) => setTimeout(resolve, 30))
      }
      if (broken) throw new Error('EBUSY')
      await files.remove(path)
    } })
    await cache.load()
    cache.reset('INBOX', '1', 0)
    cache.reset('INBOX', '2', 0)
    await cache.saveBody('INBOX', 3, Buffer.from('neu'))
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(String(await cache.body('INBOX', 3))).toBe('neu')
    // One that fails holds nothing up.
    broken = true
    cache.reset('INBOX', '3', 0)
    await cache.saveBody('INBOX', 4, Buffer.from('vier'))
    expect(String(await cache.body('INBOX', 4))).toBe('vier')
  })

  it('drops folders gone from the server, skips damaged files, and writes a moment later together', async () => {
    const root = join(dir, 'acc')
    const cache = new MailCache(diskFiles(root))
    await cache.load()
    cache.setFolderList([folder('INBOX'), folder('Alt')])
    cache.reset('INBOX', '1', 0)
    cache.reset('Alt', '1', 0)
    cache.put('INBOX', [env(1)])
    await cache.flush()
    cache.setFolderList([folder('INBOX')])
    await vi.waitFor(async () => expect(await readdir(join(root, 'folders'))).toEqual([folderKey('INBOX')]))
    expect(cache.folder('Alt')).toBeUndefined()
    await cache.flush()

    // A cut-off line, a meta.json of another folder, a folder without meta.
    await writeFile(join(root, 'folders', folderKey('INBOX'), 'envelopes.jsonl'), `${JSON.stringify(env(1))}\n{"uid":"x"}\n{"uid":3,`)
    await mkdir(join(root, 'folders', 'deadbeefdeadbeef'), { recursive: true })
    await writeFile(join(root, 'folders', 'deadbeefdeadbeef', 'meta.json'), JSON.stringify({ path: 'INBOX', uidValidity: '1', exists: 0, since: 0 }))
    await mkdir(join(root, 'folders', 'cafecafecafecafe'))
    await writeFile(join(root, 'queue.json'), 'kaputt')
    const loaded = new MailCache(diskFiles(root))
    await loaded.load()
    expect([...loaded.folder('INBOX')!.items.keys()]).toEqual([1])
    expect(loaded.all()).toHaveLength(1)
    expect(loaded.queued()).toEqual([])

    // No envelopes file at all: an empty folder.
    await rm(join(root, 'folders', folderKey('INBOX'), 'envelopes.jsonl'))
    const bare = new MailCache(diskFiles(root))
    await bare.load()
    expect(bare.folder('INBOX')?.items.size).toBe(0)

    vi.useFakeTimers()
    const timed = new MailCache(diskFiles(join(dir, 'timed')))
    await timed.load()
    timed.setQueue([])
    timed.setFolderList([])
    await vi.advanceTimersByTimeAsync(400)
    vi.useRealTimers()
    // The timer's write is under way: a flush waits for it.
    await timed.flush()
    expect(JSON.parse(await readFile(join(dir, 'timed', 'queue.json'), 'utf8'))).toEqual([])
    expect(JSON.parse(await readFile(join(dir, 'timed', 'folders.json'), 'utf8'))).toEqual([])
  })

  it('logs a write that fails, and is gone with its account', async () => {
    const root = join(dir, 'acc')
    const cache = new MailCache(diskFiles(root))
    await cache.load()
    cache.reset('INBOX', '1', 0)
    await cache.flush()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    // A file where the folder's directory belongs: the write fails.
    await rm(join(root, 'folders', folderKey('INBOX')), { recursive: true })
    await writeFile(join(root, 'folders', folderKey('INBOX')), 'x')
    cache.put('INBOX', [env(1)])
    await cache.flush()
    expect(error).toHaveBeenCalledWith('[mail] the cache could not be written:', expect.anything())
    cache.put('INBOX', [env(2)])
    await cache.destroy()
    expect(cache.all()).toEqual([])
    await expect(stat(root)).rejects.toThrow()
    // A folder dropped while the write before was under way: not written.
    const other = new MailCache(diskFiles(join(dir, 'other')))
    await other.load()
    other.reset('X', '1', 0)
    const first = other.flush()
    other.reset('Y', '1', 0)
    const second = other.flush()
    other.setFolderList([])
    await first
    await second
    expect(await readdir(join(dir, 'other', 'folders')).catch(() => [])).toEqual([])
  })
})
