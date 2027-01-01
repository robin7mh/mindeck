import { fromBase64, fromUtf8, toBase64, utf8 } from '../crypto/bytes'
import { contentHash, deriveKey, keyedName, seal, unseal, type Random } from '../crypto/seal'
import { mediaType } from '../types/memory'

/**
 * The memory synced through Mindeck Cloud, which only ever sees ciphertext: the same code on the computer and on
 * the phone. What a device last had in common with the cloud is its `CloudState`; everything else follows from
 * comparing: here, there, and then.
 *
 * Nothing is written over unseen. A change goes up only if the cloud still has the version this device saw, comes
 * down only if the file here is still the one that was compared; changed on both sides, the cloud's keeps the name
 * and this device's lies beside it. Changing beats deleting.
 */

/** A file here and a fingerprint of its content (any, as long as it changes with it). */
export interface LocalFile {
  path: string
  version: string
}

/** The memory of this device. Failing with `{ code: 'conflict' }` means: not what was expected any more, look again. */
export interface LocalStore {
  list(): Promise<LocalFile[]>
  read(path: string): Promise<{ data: Uint8Array; version: string; modified: string } | null>
  /** Only over the version `expected` (null: there must be none). Returns the new version. */
  write(path: string, data: Uint8Array, opts: { expected: string | null; modified: string }): Promise<string>
  remove(path: string, expected: string): Promise<void>
  /** A copy of this device's text under a free name beside it. */
  copyAside(path: string): Promise<LocalFile>
  /** Rather fetched when it is looked at (pictures on a phone). */
  later?(path: string): boolean
}

/** What this device and the cloud last had in common about a file. `version` '': the cloud has it, this device never fetched it. */
export interface CloudEntry {
  item: string
  seq: number
  version: string
}

export interface CloudState {
  /** The cloud's vault this belongs to. */
  vault: string
  /** Every change up to this number was seen. */
  since: number
  files: Map<string, CloudEntry>
}

/** A call to Mindeck Cloud (throws `{ code }`). */
export type CloudCall = <T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: object) => Promise<T>

export interface RemoteVault {
  id: string
  check: string
  seq: number
  bytes: number
  items: number
  quota: number
  itemLimit: number
}

interface RemoteItem {
  item: string
  seq: number
  deleted?: true
  head?: string
  size?: number
  body?: string
}
type WriteResult = { item: string; seq: number; error?: undefined } | { item: string; error: 'conflict' | 'full' }

interface Head {
  path: string
  hash: string
  modified: string
}

export interface VaultKeys {
  name: Uint8Array
  data: Uint8Array
}

const coded = (code: string, extra: object = {}) => Object.assign(new Error(code), { code, ...extra })
const codeOf = (err: unknown) => (err as { code?: string }).code

export const vaultKeys = (secret: Uint8Array): VaultKeys => ({ name: deriveKey(secret, 'memory names v1'), data: deriveKey(secret, 'memory data v1') })

const CHECK = 'mindeck memory'

export const SECRET_BYTES = 16

/** A new synced memory for this account; its secret stays on the user's devices. */
export async function createCloudVault(call: CloudCall, random: Random): Promise<{ secret: Uint8Array; vault: RemoteVault }> {
  const secret = random(SECRET_BYTES)
  const check = toBase64(seal(vaultKeys(secret).data, utf8(CHECK), 'check', random))
  return { secret, vault: (await call<{ vault: RemoteVault }>('POST', '/v1/vault', { check })).vault }
}

/** The account's synced memory, if this is its secret (`no-vault`, `wrong-key`). */
export async function joinCloudVault(call: CloudCall, secret: Uint8Array): Promise<RemoteVault> {
  const { vault } = await call<{ vault: RemoteVault | null }>('GET', '/v1/vault')
  if (!vault) throw coded('no-vault')
  try {
    unseal(vaultKeys(secret).data, fromBase64(vault.check), 'check')
  } catch {
    throw coded('wrong-key')
  }
  return vault
}

/** Notes and the pictures and recordings in them; nothing hidden, no way out of the vault. */
export function isSynced(path: string): boolean {
  const parts = path.split('/')
  return (/\.md$/i.test(path) || mediaType(path) !== null) && !path.includes('\\') && parts.every((s) => s !== '' && !s.startsWith('.') && s !== 'node_modules')
}

/** Most of what this device had in common with the cloud is gone here: an emptied or unmounted folder? */
export type GoneDecision = 'delete' | 'restore'

