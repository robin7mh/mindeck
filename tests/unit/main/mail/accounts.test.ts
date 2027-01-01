import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MailAccounts, type StoredAccount } from '@shared/mail/accounts'
import { diskFiles } from '../../../../electron/main/services/mail/files'

const account = (id: string, over: Partial<StoredAccount> = {}): StoredAccount => ({
  id,
  name: 'Max',
  email: `${id}@example.com`,
  username: `${id}@example.com`,
  imap: { host: 'imap.example.com', port: 993, security: 'tls' },
  smtp: { host: 'smtp.example.com', port: 465, security: 'tls' },
  added: 1,
  ...over
})

describe('MailAccounts', () => {
  let dir: string
  let file: string
  const store = new Map<string, string>()
  const secrets = { get: vi.fn(async (k: string) => store.get(k)), set: vi.fn(async (k: string, v: string | null) => void (v === null ? store.delete(k) : store.set(k, v))) }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mindeck-mail-accounts-'))
    file = join(dir, 'accounts.json')
    store.clear()
    secrets.get.mockImplementation(async (k: string) => store.get(k))
    secrets.set.mockImplementation(async (k: string, v: string | null) => void (v === null ? store.delete(k) : store.set(k, v)))
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('keeps accounts in a 0600 file and their passwords in the secrets', async () => {
    const accounts = new MailAccounts(diskFiles(dir), secrets)
    await accounts.load()
    expect(accounts.list()).toEqual([])
    await accounts.save(account('a'), 'geheim')
    await accounts.save(account('b'))
    await accounts.save(account('a', { name: 'Arbeit' }))
    expect(accounts.list().map((a) => [a.id, a.name])).toEqual([
      ['a', 'Arbeit'],
      ['b', 'Max']
    ])
    expect(accounts.get('b')?.email).toBe('b@example.com')
    expect(accounts.get('x')).toBeUndefined()
    expect(await accounts.password('a')).toBe('geheim')
    const text = await readFile(file, 'utf8')
    expect(text).not.toContain('geheim')
    expect(JSON.parse(text).version).toBe(1)
    expect((await stat(file)).mode & 0o777).toBe(0o600)

    const again = new MailAccounts(diskFiles(dir), secrets)
    await again.load()
    expect(again.list()).toHaveLength(2)
    await again.remove('a')
    expect(again.list().map((a) => a.id)).toEqual(['b'])
    expect(store.has('mail:a')).toBe(false)
  })

  it('never writes over a file it couldn’t read: a change loads it first', async () => {
    await new MailAccounts(diskFiles(dir), secrets).save(account('a'))
    const later = new MailAccounts(diskFiles(dir), secrets)
    // (a load that failed — EMFILE, say — leaves it unloaded)
    await later.save(account('b'))
    expect(later.list().map((a) => a.id)).toEqual(['a', 'b'])
    const removing = new MailAccounts(diskFiles(dir), secrets)
    await removing.remove('a')
    expect(removing.list().map((a) => a.id)).toEqual(['b'])
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await mkdir(join(dir, 'odd', 'accounts.json'), { recursive: true })
    const dirAsFile = new MailAccounts(diskFiles(join(dir, 'odd')), secrets)
    await expect(dirAsFile.load()).rejects.toThrow()
    await expect(dirAsFile.save(account('c'))).rejects.toThrow()
    error.mockRestore()
  })

  it('starts empty on a damaged file and skips accounts it can’t use', async () => {
    await writeFile(file, '{ nope')
    const broken = new MailAccounts(diskFiles(dir), secrets)
    await broken.load()
    expect(broken.list()).toEqual([])
    await writeFile(file, JSON.stringify({ accounts: 'x' }))
    await broken.load()
    expect(broken.list()).toEqual([])
    await writeFile(file, JSON.stringify({ accounts: [null, { id: 1 }, { id: 'c', email: 'c@example.com' }, account('d')] }))
    await broken.load()
    expect(broken.list().map((a) => a.id)).toEqual(['d'])
  })
})
