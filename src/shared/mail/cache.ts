import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { fromUtf8, utf8 } from '../crypto/bytes'
import type { MailFiles } from './files'
import type { RemoteEnvelope, RemoteFolder } from './types'

/** An envelope as the cache keeps it: with its preview once the body was read. */
export interface CachedEnvelope extends RemoteEnvelope {
  preview: string
}

/** What the cache knows of a folder since its last sync. */
export interface FolderMeta {
  path: string
  uidValidity: string
  /** How many messages the server had then (a sync finds expunges by it). */
  exists: number
  modseq?: string
  /** The oldest date synced: older messages are loaded on request. */
  since: number
  synced?: number
  /** New messages found but not fetched yet (a sync cut off): fetched first next time. */
  pending?: number[]
  /** The server has nothing older than `since`. */
  complete?: boolean
}

export interface CachedFolder {
  meta: FolderMeta
  items: Map<number, CachedEnvelope>
}

/** Folders every account should have; made on the server when one is needed and missing. */
export type OwnRole = 'sent' | 'drafts' | 'archive' | 'trash' | 'junk'

/** A queued change for the server (made here already, sent once it is reachable). */
export type QueuedOp =
  | { kind: 'flag'; path: string; uidValidity: string; uids: number[]; add: string[]; remove: string[] }
  | { kind: 'move'; path: string; uidValidity: string; uids: number[]; /** A folder, or what kind of one where there is none yet (made then). */ to: string | { role: OwnRole } }
  | { kind: 'expunge'; path: string; uidValidity: string; uids: number[] }

/** The folder's directory name: the path can hold anything (`/`, `[Gmail]`, umlauts). */
export function folderKey(path: string): string {
  return bytesToHex(sha256(utf8(path))).slice(0, 16)
}

const SAVE_DELAY_MS = 400

/**
 * One account's mail on disk — files, no database (Architecture §11.5): per folder
 * `meta.json`, `envelopes.jsonl` (one envelope a line) and `bodies/<uid>.eml`; the
 * folder list and the queue of changes beside. All of it can be loaded again from the server.
 */
export class MailCache {
  private folders = new Map<string, CachedFolder>()
  private list: RemoteFolder[] = []
  private queue: QueuedOp[] = []
  private dirty = new Set<string>()
  /** Counts each folder's changes that show (messages, flags, previews): a sync tells the app only when it moved. */
  private versions = new Map<string, number>()
  /** A folder's bodies being removed (started over): a body saved meanwhile waits for it, or it would go too. */
  private clearing = new Map<string, Promise<void>>()
  private timer?: ReturnType<typeof setTimeout>
  private writing: Promise<void> = Promise.resolve()

  constructor(private readonly files: MailFiles) {}

  private folderDir(path: string): string {
    return `folders/${folderKey(path)}`
  }

  async load(): Promise<void> {
    this.list = await this.readJson<RemoteFolder[]>('folders.json', [])
    this.queue = await this.readJson<QueuedOp[]>('queue.json', [])
    const keys = await this.files.list('folders')
    for (const key of keys) {
      const meta = await this.readJson<FolderMeta | null>(`folders/${key}/meta.json`, null)
      if (!meta || folderKey(meta.path) !== key) continue
      const lines = await this.files.read(`folders/${key}/envelopes.jsonl`).then((data) => (data ? fromUtf8(data) : ''), () => '')
      const items = new Map<number, CachedEnvelope>()
      for (const line of lines.split('\n')) {
        try {
          const env = JSON.parse(line) as CachedEnvelope
          if (Number.isInteger(env.uid)) items.set(env.uid, env)
        } catch {
          // a line cut off by a crash: that message comes again with the next sync
        }
      }
      this.folders.set(meta.path, { meta, items })
    }
  }

  private async readJson<T>(file: string, fallback: T): Promise<T> {
    return (await this.files.readJson<T>(file).catch(() => undefined)) ?? fallback
  }

  folderList(): RemoteFolder[] {
    return this.list
  }

  setFolderList(list: RemoteFolder[]): void {
    this.list = list
    // Folders gone from the server go from the cache.
    for (const path of [...this.folders.keys()]) if (!list.some((f) => f.path === path)) void this.drop(path)
    this.later('folders.json')
  }

  folder(path: string): CachedFolder | undefined {
    return this.folders.get(path)
  }

  all(): [string, CachedFolder][] {
    return [...this.folders]
  }

