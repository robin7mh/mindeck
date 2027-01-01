// The shared mail core by itself, as a phone without a computer runs it: its files anywhere (here: in memory),
// a password account, no notifications, no "Sign in with …".
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { folderKey, MailCache } from '@shared/mail/cache'
import { DraftStore } from '@shared/mail/drafts'
import { MailCore } from '@shared/mail/MailCore'
import type { MailFiles } from '@shared/mail/files'
import type { MailServer } from '@shared/types/mail'
import { buildMime } from '../../../../electron/main/services/mail/build'
import { diskFiles } from '../../../../electron/main/services/mail/files'
import { parseMessage } from '../../../../electron/main/services/mail/parse'
import { FakeMailServer } from './fakeServer'
import { rawMail } from './fixtures'

/** MailFiles in memory. */
function memoryFiles(all = new Map<string, Uint8Array>(), root = ''): MailFiles {
  const at = (path: string) => root + path
  return {
    read: async (path) => all.get(at(path)) ?? null,
    readJson: async <T,>(path: string) => (all.has(at(path)) ? (JSON.parse(new TextDecoder().decode(all.get(at(path)))) as T) : undefined),
    write: async (path, data) => void all.set(at(path), typeof data === 'string' ? new TextEncoder().encode(data) : data),
    remove: async (path) => {
      for (const key of [...all.keys()]) if (key === at(path) || key.startsWith(path ? `${at(path)}/` : root)) all.delete(key)
    },
    list: async (path) => {
      const dir = path ? `${at(path)}/` : root
      return [...new Set([...all.keys()].filter((k) => k.startsWith(dir)).map((k) => k.slice(dir.length).split('/')[0]))]
    },
    has: async (path) => all.has(at(path)),
    within: (path) => memoryFiles(all, `${at(path)}/`)
  }
}

const imap: MailServer = { host: 'imap.example.com', port: 993, security: 'tls' }
const smtp: MailServer = { host: 'smtp.example.com', port: 465, security: 'tls' }

it('runs on any files: an account added, its mail read, answered and kept over a restart, then gone without a trace', async () => {
  const server = new FakeMailServer([{ path: 'INBOX', role: 'inbox' }, { path: 'Sent', role: 'sent' }])
  server.deliver('INBOX', { subject: 'Angebot' }, rawMail({ subject: 'Angebot', text: 'Passt das?' }))
  const files = new Map<string, Uint8Array>()
  const secrets = new Map<string, string>()
  const make = () =>
    new MailCore({
      platform: { files: memoryFiles(files), uuid: randomUUID, parse: parseMessage, build: buildMime, typeOf: () => 'application/octet-stream' },
      secrets: { get: async (k) => secrets.get(k), set: async (k, v) => void (v === null ? secrets.delete(k) : secrets.set(k, v)) },
      publish: vi.fn(),
      transport: server.transport(),
      discover: async (email) => ({ email, username: email, imap, smtp, source: 'guess' }),
      undoMs: 0
    })
  const mail = make()
  await mail.init()
  const account = await mail.addAccount({ email: 'max@example.com', password: 'pw' })
  await vi.waitFor(async () => expect((await mail.list({ accountId: account.id })).items).toHaveLength(1))
  const [item] = (await mail.list({ accountId: 'all' })).items
  expect((await mail.message(item.id)).text).toContain('Passt das?')
  // Mail that comes while it runs: nothing to tell anyone here.
  server.deliver('INBOX', { subject: 'Neu' }, rawMail({ subject: 'Neu' }))
  await mail.syncNow(account.id)
  const draft = await mail.compose({ reply: { id: item.id, kind: 'reply' } })
  await mail.send({ id: draft.id, to: [{ address: 'lena@example.org' }], text: 'Ja' })
  await vi.waitFor(() => expect(server.sent).toHaveLength(1))
  await mail.updateAccount({ id: account.id, password: 'pw' })
  await mail.dispose()

  const again = make()
  await again.init()
  expect(again.accounts().map((a) => a.email)).toEqual(['max@example.com'])
  expect((await again.list({ accountId: account.id })).items.length).toBeGreaterThan(0)
  await again.removeAccount(account.id)
  expect([...secrets.keys()]).toEqual([])
  expect([...files.keys()].filter((k) => k.startsWith(account.id))).toEqual([])
  await again.dispose()
})

it('files on the disk: one that can’t be read throws, one that isn’t there is none; a draft’s attachment that went says so', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mindeck-mail-files-'))
  const files = diskFiles(dir)
  expect([await files.read('a/b'), await files.has('a/b'), await files.list('a')]).toEqual([null, false, []])
  await files.write('a/b', 'x')
  expect([await files.has('a/b'), await files.list('a')]).toEqual([true, ['b']])
  await expect(files.read('a')).rejects.toMatchObject({ code: 'EISDIR' })
  await symlink(join(dir, 'loop'), join(dir, 'loop'))
  await expect(files.read('loop')).rejects.toMatchObject({ code: 'ELOOP' })
  await expect(new DraftStore(files.within('drafts'), randomUUID).file('x', 'y')).rejects.toMatchObject({ code: 'mail-file' })
  await rm(dir, { recursive: true })
})

it('files that can’t be read right now: the cache and the drafts start without them', async () => {
  const broken: MailFiles = { ...memoryFiles(), read: () => Promise.reject(new Error('EIO')), readJson: () => Promise.reject(new Error('EIO')), list: async () => ['x', randomUUID()] }
  const cache = new MailCache(broken)
  await cache.load()
  expect([cache.folderList(), cache.queued(), await cache.body('INBOX', 1)]).toEqual([[], [], null])
  const drafts = new DraftStore(broken, randomUUID)
  await drafts.load()
  expect(drafts.list()).toEqual([])
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const mail = new MailCore({
    platform: { files: broken, uuid: randomUUID, parse: parseMessage, build: buildMime, typeOf: () => '' },
    secrets: { get: async () => undefined, set: async () => {} },
    publish: vi.fn(),
    transport: new FakeMailServer().transport(),
    discover: vi.fn()
  })
  await mail.init()
  await mail.flush()
  expect([mail.accounts(), mail.rules(), mail.outbox()]).toEqual([[], [], []])
  error.mockRestore()
  warn.mockRestore()
  // Its folder's name is another than the draft says: not taken.
  const files = memoryFiles()
  const id = randomUUID()
  await files.write(`${id}/draft.json`, JSON.stringify({ id: 'other' }))
  const odd = new DraftStore(files, randomUUID)
  await odd.load()
  expect(odd.list()).toEqual([])
  // The folder is known, its messages aren't: they come again with the next sync.
  const half = memoryFiles()
  await half.write(`folders/${folderKey('INBOX')}/meta.json`, JSON.stringify({ path: 'INBOX', uidValidity: '1', exists: 1, since: 0 }))
  const again = new MailCache({ ...half, read: () => Promise.reject(new Error('EIO')) })
  await again.load()
  expect(again.folder('INBOX')?.items.size).toBe(0)
})
