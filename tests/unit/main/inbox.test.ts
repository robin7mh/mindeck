import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openAnswer, sealJob, type InboxJob, type InboxKey } from '@shared/crypto/inbox'
import type { IpcResult } from '@shared/ipc/contract'
import type { Device } from '@shared/types/server'
import { InboxService, type InboxOptions } from '../../../electron/main/services/cloud/InboxService'
import { tempDir } from './helpers'

const DAY = 86_400_000
const random = (n: number) => new Uint8Array(randomBytes(n))

/** A core with its inbox, and Mindeck Cloud keeping jobs for it. */
async function setup() {
  const dir = await tempDir()
  const secrets = new Map<string, string>()
  const account = { signedIn: true, allowed: true }
  const phone: Device = { id: 'd1', name: 'iPhone', role: 'member', createdAt: '2027-01-01T00:00:00Z' }
  const devices = [phone]
  const waiting = new Map<string, string>()
  const answers = new Map<string, { state: string; blob?: string }>()
  const net = { down: false, loseAnswers: false, stuck: false, asked: 0 }
  const clock = { now: Date.parse('2027-01-02T10:00:00Z') }
  const dispatch = vi.fn(async (_c: string, _p: unknown, _ctx: unknown): Promise<IpcResult<unknown>> => ({ ok: true, data: { id: 's1' } }))
  const opts: InboxOptions = {
    file: join(dir, 'inbox.json'),
    secrets: { get: async (n) => secrets.get(n), set: async (n, v) => void secrets.set(n, v!) },
    cloud: {
      installId: () => 'core-1',
      isSignedIn: () => account.signedIn,
      allowed: () => account.allowed,
      api: async <T,>(method: string, path: string, body?: object): Promise<T> => {
        if (net.down) throw Object.assign(new Error('offline'), { code: 'cloud-unreachable' })
        if (method === 'GET') {
          net.asked += 1
          return { jobs: [...waiting].map(([id, blob]) => ({ id, blob })) } as T
        }
        const id = path.split('/')[3]!
        if (net.loseAnswers) throw Object.assign(new Error('offline'), { code: 'cloud-unreachable' })
        if (!waiting.has(id)) throw Object.assign(new Error('gone'), { code: 'not_found' })
        if (!net.stuck) waiting.delete(id)
        answers.set(id, body as never)
        return undefined as T
      }
    },
    devices: async () => [...devices],
    dispatch,
    push: vi.fn(),
    log: vi.fn(),
    now: () => clock.now
  }
  const inbox = new InboxService(opts)
  const key = (await inbox.keyFor('d1'))!
  const leave = (id: string, job: Partial<InboxJob> = {}, by: InboxKey = key) => void waiting.set(id, sealJob(by, id, { channel: 'agents:create', payload: { kind: 'claude-code', prompt: 'Tests' }, at: new Date(clock.now).toISOString(), ...job }, random))
  const answer = (id: string, by: InboxKey = key) => ({ state: answers.get(id)?.state, ...(openAnswer(by, id, answers.get(id)?.blob ?? '') ?? {}) })
  return { inbox, opts, key, secrets, account, devices, phone, waiting, answers, net, clock, dispatch, leave, answer }
}

afterEach(() => vi.useRealTimers())