  version(path: string): number {
    return this.versions.get(path) ?? 0
  }

  private bump(path: string): void {
    this.versions.set(path, this.version(path) + 1)
    this.later(path)
  }

  /** Starts a folder over (first sync, or the server's UIDVALIDITY changed: every UID means another message now). */
  reset(path: string, uidValidity: string, since: number): CachedFolder {
    const entry: CachedFolder = { meta: { path, uidValidity, exists: 0, since }, items: new Map() }
    this.folders.set(path, entry)
    // One after the other (two at once: the slower one would take a body saved after the other), settled either way.
    const cleared: Promise<void> = Promise.resolve(this.clearing.get(path))
      .then(() => this.files.remove(`${this.folderDir(path)}/bodies`))
      .catch(() => {})
      .then(() => {
        if (this.clearing.get(path) === cleared) this.clearing.delete(path)
      })
    this.clearing.set(path, cleared)
    this.bump(path)
    return entry
  }

  put(path: string, envelopes: CachedEnvelope[]): void {
    const entry = this.folders.get(path)
    if (!entry) return
    for (const env of envelopes) entry.items.set(env.uid, { ...env, preview: env.preview || entry.items.get(env.uid)?.preview || '' })
    this.bump(path)
  }

  remove(path: string, uids: number[]): void {
    const entry = this.folders.get(path)
    if (!entry || !uids.length) return
    for (const uid of uids) {
      entry.items.delete(uid)
      void this.files.remove(this.bodyFile(path, uid))
    }
    this.bump(path)
  }

  setFlags(path: string, uid: number, flags: string[]): void {
    const env = this.folders.get(path)?.items.get(uid)
    if (!env || [...env.flags].sort().join() === [...flags].sort().join()) return
    env.flags = flags
    this.bump(path)
  }

  setMeta(path: string, meta: Partial<FolderMeta>): void {
    const entry = this.folders.get(path)
    if (!entry) return
    Object.assign(entry.meta, meta)
    this.later(path)
  }

  setPreview(path: string, uid: number, preview: string): void {
    const env = this.folders.get(path)?.items.get(uid)
    if (!env || env.preview === preview) return
    env.preview = preview
    this.bump(path)
  }

  private bodyFile(path: string, uid: number): string {
    return `${this.folderDir(path)}/bodies/${uid}.eml`
  }

  body(path: string, uid: number): Promise<Uint8Array | null> {
    return this.files.read(this.bodyFile(path, uid)).catch(() => null)
  }

  hasBody(path: string, uid: number): Promise<boolean> {
    return this.files.has(this.bodyFile(path, uid))
  }

  async saveBody(path: string, uid: number, source: Uint8Array): Promise<void> {
    await this.clearing.get(path)
    await this.files.write(this.bodyFile(path, uid), source)
  }

  queued(): QueuedOp[] {
    return this.queue
  }

  setQueue(ops: QueuedOp[]): void {
    this.queue = ops
    this.later('queue.json')
  }

  private async drop(path: string): Promise<void> {
    this.folders.delete(path)
    this.dirty.delete(path)
    await this.files.remove(this.folderDir(path))
  }

  /** Written a moment later, together with what else changed meanwhile. */
  private later(what: string): void {
    this.dirty.add(what)
    if (this.timer) return
    this.timer = setTimeout(() => void this.flush(), SAVE_DELAY_MS)
  }

  /** Everything changed is on disk (also before the app quits). */
  flush(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    const what = [...this.dirty]
    this.dirty.clear()
    const run = this.writing.then(async () => {
      for (const item of what) {
        if (item === 'folders.json') await this.files.write(item, JSON.stringify(this.list))
        else if (item === 'queue.json') await this.files.write(item, JSON.stringify(this.queue))
        else {
          const entry = this.folders.get(item)
          if (!entry) continue
          const dir = this.folderDir(item)
          const lines = [...entry.items.values()].sort((a, b) => a.uid - b.uid).map((env) => JSON.stringify(env))
          await this.files.write(`${dir}/envelopes.jsonl`, lines.join('\n'))
          await this.files.write(`${dir}/meta.json`, JSON.stringify(entry.meta))
        }
      }
    })
    this.writing = run.catch((err: unknown) => console.error('[mail] the cache could not be written:', err))
    return this.writing
  }

  /** The account is gone: everything of it, too. */
  async destroy(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    this.dirty.clear()
    await this.writing
    this.folders.clear()
    await this.files.remove('')
  }
}