export interface CloudSyncOptions {
  store: LocalStore
  state: CloudState
  /** Called after every step that changed the state: a sync broken off goes on where it was. */
  save: (state: CloudState) => void | Promise<void>
  secret: Uint8Array
  call: CloudCall
  random: Random
  itemLimit: number
  decided?: GoneDecision
}

export interface CloudSyncResult {
  /** This device's texts kept beside the cloud's, because both had changed. */
  copies: string[]
  /** Something here is different now. */
  changed: boolean
  /** Files that stay on this device: too large. */
  tooLarge: string[]
  /** The cloud has no room left for some. */
  full: boolean
  /** Items this key does not open, or that are no notes. */
  unreadable: number
}

const ROUNDS = 5
const BATCH_ITEMS = 200
const BATCH_BYTES = 5 * 1024 * 1024
/** Notes larger than this are on no device's list of notes either. */
const NOTE_BYTES = 5 * 1024 * 1024
/** What sealing and the head add to a file, at most. */
const OVERHEAD = 4 * 1024
/** A nonce and a tag. */
const SEAL_BYTES = 40

const headAbout = (item: string) => `head ${item}`
const bodyAbout = (item: string, hash: string) => `body ${item} ${hash}`

export async function syncCloud(opts: CloudSyncOptions): Promise<CloudSyncResult> {
  const { store, state, save, call, random, itemLimit, decided } = opts
  const keys = vaultKeys(opts.secret)
  const result: CloudSyncResult = { copies: [], changed: false, tooLarge: [], full: false, unreadable: 0 }
  const here = new Map<string, string>()
  const look = async () => {
    here.clear()
    for (const f of await store.list()) if (isSynced(f.path)) here.set(f.path, f.version)
  }
  await look()
  const pathOf = new Map([...state.files].map(([path, e]) => [e.item, path]))

  const missing = [...state.files].filter(([path, e]) => e.version !== '' && !here.has(path))
  // A file that is there under another name was moved, not lost.
  const versions = new Set(here.values())
  const lost = missing.filter(([, e]) => !versions.has(e.version))
  if (lost.length > 1 && lost.length * 2 > state.files.size && decided !== 'delete') {
    if (decided !== 'restore') throw coded('many-gone', { count: lost.length })
    for (const [path] of lost) state.files.delete(path)
    state.since = 0
  }

  const agree = (path: string, item: string, seq: number, version: string) => {
    state.files.set(path, { item, seq, version })
    pathOf.set(item, path)
  }
  const forget = (path: string, item: string) => {
    state.files.delete(path)
    pathOf.delete(item)
  }

  /** One change from the cloud, brought together with what is here. */
  const apply = async (it: RemoteItem): Promise<void> => {
    const known = pathOf.get(it.item)
    const before = known === undefined ? undefined : state.files.get(known)
    // My own change, or one seen before.
    if (before && before.seq >= it.seq) return
    if (it.deleted) {
      if (known === undefined) return
      // Changed here since: it stays, and goes up again as a new one.
      if (here.get(known) === before!.version) {
        await store.remove(known, before!.version)
        here.delete(known)
        result.changed = true
      }
      return forget(known, it.item)
    }
    let head: Head
    try {
      head = JSON.parse(fromUtf8(unseal(keys.data, fromBase64(it.head!), headAbout(it.item)))) as Head
    } catch {
      result.unreadable += 1
      return
    }
    const { path, hash, modified } = head
    if (!isSynced(path)) {
      result.unreadable += 1
      return
    }
    if (!here.has(path) && store.later?.(path)) return agree(path, it.item, it.seq, '')
    const mine = here.get(path)
    if (mine !== undefined && mine !== before?.version) {
      const cur = await store.read(path)
      // Gone in this very moment.
      if (!cur) here.delete(path)
      // The same on both sides: nothing to bring together.
      else if (contentHash(cur.data) === hash) {
        here.set(path, cur.version)
        return agree(path, it.item, it.seq, cur.version)
      } else here.set(path, cur.version)
    }
    const body = it.body ?? (await wholeItem(call, state.vault, it.item, it.seq))
    // It changed there meanwhile: that change is still to come in the list.
    if (body === null) return
    let data: Uint8Array
    try {
      data = unseal(keys.data, fromBase64(body), bodyAbout(it.item, hash))
    } catch {
      result.unreadable += 1
      return
    }
    const expected = here.get(path) ?? null
    if (expected !== null && expected !== before?.version) {
      const copy = await store.copyAside(path)
      here.set(copy.path, copy.version)
      result.copies.push(copy.path)
    }
    const version = await store.write(path, data, { expected, modified })
    here.set(path, version)
    agree(path, it.item, it.seq, version)
    result.changed = true
  }

  const pull = async (): Promise<void> => {
    for (let more = true; more; ) {
      const page = await call<{ seq: number; more: boolean; items: RemoteItem[] }>('GET', `/v1/vault/changes?vault=${state.vault}&since=${state.since}`)
      for (const it of page.items) {
        for (let tries = 1; ; tries += 1) {
          try {
            await apply(it)
            break
          } catch (err) {
            // Written to in this very moment: compared again with what is there now.
            if (codeOf(err) !== 'conflict' || tries === 3) throw err
            await look()
          }
        }
      }
      state.since = page.seq
      more = page.more
      if (page.items.length) await save(state)
    }
  }

  /** What changed here goes up. False: something had changed there too, look again. */
  const push = async (): Promise<boolean> => {
    let agreed = true
    let batch: { change: { item: string; expected: number; deleted?: true; head?: string; body?: string }; path: string; version: string | null }[] = []
    let bytes = 0
    const flush = async () => {
      if (!batch.length) return
      const sent = new Map(batch.map((b) => [b.change.item, b]))
      const res = await call<{ seq: number; results: WriteResult[] }>('POST', '/v1/vault/changes', { vault: state.vault, changes: batch.map((b) => b.change) })
      let mine = 0
      for (const r of res.results) {
        const { path, version } = sent.get(r.item)!
        if (r.error === 'conflict') agreed = false
        else if (r.error) result.full = true
        else {
          mine += 1
          if (version === null) forget(path, r.item)
          else agree(path, r.item, r.seq, version)
        }
      }
      // Nobody else wrote in between: my own changes need not come back to me.
      if (res.seq === state.since + mine) state.since = res.seq
      await save(state)
      batch = []
      bytes = 0
    }
    // Deleted first: a name given to another file in the same go is free by then.
    for (const [path, e] of [...state.files]) {
      if (e.version === '' || here.has(path)) continue
      batch.push({ change: { item: e.item, deleted: true, expected: e.seq }, path, version: null })
      if (batch.length === BATCH_ITEMS) await flush()
    }
    for (const [path, version] of here) {
      const before = state.files.get(path)
      if (before?.version === version) continue
      const cur = await store.read(path)
      if (!cur) continue
      if (cur.data.length > (mediaType(path) ? itemLimit - OVERHEAD : NOTE_BYTES)) {
        result.tooLarge.push(path)
        continue
      }
      const item = before?.item ?? keyedName(keys.name, path)
      const hash = contentHash(cur.data)
      const head = toBase64(seal(keys.data, utf8(JSON.stringify({ path, hash, modified: cur.modified } satisfies Head)), headAbout(item), random))
      if (bytes + cur.data.length > BATCH_BYTES) await flush()
      batch.push({ change: { item, head, body: toBase64(seal(keys.data, cur.data, bodyAbout(item, hash), random)), expected: before?.seq ?? 0 }, path, version: cur.version })
      bytes += cur.data.length + SEAL_BYTES + head.length
      if (batch.length === BATCH_ITEMS) await flush()
    }
    await flush()
    return agreed
  }

  for (let round = 1; ; round += 1) {
    result.full = false
    result.tooLarge = []
    await pull()
    if (await push()) return result
    if (round === ROUNDS) throw coded('busy')
    // Something is there this device knows nothing of, though it saw all changes: from the start.
    if (round > 1) state.since = 0
  }
}

/** A file that was left for later (see `LocalStore.later`), or null if the cloud has none by this name. */
export async function fetchLater({ state, secret, call }: Pick<CloudSyncOptions, 'state' | 'secret' | 'call'>, path: string): Promise<Uint8Array | null> {
  const entry = state.files.get(path)
  if (!entry) return null
  const got = await itemOf(call, state.vault, entry.item)
  if (!got) return null
  const { data } = vaultKeys(secret)
  const head = JSON.parse(fromUtf8(unseal(data, fromBase64(got.head), headAbout(entry.item)))) as Head
  return unseal(data, fromBase64(got.body), bodyAbout(entry.item, head.hash))
}

const itemOf = (call: CloudCall, vault: string, item: string) =>
  call<{ seq: number; head: string; body: string }>('GET', `/v1/vault/items/${item}?vault=${vault}`).catch((err) => {
    if (codeOf(err) !== 'not_found') throw err
    return null
  })

/** The body of a large item, if it is still at this version. */
async function wholeItem(call: CloudCall, vault: string, item: string, seq: number): Promise<string | null> {
  const got = await itemOf(call, vault, item)
  return got?.seq === seq ? got.body : null
}