describe('jobs a phone left while the computer was off', () => {
  it('run as that phone, and it hears which session it became', async () => {
    const t = await setup()
    t.leave('j1')
    t.leave('j2', { channel: 'agents:send', payload: { id: 's7', text: 'weiter' } })
    await t.inbox.look()
    expect(t.dispatch.mock.calls).toEqual([
      ['agents:create', { kind: 'claude-code', prompt: 'Tests' }, { transport: 'remote', deviceId: 'd1', role: 'member' }],
      ['agents:send', { id: 's7', text: 'weiter' }, { transport: 'remote', deviceId: 'd1', role: 'member' }]
    ])
    expect(t.answer('j1')).toEqual({ state: 'done', sessionId: 's1' })
    expect(t.answer('j2')).toEqual({ state: 'done', sessionId: 's7' })
    expect(t.opts.log).toHaveBeenCalledWith('d1', { device: 'iPhone', action: 'agents:create' })
    expect(t.opts.push).not.toHaveBeenCalled()
  })

  it('what the Router refuses is refused, and said: here, on the phone, by a push', async () => {
    const t = await setup()
    t.dispatch.mockResolvedValue({ ok: false, error: { code: 'remote-terminal-disabled', message: 'Remote shells are disabled' } })
    t.leave('j1')
    await t.inbox.look()
    expect(t.answer('j1')).toEqual({ state: 'failed', error: { code: 'remote-terminal-disabled', message: 'Remote shells are disabled' } })
    expect(t.opts.log).toHaveBeenCalledWith('d1', { device: 'iPhone', action: 'inbox-failed' })
    expect(t.opts.push).toHaveBeenCalledWith({ kind: 'agent_error', title: 'Mindeck', body: 'Remote shells are disabled' })
  })

  it('run once: an answer that got lost is sent again, the job is not done again', async () => {
    const t = await setup()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    t.leave('j1')
    t.net.loseAnswers = true
    await t.inbox.look()
    expect(warn).toHaveBeenCalledWith('[inbox]', 'offline')
    t.net.loseAnswers = false
    await new InboxService(t.opts).look()
    expect(t.dispatch).toHaveBeenCalledTimes(1)
    expect(t.answer('j1')).toEqual({ state: 'done', sessionId: 's1' })
    // Long forgotten by the cloud by now: so here too.
    t.clock.now += 31 * DAY
    t.leave('j1')
    await t.inbox.look()
    expect(t.dispatch).toHaveBeenCalledTimes(2)
  })

  it('one that was starting when Mindeck was closed is not started a second time', async () => {
    const t = await setup()
    t.leave('j1')
    t.dispatch.mockImplementation(() => new Promise(() => {}))
    void t.inbox.look()
    await vi.waitFor(() => expect(t.dispatch).toHaveBeenCalled())
    await new InboxService(t.opts).look()
    expect(t.dispatch).toHaveBeenCalledTimes(1)
    expect(t.answer('j1')).toMatchObject({ state: 'failed', error: { code: 'inbox-interrupted' } })
  })

  it('from a removed or unknown device, changed or passed off as another job: nothing runs', async () => {
    const t = await setup()
    t.leave('j1', {}, { core: 'core-1', key: Buffer.from(randomBytes(32)).toString('base64') })
    t.leave('j2')
    t.waiting.set('j3', t.waiting.get('j2')!)
    t.waiting.delete('j2')
    t.leave('j4', {}, { ...t.key, core: 'core-2' })
    await t.inbox.look()
    expect(t.answers).toEqual(new Map(['j1', 'j3', 'j4'].map((id) => [id, { state: 'failed' }])))
    // Removed: its key goes, and with the last one the asking.
    t.devices.splice(0)
    t.leave('j5')
    const asked = t.net.asked
    await t.inbox.look()
    expect(t.net.asked).toBe(asked)
    expect(t.secrets.get('inbox.keys')).toBe('{}')
    expect(t.dispatch).not.toHaveBeenCalled()
  })

  it('only agents are started this way, with a date, and nothing old', async () => {
    const t = await setup()
    t.leave('j1', { channel: 'terminal:create' as never })
    t.leave('j2', { at: 'gestern' })
    t.leave('j3', { at: new Date(t.clock.now - 16 * DAY).toISOString() })
    await t.inbox.look()
    expect(['j1', 'j2', 'j3'].map((id) => t.answer(id).error?.code)).toEqual(['bad-request', 'bad-request', 'inbox-expired'])
    expect(t.dispatch).not.toHaveBeenCalled()
  })

  it('waits for the account and the license; a job taken back meanwhile hurts nobody; a cloud that repeats itself ends', async () => {
    const t = await setup()
    t.leave('j1')
    t.account.allowed = false
    await t.inbox.look()
    t.account.allowed = true
    t.account.signedIn = false
    await t.inbox.look()
    expect(await t.inbox.keyFor('d1')).toBeNull()
    expect(t.net.asked).toBe(0)
    t.account.signedIn = true
    t.dispatch.mockImplementationOnce(async () => (t.waiting.delete('j1'), { ok: true, data: { id: 's1' } }))
    await t.inbox.look()
    expect(t.answers.size).toBe(0)
    t.net.stuck = true
    t.leave('j2')
    await t.inbox.look()
    expect(t.answer('j2').state).toBe('done')
  })

  it('a device keeps its key, and two that ask at once both get theirs', async () => {
    const t = await setup()
    t.devices.push({ ...t.phone, id: 'd2' })
    const [a, b] = await Promise.all([t.inbox.keyFor('d1'), t.inbox.keyFor('d2')])
    expect(a).toEqual(t.key)
    expect(b!.key).not.toBe(a!.key)
    expect(Object.keys(JSON.parse(t.secrets.get('inbox.keys')!) as object)).toEqual(['d1', 'd2'])
    expect(openAnswer(t.key, 'j1', 'AAAA')).toBeNull()
    // A keychain that said no once doesn't keep the next one from its key.
    const get = t.opts.secrets.get
    t.opts.secrets.get = async () => Promise.reject(new Error('locked'))
    await expect(t.inbox.keyFor('d3')).rejects.toThrow('locked')
    t.opts.secrets.get = get
    expect(await t.inbox.keyFor('d1')).toEqual(t.key)
  })

  it('looks at the start and every minute, one look at a time', async () => {
    vi.useFakeTimers()
    const t = await setup()
    t.inbox.start()
    expect(t.inbox.look()).toBe(t.inbox.look())
    await vi.advanceTimersByTimeAsync(10)
    expect(t.net.asked).toBe(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.net.asked).toBe(2)
    t.inbox.dispose()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(t.net.asked).toBe(2)
  })
})
