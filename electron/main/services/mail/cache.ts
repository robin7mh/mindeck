import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeAtomic } from '../../lib/writeAtomic'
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

/** A queued change for the server (made here already, sent once it is reachable). */
export type QueuedOp =
  | { kind: 'flag'; path: string; uidValidity: string; uids: number[]; add: string[]; remove: string[] }
  | { kind: 'move'; path: string; uidValidity: string; uids: number[]; to: string }
  | { kind: 'expunge'; path: string; uidValidity: string; uids: number[] }

/** The folder's directory name: the path can hold anything (`/`, `[Gmail]`, umlauts). */
export function folderKey(path: string): string {
  return createHash('sha256').update(path).digest('hex').slice(0, 16)
}

const SAVE_DELAY_MS = 400

/**
 * One account's mail on disk — files, no database (Architecture §11.5): per folder
 * `meta.json`, `envelopes.jsonl` (one envelope a line) and `bodies/<uid>.eml`; the
 * folder list and the queue of changes beside. Mode 0600 in 0700 directories; all of
 * it can be loaded again from the server.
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
  private timer?: NodeJS.Timeout
  private writing: Promise<void> = Promise.resolve()

  constructor(private readonly dir: string) {}

  private folderDir(path: string): string {
    return join(this.dir, 'folders', folderKey(path))
  }

  async load(): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    this.list = await this.readJson<RemoteFolder[]>(join(this.dir, 'folders.json'), [])
    this.queue = await this.readJson<QueuedOp[]>(join(this.dir, 'queue.json'), [])
    const keys = await readdir(join(this.dir, 'folders')).catch(() => [] as string[])
    for (const key of keys) {
      const meta = await this.readJson<FolderMeta | null>(join(this.dir, 'folders', key, 'meta.json'), null)
      if (!meta || folderKey(meta.path) !== key) continue
      const lines = await readFile(join(this.dir, 'folders', key, 'envelopes.jsonl'), 'utf8').catch(() => '')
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
    try {
      return JSON.parse(await readFile(file, 'utf8')) as T
    } catch {
      return fallback
    }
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
    // Settled either way: a body saved after it is written all the same.
    const cleared: Promise<void> = Promise.allSettled([rm(join(this.folderDir(path), 'bodies'), { recursive: true, force: true })]).then(() => {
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
      void rm(join(this.folderDir(path), 'bodies', `${uid}.eml`), { force: true })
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

  async body(path: string, uid: number): Promise<Buffer | null> {
    return readFile(join(this.folderDir(path), 'bodies', `${uid}.eml`)).catch(() => null)
  }

  hasBody(path: string, uid: number): Promise<boolean> {
    return stat(join(this.folderDir(path), 'bodies', `${uid}.eml`)).then(
      () => true,
      () => false
    )
  }

  async saveBody(path: string, uid: number, source: Buffer): Promise<void> {
    const dir = join(this.folderDir(path), 'bodies')
    await this.clearing.get(path)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(join(dir, `${uid}.eml`), source, { mode: 0o600 })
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
    await rm(this.folderDir(path), { recursive: true, force: true })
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
        if (item === 'folders.json') await writeAtomic(join(this.dir, item), JSON.stringify(this.list), 0o600)
        else if (item === 'queue.json') await writeAtomic(join(this.dir, item), JSON.stringify(this.queue), 0o600)
        else {
          const entry = this.folders.get(item)
          if (!entry) continue
          const dir = this.folderDir(item)
          await mkdir(dir, { recursive: true, mode: 0o700 })
          const lines = [...entry.items.values()].sort((a, b) => a.uid - b.uid).map((env) => JSON.stringify(env))
          await writeAtomic(join(dir, 'envelopes.jsonl'), lines.join('\n'), 0o600)
          await writeAtomic(join(dir, 'meta.json'), JSON.stringify(entry.meta), 0o600)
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
    await rm(this.dir, { recursive: true, force: true })
  }
}
