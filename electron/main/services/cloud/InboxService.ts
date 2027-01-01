import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { INBOX_CHANNELS, openJob, sealAnswer, type InboxAnswer, type InboxKey } from '@shared/crypto/inbox'
import type { IpcResult } from '@shared/ipc/contract'
import type { PushNotice } from '@shared/types/cloud'
import type { DeviceActivity } from '@shared/types/events'
import type { Device } from '@shared/types/server'
import type { CallContext } from '../../../ipc/router'
import { readJson } from '../../lib/jsonFile'
import { writeAtomic } from '../../lib/writeAtomic'

/** The keys the paired devices seal their jobs with, by device id (in the keychain-encrypted store). */
export const INBOX_SECRET = 'inbox.keys'

const POLL_MS = 60_000
const TIMEOUT_MS = 60_000
/** Mindeck Cloud keeps a job for 14 days; an older one was held back by somebody. */
const MAX_AGE_MS = 15 * 24 * 60 * 60_000
/** Longer than a job can come again. */
const REMEMBER_MS = 30 * 24 * 60 * 60_000

const Job = z.object({ channel: z.enum(INBOX_CHANNELS), payload: z.unknown(), at: z.iso.datetime() })

interface Handled {
  at: number
  /** Missing: it was started, and nobody knows how it ended (Mindeck was closed in between). */
  answer?: InboxAnswer
}

export interface InboxOptions {
  file: string
  secrets: { get(name: string): Promise<string | undefined>; set(name: string, value: string | null): Promise<void> }
  cloud: {
    installId(): string
    isSignedIn(): boolean
    allowed(): boolean
    api<T>(method: 'GET' | 'POST', path: string, body?: object, timeoutMs?: number): Promise<T>
  }
  devices: () => Promise<Device[]>
  dispatch: (channel: string, payload: unknown, ctx: CallContext) => Promise<IpcResult<unknown>>
  push: (notice: PushNotice) => void
  log: (deviceId: string, payload: DeviceActivity) => void
  now?: () => number
}

/**
 * Jobs the paired phones left in Mindeck Cloud while this core was off: each is opened with the key of the phone that
 * made it and run through the Router as that phone — with its role, the shared folders and remote shells as they are
 * now —, once. What became of it goes back sealed.
 */
export class InboxService {
  private timer?: ReturnType<typeof setInterval>
  private running: Promise<void> | null = null
  private changing: Promise<unknown> = Promise.resolve()

  constructor(private readonly opts: InboxOptions) {}

  start(): void {
    this.timer = setInterval(() => void this.look(), POLL_MS)
    this.timer.unref()
    void this.look()
  }

  dispose(): void {
    clearInterval(this.timer)
  }

  /** The key for a device's jobs (the same one again when it asks again); null without a Mindeck account here. */
  async keyFor(deviceId: string): Promise<InboxKey | null> {
    if (!this.opts.cloud.isSignedIn()) return null
    const keys = await this.keys((all) => {
      all[deviceId] ??= randomBytes(32).toString('base64')
    })
    return { core: this.opts.cloud.installId(), key: keys[deviceId]! }
  }

  /** What waits is done now. Never throws: without a net the next look finds it. */
  look(): Promise<void> {
    this.running ??= this.work()
      .catch((err: Error) => console.warn('[inbox]', err.message))
      .finally(() => (this.running = null))
    return this.running
  }

  // --- internals ---

  private now = () => (this.opts.now ?? Date.now)()

  /** One change after the other: two devices that ask at once both keep their key. */
  private keys(change?: (all: Record<string, string>) => void): Promise<Record<string, string>> {
    const turn = this.changing.then(async () => {
      const before = (await this.opts.secrets.get(INBOX_SECRET)) ?? '{}'
      const all = JSON.parse(before) as Record<string, string>
      change?.(all)
      const after = JSON.stringify(all)
      if (after !== before) await this.opts.secrets.set(INBOX_SECRET, after)
      return all
    })
    this.changing = turn.catch(() => {})
    return turn
  }

  private async work(): Promise<void> {
    const { cloud } = this.opts
    if (!cloud.isSignedIn() || !cloud.allowed()) return
    const devices = await this.opts.devices()
    // A device that was removed takes its key along.
    const keys = await this.keys((all) => {
      for (const id of Object.keys(all)) if (!devices.some((d) => d.id === id)) delete all[id]
    })
    if (!Object.keys(keys).length) return
    const seen = new Set<string>()
    for (;;) {
      const { jobs } = await cloud.api<{ jobs: { id: string; blob: string }[] }>('GET', '/v1/inbox', undefined, TIMEOUT_MS)
      const fresh = jobs.filter((j) => !seen.has(j.id))
      if (!fresh.length) return
      for (const job of fresh) {
        seen.add(job.id)
        await this.handle(job.id, job.blob, devices, keys)
      }
    }
  }

  private async handle(id: string, blob: string, devices: Device[], keys: Record<string, string>): Promise<void> {
    const core = this.opts.cloud.installId()
    for (const device of devices.filter((d) => keys[d.id])) {
      const key = { core, key: keys[device.id]! }
      const job = openJob(key, id, blob)
      if (!job) continue
      const answer = await this.once(id, () => this.run(device, job))
      return this.answer(id, { state: answer.error ? 'failed' : 'done', blob: sealAnswer(key, id, answer, (n) => new Uint8Array(randomBytes(n))) })
    }
    // From a device that was removed, or paired anew since: nobody here can read it, or the answer there.
    return this.answer(id, { state: 'failed' })
  }

  private async answer(id: string, body: { state: 'done' | 'failed'; blob?: string }): Promise<void> {
    await this.opts.cloud.api('POST', `/v1/inbox/${id}/result`, body, TIMEOUT_MS).catch((err: { code?: string }) => {
      // Taken back on the phone meanwhile.
      if (err.code !== 'not_found') throw err
    })
  }

  /** A job that comes again (its answer got lost) is not run again. Written down before it starts. */
  private async once(id: string, run: () => Promise<InboxAnswer>): Promise<InboxAnswer> {
    const now = this.now()
    const stored = (await readJson<Record<string, Handled> | null>(this.opts.file)) ?? {}
    const all = Object.fromEntries(Object.entries(stored).filter(([, h]) => now - h.at < REMEMBER_MS))
    const known = all[id]
    if (known) return known.answer ?? { error: { code: 'inbox-interrupted', message: 'Mindeck was closed while this started' } }
    all[id] = { at: now }
    await writeAtomic(this.opts.file, JSON.stringify(all), 0o600)
    const answer = await run()
    all[id] = { at: now, answer }
    await writeAtomic(this.opts.file, JSON.stringify(all), 0o600)
    return answer
  }

  private async run(device: Device, value: unknown): Promise<InboxAnswer> {
    const parsed = Job.safeParse(value)
    if (!parsed.success) return { error: { code: 'bad-request', message: 'This Mindeck does not know this kind of job' } }
    const { channel, payload, at } = parsed.data
    if (this.now() - Date.parse(at) > MAX_AGE_MS) return { error: { code: 'inbox-expired', message: 'This job is too old' } }
    const res = await this.opts.dispatch(channel, payload, { transport: 'remote', deviceId: device.id, role: device.role })
    this.opts.log(device.id, { device: device.name, action: res.ok ? channel : 'inbox-failed' })
    if (!res.ok) {
      this.opts.push({ kind: 'agent_error', title: 'Mindeck', body: res.error.message })
      return { error: res.error }
    }
    return { sessionId: channel === 'agents:create' ? (res.data as { id: string }).id : (payload as { id: string }).id }
  }
}
