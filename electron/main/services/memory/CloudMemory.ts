import { randomBytes } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { createCloudVault, joinCloudVault, syncCloud, type CloudCall, type CloudEntry, type CloudState, type GoneDecision, type LocalStore, type RemoteVault } from '@shared/memory/cloudSync'
import { readRecoveryKey, recoveryKey } from '@shared/crypto/recoveryKey'
import type { MemoryCloudDecision, MemoryCloudStatus } from '@shared/types/memory'
import { writeAtomic } from '../../lib/writeAtomic'

/** The memory's secret, in the keychain-encrypted store (its recovery key, as the user sees it). */
export const MEMORY_SECRET = 'memory.cloud'

/** After a change here: a burst of them (an agent writing) goes up once. */
const FOLLOW_MS = 4_000
/** How often to ask for what the other devices did. */
const POLL_MS = 2 * 60_000
/** Notes on a slow line. */
const TIMEOUT_MS = 120_000
const MAX_COPIES = 20

interface Persisted {
  vault: string
  /** The folder this is the state of: another one chosen must not be taken for "everything was deleted". */
  root: string
  since: number
  files: Record<string, [item: string, seq: number, version: string]>
  syncedAt: string | null
  copies: string[]
}

export interface CloudMemoryOptions {
  file: string
  secrets: { get(name: string): Promise<string | undefined>; set(name: string, value: string | null): Promise<void> }
  cloud: { isSignedIn(): boolean; api<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: object, timeoutMs?: number): Promise<T> }
  store: LocalStore
  /** Where the memory is, and whether it is there at all. */
  place: () => Promise<{ root: string; exists: boolean }>
  onStatus: (status: MemoryCloudStatus) => void
  now?: () => Date
}

const coded = (code: string, message: string) => Object.assign(new Error(message), { code })

/**
 * Keeps this core's memory in step with the account's synced one in Mindeck Cloud (`syncCloud`: the phone does the
 * same), so a note written on the phone is here although the two never met. The cloud gets ciphertext only; the key
 * is on the user's devices and, as the recovery key, on their paper.
 */
export class CloudMemory {
  private data: Persisted | null = null
  private secret: Uint8Array | null = null
  private remote: RemoteVault | null | undefined
  private error: string | null = null
  private gone: number | undefined
  private tooLarge: string[] = []
  private running: Promise<void> | null = null
  private follow?: ReturnType<typeof setTimeout>
  private timer?: ReturnType<typeof setInterval>

  constructor(private readonly opts: CloudMemoryOptions) {}

  async init(): Promise<void> {
    this.secret = readRecoveryKey((await this.opts.secrets.get(MEMORY_SECRET)) ?? '')
    if (this.secret) {
      // Its state lost: everything here is compared with what is there, as on the first day.
      const fresh = async () => this.fresh('', (await this.opts.place()).root)
      this.data = await readFile(this.opts.file, 'utf8').then((text) => JSON.parse(text) as Persisted).catch(fresh)
    }
    this.timer = setInterval(() => void this.sync(), POLL_MS)
    this.timer.unref()
    void this.sync()
  }

  dispose(): void {
    clearInterval(this.timer)
    clearTimeout(this.follow)
  }

  get vault(): string | undefined {
    return this.data?.vault || undefined
  }

  async status(): Promise<MemoryCloudStatus> {
    if (this.opts.cloud.isSignedIn()) {
      await this.call<{ vault: RemoteVault | null }>('GET', '/v1/vault').then(
        (res) => (this.remote = res.vault),
        () => {}
      )
    }
    return this.view()
  }

  /** As the first device, or with the recovery key the first one showed. */
  async turnOn(key?: string): Promise<MemoryCloudStatus> {
    const given = key === undefined ? null : readRecoveryKey(key)
    if (key !== undefined && !given) throw coded('bad-key', 'That is not a recovery key')
    const { secret, vault } = given ? { secret: given, vault: await joinCloudVault(this.call, given) } : await createCloudVault(this.call, this.random)
    await this.running
    this.remote = vault
    await this.opts.secrets.set(MEMORY_SECRET, recoveryKey(secret))
    this.secret = secret
    this.error = null
    await this.startOver(vault.id)
    await this.sync()
    return this.view()
  }

  async turnOff(everywhere = false): Promise<MemoryCloudStatus> {
    if (everywhere) {
      const { vault } = await this.call<{ vault: RemoteVault | null }>('GET', '/v1/vault')
      if (vault) await this.call('DELETE', `/v1/vault?vault=${vault.id}`)
      this.remote = null
    }
    await this.running
    await this.leave(null)
    return this.view()
  }

