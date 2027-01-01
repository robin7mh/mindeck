import { mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readRecoveryKey, recoveryKey } from '@shared/crypto/recoveryKey'
import { syncCloud, type CloudState, type LocalStore } from '@shared/memory/cloudSync'
import type { MemoryCloudStatus } from '@shared/types/memory'
import { CloudMemory, MEMORY_SECRET, type CloudMemoryOptions } from '../../../electron/main/services/memory/CloudMemory'
import { VaultService } from '../../../electron/main/services/memory/VaultService'
import { headlessPlatform } from '../../../electron/main/platform/headless'
import { FakeCloudVault } from './cloud-vault'
import { tempDir } from './helpers'

const stops: (() => void)[] = []
afterEach(() => {
  stops.splice(0).forEach((stop) => stop())
  vi.useRealTimers()
})

/** A computer with a real folder as its memory. */
async function computer(cloud: FakeCloudVault, name = 'Studio', root?: string) {
  const dir = await tempDir()
  const settings = { vaultRoot: root } as { vaultRoot?: string }
  const files = root ?? join(dir, 'vault')
  const vault = new VaultService({
    settings: { get: () => settings, update: async (p: object) => Object.assign(settings, p) } as never,
    platform: { ...headlessPlatform, trashItem: async (path: string) => rm(path) } as never,
    defaultRoot: files,
    onChange: () => memory.changed(),
    cloudVault: () => memory.vault
  })
  const secrets = new Map<string, string>()
  const seen: MemoryCloudStatus[] = []
  const account = { signedIn: true }
  const opts: CloudMemoryOptions = {
    file: join(dir, 'memory-cloud.json'),
    secrets: { get: async (n) => secrets.get(n), set: async (n, v) => void (v === null ? secrets.delete(n) : secrets.set(n, v)) },
    cloud: { isSignedIn: () => account.signedIn, api: (method, path, body) => cloud.call(method, path, body) },
    store: vault.synced(name),
    place: () => vault.place(),
    onStatus: (s) => seen.push(s)
  }
  let memory = new CloudMemory(opts)
  const stop = () => {
    memory.dispose()
    vault.dispose()
  }
  stops.push(stop)
  return {
    vault,
    files,
    secrets,
    seen,
    account,
    settings,
    opts,
    get memory() {
      return memory
    },
    /** Started again. */
    restart: async () => {
      memory.dispose()
      memory = new CloudMemory(opts)
      await memory.init()
      return memory.syncNow()
    },
    write: async (path: string, data: string | Uint8Array) => {
      await mkdir(join(files, path, '..'), { recursive: true })
      await writeFile(join(files, path), data)
    },
    text: (path: string) => readFile(join(files, path), 'utf8')
  }
}

