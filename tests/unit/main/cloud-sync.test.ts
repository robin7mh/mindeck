import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { fromBase64, fromUtf8, toBase64, toBase64Url, utf8 } from '@shared/crypto/bytes'
import { readRecoveryKey, recoveryKey } from '@shared/crypto/recoveryKey'
import { keyedName, seal, unseal } from '@shared/crypto/seal'
import { createCloudVault, fetchLater, isSynced, joinCloudVault, syncCloud, vaultKeys, type CloudState, type GoneDecision, type LocalStore } from '@shared/memory/cloudSync'
import { textVersion } from '@shared/memory/version'
import { FakeCloudVault } from './cloud-vault'

const random = (n: number) => new Uint8Array(randomBytes(n))
const ITEM_LIMIT = 8 * 1024 * 1024

/** A device with its memory in a Map. */
class Device implements LocalStore {
  files = new Map<string, { text: string; modified: string }>()
  state: CloudState
  saves = 0
  later?: (path: string) => boolean
  /** Runs once, right before a write: an editor saving at that moment. */
  race: (() => void) | null = null

  constructor(
    readonly name: string,
    private readonly cloud: FakeCloudVault,
    readonly secret: Uint8Array
  ) {
    this.state = { vault: cloud.vault!.id, since: 0, files: new Map() }
  }
  put(path: string, text: string) {
    this.files.set(path, { text, modified: '2027-01-01T00:00:00.000Z' })
  }
  text = (path: string) => this.files.get(path)?.text
  texts = () => Object.fromEntries([...this.files].map(([p, f]) => [p, f.text]).sort())
  private check(path: string, expected: string | null) {
    const now = this.files.get(path)
    if ((now ? textVersion(now.text) : null) !== expected) throw Object.assign(new Error('conflict'), { code: 'conflict' })
  }
  list = async () => [...this.files].map(([path, f]) => ({ path, version: textVersion(f.text) }))
  read = async (path: string) => {
    const f = this.files.get(path)
    return f ? { data: utf8(f.text), version: textVersion(f.text), modified: f.modified } : null
  }
  write = async (path: string, data: Uint8Array, { expected, modified }: { expected: string | null; modified: string }) => {
    this.race?.()
    this.race = null
    this.check(path, expected)
    this.files.set(path, { text: fromUtf8(data), modified })
    return textVersion(fromUtf8(data))
  }
  remove = async (path: string, expected: string) => {
    this.race?.()
    this.race = null
    this.check(path, expected)
    this.files.delete(path)
  }
  copyAside = async (path: string) => {
    const copy = path.replace('.md', ` (${this.name}).md`)
    this.put(copy, this.text(path)!)
    return { path: copy, version: textVersion(this.text(path)!) }
  }
  sync = (decided?: GoneDecision) =>
    syncCloud({ store: this, state: this.state, save: () => void (this.saves += 1), secret: this.secret, call: this.cloud.call, random, itemLimit: ITEM_LIMIT, ...(decided ? { decided } : {}) })
}

async function pair() {
  const cloud = new FakeCloudVault()
  const { secret } = await createCloudVault(cloud.call, random)
  return { cloud, secret, mac: new Device('Mac', cloud, secret), phone: new Device('iPhone', cloud, secret) }
}

describe('the recovery key', () => {
  it('comes back from how a person types it, and a wrong letter is noticed', () => {
    for (let i = 0; i < 50; i += 1) {
      const secret = random(16)
      const key = recoveryKey(secret)
      expect(key).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{4}$/)
      expect(readRecoveryKey(` ${key.toLowerCase().replace(/-/g, ' ').replace(/0/g, 'o').replace(/1/g, 'l')} `)).toEqual(secret)
    }
    const key = recoveryKey(new Uint8Array(16))
    expect(readRecoveryKey(key.replace('0', '2'))).toBeNull()
    expect(readRecoveryKey(key.replace('0', 'U'))).toBeNull()
    expect(readRecoveryKey('too short')).toBeNull()
  })
})