  key(): { vault: string; key: string } | null {
    return this.data && this.secret ? { vault: this.data.vault, key: recoveryKey(this.secret) } : null
  }

  /** What changed here goes up in a moment. */
  changed(): void {
    if (!this.data) return
    clearTimeout(this.follow)
    this.follow = setTimeout(() => void this.sync(), FOLLOW_MS)
  }

  async syncNow(decision?: MemoryCloudDecision): Promise<MemoryCloudStatus> {
    await this.running
    if (this.data && decision === 'this-folder') await this.startOver(this.data.vault)
    await this.sync(decision === 'this-folder' ? undefined : decision)
    return this.view()
  }

  // --- internals ---

  private readonly random = (n: number) => new Uint8Array(randomBytes(n))
  private readonly call: CloudCall = (method, path, body) => this.opts.cloud.api(method, path, body, TIMEOUT_MS)
  private now = () => this.opts.now?.() ?? new Date()

  private view(): MemoryCloudStatus {
    return {
      signedIn: this.opts.cloud.isSignedIn(),
      on: this.data !== null,
      exists: this.remote === undefined ? null : this.remote !== null,
      syncing: this.running !== null,
      syncedAt: this.data?.syncedAt ?? null,
      used: this.remote?.bytes ?? 0,
      quota: this.remote?.quota ?? 0,
      error: this.error,
      ...(this.gone === undefined ? {} : { gone: this.gone }),
      copies: this.data?.copies ?? [],
      tooLarge: this.tooLarge
    }
  }

  private fresh = (vault: string, root: string): Persisted => ({ vault, root, since: 0, files: {}, syncedAt: null, copies: [] })

  private async startOver(vault: string): Promise<void> {
    this.data = this.fresh(vault, (await this.opts.place()).root)
    this.error = null
    await this.save()
  }

  private async leave(error: string | null): Promise<void> {
    clearTimeout(this.follow)
    this.data = null
    this.secret = null
    this.error = error
    this.gone = undefined
    this.tooLarge = []
    await this.opts.secrets.set(MEMORY_SECRET, null)
    await rm(this.opts.file, { force: true })
    this.opts.onStatus(this.view())
  }

  private save(): Promise<void> {
    return writeAtomic(this.opts.file, JSON.stringify(this.data), 0o600)
  }

  /** One at a time; asked for meanwhile, it is the same one. */
  private sync(decided?: GoneDecision): Promise<void> {
    if (!this.data || !this.secret || !this.opts.cloud.isSignedIn()) return Promise.resolve()
    this.running ??= this.run(this.data, this.secret, decided).finally(() => {
      this.running = null
      this.opts.onStatus(this.view())
    })
    return this.running
  }

  private async run(data: Persisted, secret: Uint8Array, decided?: GoneDecision): Promise<void> {
    // The caller sets `running` first: the status that goes out says so.
    await Promise.resolve()
    this.opts.onStatus(this.view())
    try {
      const { root, exists } = await this.opts.place()
      if (root !== data.root) throw coded('other-folder', 'Another folder is the memory now')
      // A folder that is not there (a disk not connected) was not emptied. None yet: the first note makes it.
      if (!exists && Object.keys(data.files).length) throw coded('no-folder', 'The folder of the memory is not there')
      const vault = await joinCloudVault(this.call, secret)
      this.remote = vault
      data.vault ||= vault.id
      const state: CloudState = { vault: data.vault, since: data.since, files: new Map(Object.entries(data.files).map(([path, [item, seq, version]]): [string, CloudEntry] => [path, { item, seq, version }])) }
      const res = await syncCloud({
        store: this.opts.store,
        state,
        secret,
        call: this.call,
        random: this.random,
        itemLimit: vault.itemLimit,
        ...(decided ? { decided } : {}),
        save: async (s) => {
          data.since = s.since
          data.files = Object.fromEntries([...s.files].map(([path, e]) => [path, [e.item, e.seq, e.version]]))
          await this.save()
        }
      })
      data.syncedAt = this.now().toISOString()
      data.copies = [...data.copies, ...res.copies].slice(-MAX_COPIES)
      this.tooLarge = res.tooLarge
      this.error = res.full ? 'vault_full' : null
      this.gone = undefined
      await this.save()
    } catch (err) {
      const { code, count } = err as { code?: string; count?: number }
      // Deleted for all devices, by one of them: the notes stay here, the sync ends.
      if (code === 'vault_gone' || code === 'no-vault' || code === 'wrong-key') return this.leave('vault_gone')
      this.error = code ?? 'unknown'
      this.gone = count
      if (!code) console.error('[memory] sync through the cloud failed:', err)
    }
  }
}