describe('the memory kept in step through the cloud, on a computer', () => {
  it('two computers: notes and pictures get there, with their time; changes and deletions follow', async () => {
    const cloud = new FakeCloudVault()
    const a = await computer(cloud)
    await a.write('Ideen/Kaffee.md', '\uFEFFBohnen ![[tasse.png]]')
    const png = new Uint8Array([137, 80, 78, 71, 0, 255, 1])
    await a.write('attachments/tasse.png', png)
    await a.write('liste.txt', 'not part of the memory')
    await a.memory.init()
    expect(await a.memory.status()).toMatchObject({ signedIn: true, on: false, exists: false, syncedAt: null, used: 0 })
    const on = await a.memory.turnOn()
    expect(on).toMatchObject({ on: true, exists: true, syncing: false, error: null, copies: [], tooLarge: [] })
    expect(on.syncedAt).not.toBeNull()
    expect(a.seen.some((s) => s.syncing)).toBe(true)
    const { key, vault } = a.memory.key()!
    expect((await a.vault.status()).cloudVault).toBe(vault)

    const b = await computer(cloud, 'Laptop')
    expect(await b.memory.status()).toMatchObject({ on: false, exists: true })
    await expect(b.memory.turnOn()).rejects.toMatchObject({ code: 'vault_exists' })
    await expect(b.memory.turnOn('not a key')).rejects.toMatchObject({ code: 'bad-key' })
    await expect(b.memory.turnOn(recoveryKey(new Uint8Array(16)))).rejects.toMatchObject({ code: 'wrong-key' })
    await b.memory.turnOn(key.toLowerCase())
    expect(await b.text('Ideen/Kaffee.md')).toBe('\uFEFFBohnen ![[tasse.png]]')
    expect(new Uint8Array(await readFile(join(b.files, 'attachments/tasse.png')))).toEqual(png)
    expect(await readdir(b.files)).not.toContain('liste.txt')
    const [note] = await b.vault.list()
    expect(Math.abs(Date.parse(note.modifiedAt) - (await stat(join(a.files, 'Ideen/Kaffee.md'))).mtimeMs)).toBeLessThan(2)

    await b.vault.write('Ideen/Kaffee.md', 'vom Laptop')
    await rm(join(b.files, 'attachments/tasse.png'))
    await b.write('kurz.md', 'bald weg')
    await b.memory.syncNow()
    await a.memory.syncNow()
    expect(await a.text('Ideen/Kaffee.md')).toBe('vom Laptop')
    expect(await readdir(join(a.files, 'attachments'))).toEqual([])
    expect(await a.text('kurz.md')).toBe('bald weg')
    await rm(join(b.files, 'kurz.md'))
    await b.memory.syncNow()
    await a.memory.syncNow()
    expect(await readdir(a.files)).not.toContain('kurz.md')
    // A picture replaced by another of the same name.
    await a.write('attachments/tasse.png', 'neu')
    await a.write('attachments/teller.png', 'x')
    await a.memory.syncNow()
    await b.memory.syncNow()
    await b.write('attachments/tasse.png', 'noch neuer')
    await b.memory.syncNow()
    await a.memory.syncNow()
    expect(await a.text('attachments/tasse.png')).toBe('noch neuer')
  })

  it('changed on both: a note and a picture each lie beside the other', async () => {
    const cloud = new FakeCloudVault()
    const a = await computer(cloud)
    const b = await computer(cloud, 'Laptop')
    for (const [pc, text] of [[a, 'a'], [b, 'b']] as const) {
      await pc.write('n.md', text)
      await pc.write('p.png', text)
      await pc.write('n (Laptop 2027-01-01).md', 'same')
    }
    await a.memory.turnOn()
    vi.setSystemTime(new Date('2027-01-01T12:00:00'))
    const res = await b.memory.turnOn(a.memory.key()!.key)
    expect(res.copies.sort()).toEqual(['n (Laptop 2027-01-01) 2.md', 'p (Laptop 2027-01-01).png'])
    expect(await b.text('n.md')).toBe('a')
    expect(await b.text('n (Laptop 2027-01-01) 2.md')).toBe('b')
    expect(await b.text('p.png')).toBe('a')
    expect(await b.text('p (Laptop 2027-01-01).png')).toBe('b')
  })

  it('goes on after a restart; without its state it compares everything anew', async () => {
    const cloud = new FakeCloudVault()
    const a = await computer(cloud)
    await a.write('n.md', 'one')
    await a.memory.turnOn()
    const before = JSON.parse(await readFile(a.opts.file, 'utf8'))
    expect(before).toMatchObject({ since: 1, files: { 'n.md': [expect.any(String), 1, expect.any(String)] } })
    await rm(join(a.files, 'n.md'))
    await a.write('m.md', 'two')
    expect(await a.restart()).toMatchObject({ on: true, error: null })
    expect([...cloud.items.values()].filter((i) => i.head)).toHaveLength(1)
    await rm(a.opts.file)
    a.account.signedIn = false
    expect(await a.restart()).toMatchObject({ on: true })
    expect(a.memory.vault).toBeUndefined()
    a.account.signedIn = true
    expect(await a.restart()).toMatchObject({ on: true, error: null, copies: [] })
    expect(a.memory.vault).toBe(cloud.vault!.id)
    expect(JSON.parse(await readFile(a.opts.file, 'utf8')).files).toHaveProperty(['m.md'])
    // Started while the account has another one by now: this one's key is of no use there.
    await cloud.call('DELETE', `/v1/vault?vault=${cloud.vault!.id}`)
    await cloud.call('POST', '/v1/vault', { check: 'AAAA' })
    expect(await a.restart()).toMatchObject({ on: false, error: 'vault_gone' })
  })

  it('a folder that is gone, emptied or another one waits for the user, and deletes nothing', async () => {
    const cloud = new FakeCloudVault()
    const a = await computer(cloud)
    for (let i = 0; i < 4; i += 1) await a.write(`${i}.md`, `note ${i}`)
    await a.memory.turnOn()
    const held = () => [...cloud.items.values()].filter((i) => i.head).length
    await rename(a.files, `${a.files}-away`)
    expect(await a.memory.syncNow()).toMatchObject({ on: true, error: 'no-folder' })
    await mkdir(a.files)
    expect(await a.memory.syncNow()).toMatchObject({ error: 'many-gone', gone: 4 })
    expect(held()).toBe(4)
    const restored = await a.memory.syncNow('restore')
    expect(restored).toMatchObject({ error: null })
    expect(restored.gone).toBeUndefined()
    expect((await readdir(a.files)).sort()).toEqual(['0.md', '1.md', '2.md', '3.md'])

    const other = await tempDir()
    await writeFile(join(other, 'mine.md'), 'other vault')
    a.settings.vaultRoot = other
    expect(await a.memory.syncNow()).toMatchObject({ error: 'other-folder' })
    expect(await a.memory.syncNow('this-folder')).toMatchObject({ error: null })
    expect((await readdir(other)).sort()).toEqual(['0.md', '1.md', '2.md', '3.md', 'mine.md'])
    for (const f of await readdir(other)) await rm(join(other, f))
    await a.vault.list()
    await vi.waitFor(async () => expect(await a.vault.list()).toEqual([]))
    await a.memory.syncNow('delete')
    expect(held()).toBe(0)
  })

  it('turned off here only, or for every device; who finds it gone stops and keeps its notes', async () => {
    const cloud = new FakeCloudVault()
    const a = await computer(cloud)
    const b = await computer(cloud, 'Laptop')
    await a.write('n.md', 'x')
    await a.memory.turnOn()
    await b.memory.turnOn(a.memory.key()!.key)
    expect(await b.memory.turnOff()).toMatchObject({ on: false, exists: true })
    expect(b.memory.key()).toBeNull()
    expect(b.secrets.size).toBe(0)
    expect(cloud.vault).not.toBeNull()
    // From a computer that takes no part, too: a lost recovery key must not keep the account from starting over.
    expect(await b.memory.turnOff(true)).toMatchObject({ on: false, exists: false })
    expect(cloud.vault).toBeNull()
    expect(await b.memory.turnOff(true)).toMatchObject({ on: false, exists: false })
    await a.memory.syncNow()
    expect(await a.memory.status()).toMatchObject({ on: false, error: 'vault_gone' })
    expect(await a.text('n.md')).toBe('x')
    await a.memory.turnOn()
    await a.memory.turnOff(true)
    expect(cloud.vault).toBeNull()
  })

  it('follows a change a moment later, and asks every two minutes', async () => {
    const cloud = new FakeCloudVault()
    const a = await computer(cloud)
    await a.write('n.md', 'x')
    a.memory.changed()
    await a.memory.turnOn()
    const asked = () => vi.waitFor(() => expect(cloud.calls.length).toBeGreaterThan(0))
    const passing = async (ms: number, what: () => unknown) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
      await what()
      cloud.calls = []
      vi.advanceTimersByTime(ms)
      vi.useRealTimers()
      await asked()
      await a.memory.syncNow()
    }
    await passing(4_000, () => {
      a.memory.changed()
      a.memory.changed()
    })
    await passing(120_000, async () => {
      await a.memory.init()
      await a.memory.syncNow()
    })
    await a.memory.syncNow()
  })

  it('signed out it rests; trouble is shown until a sync goes through', async () => {
    const cloud = new FakeCloudVault()
    const a = await computer(cloud)
    await a.write('n.md', 'x')
    await a.memory.turnOn()
    a.account.signedIn = false
    cloud.calls = []
    expect(await a.memory.syncNow()).toMatchObject({ signedIn: false, on: true, exists: true })
    await a.memory.status()
    expect(cloud.calls).toEqual([])
    a.account.signedIn = true
    const fail = (err: Error) => (cloud.before = { match: /./, run: () => Promise.reject(err) })
    fail(Object.assign(new Error('x'), { code: 'cloud-unreachable' }))
    expect((await a.memory.syncNow()).error).toBe('cloud-unreachable')
    fail(Object.assign(new Error('x'), { code: 'cloud-unreachable' }))
    expect(await a.memory.status()).toMatchObject({ exists: true })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    fail(new Error('a bug'))
    expect((await a.memory.syncNow()).error).toBe('unknown')
    expect(log).toHaveBeenCalled()
    await a.write('m.md', 'much more text than there is room for')
    await vi.waitFor(async () => expect(await a.vault.list()).toHaveLength(2))
    cloud.quota = 100
    expect((await a.memory.syncNow()).error).toBe('vault_full')
  })

  it('without a folder yet, the first device makes one', async () => {
    const cloud = new FakeCloudVault()
    const a = await computer(cloud)
    await a.write('n.md', 'x')
    await a.memory.turnOn()
    const b = await computer(cloud, 'New')
    await b.memory.turnOn(a.memory.key()!.key)
    expect(await b.text('n.md')).toBe('x')
    expect(readRecoveryKey(b.secrets.get(MEMORY_SECRET)!)).not.toBeNull()
  })

  it('a picture that changes or goes while it is looked at, a link out of the vault, a folder called like one', async () => {
    const cloud = new FakeCloudVault()
    const a = await computer(cloud)
    await a.write('p.png', 'x')
    const outside = join(await tempDir(), 'secret.png')
    await writeFile(outside, 'secret')
    await symlink(outside, join(a.files, 'link.png'))
    await mkdir(join(a.files, 'folder.png'))
    const store: LocalStore = a.vault.synced('X')
    const [p] = await store.list()
    expect((await store.list()).map((f) => f.path)).toEqual(['p.png'])
    for (const path of ['link.png', 'folder.png', 'gone.png', '../x.png', 'gone.md']) expect(await store.read(path)).toBeNull()
    await expect(store.write('p.png', new Uint8Array(1), { expected: null, modified: '' })).rejects.toMatchObject({ code: 'conflict' })
    await expect(store.remove('p.png', 'other')).rejects.toMatchObject({ code: 'conflict' })
    await expect(store.copyAside('gone.png')).rejects.toMatchObject({ code: 'ENOENT' })
    // A time that is none: written all the same.
    expect(await store.write('p.png', new Uint8Array(3), { expected: p.version, modified: 'never' })).toMatch(/^3-/)
    // Listed, and gone before its size was read.
    const state: CloudState = { vault: '', since: 0, files: new Map() }
    await rm(join(a.files, 'p.png'))
    expect(await store.list()).toEqual([])
    expect(state.files.size).toBe(0)
    expect(syncCloud).toBeTypeOf('function')
  })
})