describe('sealed things', () => {
  it('open with the key, as what they are, unchanged', () => {
    const key = random(32)
    const sealed = seal(key, utf8('Grüße'), 'note a', random)
    expect(fromUtf8(unseal(key, sealed, 'note a'))).toBe('Grüße')
    expect(() => unseal(random(32), sealed, 'note a')).toThrow()
    expect(() => unseal(key, sealed, 'note b')).toThrow()
    sealed[30]! ^= 1
    expect(() => unseal(key, sealed, 'note a')).toThrow()
  })

  it('base64 is the same as everywhere', () => {
    for (const n of [0, 1, 2, 3, 10_000]) {
      const data = random(n)
      expect(toBase64(data)).toBe(Buffer.from(data).toString('base64'))
      expect(toBase64Url(data)).toBe(Buffer.from(data).toString('base64url'))
      expect(fromBase64(toBase64(data))).toEqual(data)
    }
  })
})

describe('the memory through the cloud', () => {
  it('a note written offline on the phone appears on the Mac, though both were never online together', async () => {
    const { cloud, mac, phone } = await pair()
    phone.put('Ideen/Kaffee.md', 'Im Zug notiert')
    phone.put('liste.txt', 'no note: stays here')
    expect(await phone.sync()).toEqual({ copies: [], changed: false, tooLarge: [], full: false, unreadable: 0 })
    expect(await mac.sync()).toMatchObject({ copies: [], changed: true })
    expect(mac.texts()).toEqual({ 'Ideen/Kaffee.md': 'Im Zug notiert' })
    // What the cloud holds tells nothing about it.
    const held = JSON.stringify([...cloud.items])
    for (const secret of ['Kaffee', 'Ideen', 'notiert', Buffer.from('Im Zug').toString('base64')]) expect(held).not.toContain(secret)
    // And back, changed.
    mac.put('Ideen/Kaffee.md', 'Im Büro ergänzt')
    await mac.sync()
    await phone.sync()
    expect(phone.text('Ideen/Kaffee.md')).toBe('Im Büro ergänzt')
  })

  it('nothing to do costs one question, and my own changes do not come back to me', async () => {
    const { cloud, mac } = await pair()
    for (let i = 0; i < 8; i += 1) mac.put(`n${i}.md`, `text ${i}`)
    await mac.sync()
    cloud.calls = []
    const saves = mac.saves
    expect(await mac.sync()).toMatchObject({ changed: false })
    expect(cloud.calls.map((c) => c.method)).toEqual(['GET'])
    expect(mac.saves).toBe(saves)
    expect(mac.state.since).toBe(8)
  })

  it('both changed the same note: the cloud keeps the name, mine lies beside it, everywhere', async () => {
    const { mac, phone } = await pair()
    mac.put('a.md', 'one')
    await mac.sync()
    await phone.sync()
    mac.put('a.md', 'from the Mac')
    phone.put('a.md', 'from the phone')
    await mac.sync()
    expect((await phone.sync()).copies).toEqual(['a (iPhone).md'])
    await mac.sync()
    expect(mac.texts()).toEqual({ 'a.md': 'from the Mac', 'a (iPhone).md': 'from the phone' })
    expect(phone.texts()).toEqual(mac.texts())
  })

  it('both changed it to the same: nothing to bring together', async () => {
    const { mac, phone } = await pair()
    mac.put('a.md', 'same')
    phone.put('a.md', 'same')
    await mac.sync()
    expect(await phone.sync()).toMatchObject({ copies: [], changed: false })
    expect(phone.state.files.get('a.md')).toMatchObject({ seq: 1 })
  })

  it('deleted here is deleted there; changing beats deleting, whichever side', async () => {
    const { mac, phone } = await pair()
    for (const n of ['a', 'b', 'c', 'd', 'e']) mac.put(`${n}.md`, n)
    await mac.sync()
    await phone.sync()
    mac.files.delete('a.md')
    mac.files.delete('b.md')
    phone.put('b.md', 'still needed')
    mac.put('c.md', 'changed')
    phone.files.delete('c.md')
    await mac.sync()
    expect(await phone.sync()).toMatchObject({ copies: [], changed: true })
    await mac.sync()
    expect(phone.texts()).toEqual({ 'b.md': 'still needed', 'c.md': 'changed', 'd.md': 'd', 'e.md': 'e' })
    expect(mac.texts()).toEqual(phone.texts())
    // One that is gone and was never here says nothing to a third device.
    const ipad = new Device('iPad', (phone as any).cloud, phone.secret)
    await ipad.sync()
    expect(ipad.texts()).toEqual(mac.texts())
    // The name is free again.
    phone.put('a.md', 'new')
    await phone.sync()
    await mac.sync()
    expect(mac.text('a.md')).toBe('new')
  })

  it('deleted on both sides', async () => {
    const { mac, phone } = await pair()
    for (const n of ['a', 'b', 'c']) mac.put(`${n}.md`, n)
    await mac.sync()
    await phone.sync()
    mac.files.delete('a.md')
    phone.files.delete('a.md')
    await mac.sync()
    await phone.sync()
    expect(phone.state.files.has('a.md')).toBe(false)
  })

  it('renamed on one, a folder moved: moved on the other, and no reason to ask', async () => {
    const { mac, phone } = await pair()
    for (let i = 0; i < 6; i += 1) mac.put(`Alt/${i}.md`, `note ${i}`)
    await mac.sync()
    await phone.sync()
    for (const [path, f] of [...mac.files]) {
      mac.files.delete(path)
      mac.files.set(path.replace('Alt/', 'Neu/'), f)
    }
    await mac.sync()
    await phone.sync()
    expect(Object.keys(phone.texts())).toEqual([0, 1, 2, 3, 4, 5].map((i) => `Neu/${i}.md`))
  })

  it('most notes gone here (a folder emptied, a disk not there): asks, then brings them back or deletes them everywhere', async () => {
    const { mac, phone } = await pair()
    for (let i = 0; i < 5; i += 1) mac.put(`${i}.md`, `note ${i}`)
    await mac.sync()
    await phone.sync()
    mac.files.clear()
    await expect(mac.sync()).rejects.toMatchObject({ code: 'many-gone', count: 5 })
    await mac.sync('restore')
    expect(mac.texts()).toEqual(phone.texts())
    mac.files.clear()
    await mac.sync('delete')
    // The one that receives it was not asked to begin with: the other said yes.
    await phone.sync()
    expect(phone.texts()).toEqual({})
  })

  it('another device writes in the same moment: looked at again, nothing lost', async () => {
    const { cloud, mac, phone } = await pair()
    mac.put('a.md', 'one')
    await mac.sync()
    await phone.sync()
    phone.put('a.md', 'phone')
    mac.put('a.md', 'mac')
    cloud.before = { match: /^POST .*changes/, run: async () => void (await mac.sync()) }
    expect((await phone.sync()).copies).toEqual(['a (iPhone).md'])
    expect(phone.texts()).toEqual({ 'a.md': 'mac', 'a (iPhone).md': 'phone' })
  })

  it('an editor saves while a change comes down: compared again with what is there', async () => {
    const { mac, phone } = await pair()
    mac.put('a.md', 'one')
    mac.put('b.md', 'b')
    mac.put('c.md', 'c')
    await mac.sync()
    await phone.sync()
    phone.put('a.md', 'two')
    await phone.sync()
    mac.race = () => mac.put('a.md', 'typed just now')
    expect((await mac.sync()).copies).toEqual(['a (Mac).md'])
    expect(mac.texts()).toMatchObject({ 'a.md': 'two', 'a (Mac).md': 'typed just now' })
    // The same while one is deleted.
    phone.files.delete('b.md')
    await phone.sync()
    mac.race = () => mac.put('b.md', 'typed just now')
    await mac.sync()
    expect(mac.text('b.md')).toBe('typed just now')
    // …and one that is gone when it is compared.
    await phone.sync()
    phone.put('c.md', 'c2')
    await phone.sync()
    const list = mac.list
    mac.list = async () => [...(await list()).filter((f) => f.path !== 'c.md'), { path: 'c.md', version: 'stale' }]
    mac.files.delete('c.md')
    await mac.sync()
    expect(mac.text('c.md')).toBe('c2')
  })

  it('a file that never holds still is given up on, for now', async () => {
    const { mac, phone } = await pair()
    phone.put('a.md', 'x')
    await phone.sync()
    mac.write = async () => {
      throw Object.assign(new Error('conflict'), { code: 'conflict' })
    }
    await expect(mac.sync()).rejects.toMatchObject({ code: 'conflict' })
  })

  it('a state that forgot a file finds it again from the start; a cloud that always conflicts ends', async () => {
    const { cloud, mac } = await pair()
    mac.put('a.md', 'one')
    mac.put('b.md', 'b')
    await mac.sync()
    mac.state.files.delete('a.md')
    mac.put('a.md', 'two')
    await mac.sync()
    expect(mac.texts()).toEqual({ 'a.md': 'one', 'a (Mac).md': 'two', 'b.md': 'b' })
    mac.put('c.md', 'c')
    const call = cloud.call
    ;(cloud as { call: unknown }).call = async (method: string, path: string, body?: any) =>
      method === 'POST' ? { seq: cloud.seq, results: body.changes.map((c: { item: string }) => ({ item: c.item, error: 'conflict' })) } : call(method as 'GET', path, body)
    await expect(mac.sync()).rejects.toMatchObject({ code: 'busy' })
  })

  it('large files are fetched by themselves; one that changes meanwhile comes with its next change', async () => {
    const { cloud, mac, phone } = await pair()
    mac.put('big.md', 'x'.repeat(5000))
    await mac.sync()
    await phone.sync()
    expect(phone.text('big.md')).toHaveLength(5000)
    mac.put('big.md', 'y'.repeat(5000))
    await mac.sync()
    cloud.before = {
      match: /items/,
      run: async () => {
        mac.put('big.md', 'z'.repeat(5000))
        await mac.sync()
      }
    }
    await phone.sync()
    await phone.sync()
    expect(phone.text('big.md')).toBe('z'.repeat(5000))
    // Deleted in that moment.
    mac.put('big.md', 'q'.repeat(5000))
    mac.put('small.md', 's')
    await mac.sync()
    cloud.before = {
      match: /items/,
      run: async () => {
        mac.files.delete('big.md')
        await mac.sync()
      }
    }
    await phone.sync()
    await phone.sync()
    expect(phone.texts()).toEqual({ 'small.md': 's' })
  })

  it('other trouble on the way is no answer: nothing is taken for deleted', async () => {
    const { cloud, mac, phone } = await pair()
    mac.put('big.md', 'x'.repeat(5000))
    await mac.sync()
    cloud.before = {
      match: /items/,
      run: () => {
        throw Object.assign(new Error('network'), { code: 'network' })
      }
    }
    await expect(phone.sync()).rejects.toMatchObject({ code: 'network' })
    await phone.sync()
    expect(phone.text('big.md')).toHaveLength(5000)
  })

  it('hundreds of notes and deletions go up in batches', async () => {
    const { cloud, mac, phone } = await pair()
    cloud.page = 500
    for (let i = 0; i < 450; i += 1) mac.put(`${i}.md`, `note ${i}`)
    await mac.sync()
    expect(cloud.calls.filter((c) => c.method === 'POST' && c.path.includes('changes'))).toHaveLength(3)
    await phone.sync()
    expect(phone.files.size).toBe(450)
    for (let i = 0; i < 210; i += 1) mac.files.delete(`${i}.md`)
    await mac.sync()
    await phone.sync()
    expect(phone.files.size).toBe(240)
  })

  it('a batch stays small enough to send', async () => {
    const { cloud, mac } = await pair()
    for (let i = 0; i < 3; i += 1) mac.put(`${i}.md`, 'x'.repeat(3 * 1024 * 1024))
    await mac.sync()
    expect(cloud.calls.filter((c) => c.method === 'POST' && c.path.includes('changes'))).toHaveLength(3)
  })

  it('too large stays here, and says so; no room in the cloud, too', async () => {
    const { cloud, mac } = await pair()
    mac.put('huge.md', 'x'.repeat(5 * 1024 * 1024 + 1))
    mac.put('huge.png', 'x'.repeat(ITEM_LIMIT))
    mac.put('a.md', 'a')
    expect((await mac.sync()).tooLarge).toEqual(['huge.md', 'huge.png'])
    mac.put('b.md', 'b'.repeat(1000))
    cloud.quota = 500
    expect(await mac.sync()).toMatchObject({ full: true })
    cloud.quota = Infinity
    expect(await mac.sync()).toMatchObject({ full: false })
    expect(mac.state.files.has('b.md')).toBe(true)
  })

  it('takes nothing a tampering cloud or a strange device puts there', async () => {
    const { cloud, mac, phone, secret } = await pair()
    mac.put('a.md', 'a')
    mac.put('b.md', 'b')
    await mac.sync()
    const keys = vaultKeys(secret)
    const [[itemA, a], [itemB, b]] = [...cloud.items] as [[string, { seq: number; head: string; body: string }], [string, { seq: number; head: string; body: string }]]
    // Contents swapped.
    cloud.items.set(itemA, { ...a, body: b.body })
    cloud.items.set(itemB, { ...b, head: a.head })
    // Sealed with the right key, but out of the vault or no note.
    for (const path of ['../../.zshrc', '.obsidian/x.md', 'a/../../b.md', 'run.sh', 'x\\y.md']) {
      const item = keyedName(keys.name, path)
      const head = toBase64(seal(keys.data, utf8(JSON.stringify({ path, hash: 'h', modified: '' })), `head ${item}`, random))
      cloud.items.set(item, { seq: ++cloud.seq, head, body: toBase64(seal(keys.data, utf8('evil'), `body ${item} h`, random)) })
    }
    expect(await phone.sync()).toMatchObject({ unreadable: 7 })
    expect(phone.texts()).toEqual({})
    expect(isSynced('Bilder/foto.PNG')).toBe(true)
  })

  it('pictures wait until they are looked at, where a device wants that', async () => {
    const { cloud, mac, phone, secret } = await pair()
    phone.later = (path) => path.endsWith('.png')
    mac.put('a.md', '![[bild.png]]')
    mac.put('bild.png', 'PNG'.repeat(200))
    await mac.sync()
    expect(await phone.sync()).toMatchObject({ changed: true })
    expect(Object.keys(phone.texts())).toEqual(['a.md'])
    // It is not gone here only because it never was: nothing is deleted there.
    await phone.sync()
    await mac.sync()
    expect(mac.text('bild.png')).toBeDefined()
    const at = { state: phone.state, secret, call: cloud.call }
    expect(fromUtf8((await fetchLater(at, 'bild.png'))!)).toBe('PNG'.repeat(200))
    expect(await fetchLater(at, 'none.png')).toBeNull()
    mac.files.delete('bild.png')
    await mac.sync()
    expect(await fetchLater(at, 'bild.png')).toBeNull()
    await phone.sync()
    expect(phone.state.files.has('bild.png')).toBe(false)
  })

  it('a note that is gone again when it is read is left out', async () => {
    const { cloud, mac } = await pair()
    mac.put('a.md', 'a')
    mac.read = async () => null
    await mac.sync()
    expect(cloud.items.size).toBe(0)
  })

  it('is joined with its recovery key only', async () => {
    const empty = new FakeCloudVault()
    await expect(joinCloudVault(empty.call, random(16))).rejects.toMatchObject({ code: 'no-vault' })
    const { cloud, secret } = await pair()
    await expect(joinCloudVault(cloud.call, random(16))).rejects.toMatchObject({ code: 'wrong-key' })
    expect(await joinCloudVault(cloud.call, secret)).toMatchObject({ id: cloud.vault!.id })
  })
})
