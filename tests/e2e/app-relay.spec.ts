import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import type { Socket } from 'node:net'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { openAnswer, sealJob, type InboxKey } from '@shared/crypto/inbox'
import type { IpcResult } from '@shared/ipc/contract'
import type { AgentSession } from '@shared/types/agents'
import type { Project } from '@shared/types/project'
import type { Device, PairingCode, PairResult, ServerStatus } from '@shared/types/server'
import { expect, test as base } from './fixtures'
import { fakeCloud } from './fake-cloud'
import { openSettings } from './helpers'

const PORT = 7496
const test = base.extend<{ cloud: Awaited<ReturnType<typeof fakeCloud>> }>({
  cloud: async ({}, use) => {
    const cloud = await fakeCloud()
    await use(cloud)
    await cloud.close()
  },
  env: async ({ cloud }, use) => use({ MINDECK_CLOUD_URL: cloud.url })
})

/** The desktop itself, as its own window asks it. */
async function ask<T>(page: Page, channel: string, payload?: unknown): Promise<T> {
  const res = (await page.evaluate(([c, p]) => window.mindeck!.invoke(c as 'app:info', p as never), [channel, payload] as const)) as IpcResult<T>
  if (!res.ok) throw new Error(`${channel}: ${res.error.code} ${res.error.message}`)
  return res.data
}

test('away: a phone pairs and works through the cloud, which can read nothing; a job left while the computer was off starts once it is back', async ({ page, home, cloud, restart }) => {
  const root = join(home, 'shop')
  mkdirSync(root)
  writeFileSync(join(root, 'README.md'), '# Shop\n')
  const project = await ask<Project>(page, 'projects:add', { path: root })
  await ask(page, 'cloud:login', { email: 'e2e@mindeck.test', password: 'correct horse battery' })

  await openSettings(page, 'Phone & remote access')
  await page.getByText('Technical details').click()
  await page.getByLabel('Port').fill(String(PORT))
  await page.getByLabel('Port').blur()
  await page.getByLabel('Run the API server').check()
  await page.getByLabel('Encrypted (HTTPS)').check()
  await page.getByLabel('Allow remote shells').check()
  await page.getByLabel('Reachable while away').check()
  await expect(page.getByText('Reachable through Mindeck Cloud').first()).toBeVisible()
  const { tls } = await ask<ServerStatus>(page, 'server:status')
  const pin = tls!.fingerprint

  /** What the app does away from home: the core's own HTTPS through the relay, the certificate pinned. */
  const post = async <T>(path: string, body: unknown, token?: string): Promise<IpcResult<T>> => {
    const socket = await cloud.phone(pin)
    return new Promise((resolve, reject) => {
      const req = request({ createConnection: () => socket as Socket, path, method: 'POST', headers: { host: `127.0.0.1:${PORT}`, 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) } }, (res) => {
        let text = ''
        res.on('data', (part) => (text += part))
        res.on('end', () => resolve(JSON.parse(text) as IpcResult<T>))
      })
      req.on('error', reject)
      req.end(JSON.stringify(body ?? null))
    })
  }

  // Nobody gets in without a code, nor with another certificate in between.
  expect(await post('/api/rpc/projects:list', null)).toMatchObject({ ok: false })
  await expect(cloud.phone('00'.repeat(32))).rejects.toThrow('another certificate')

  const { code } = await ask<PairingCode>(page, 'server:createPairingCode', { role: 'admin' })
  const paired = await post<PairResult>('/api/pair', { code, name: 'E2E iPhone' })
  if (!paired.ok) throw new Error(paired.error.message)
  const { token } = paired.data
  const projects = await post<Project[]>('/api/rpc/projects:list', null, token)
  expect(projects.ok && projects.data.map((p) => p.name)).toEqual(['shop'])
  expect(await ask<Device[]>(page, 'server:devices')).toMatchObject([{ name: 'E2E iPhone', role: 'admin' }])
  // What went through the cloud: TLS, never a word of it.
  const passed = cloud.passed().toString('latin1')
  expect(passed.length).toBeGreaterThan(1000)
  for (const secret of [token, code, 'E2E iPhone', 'projects:list', root]) expect(passed).not.toContain(secret)

  // The key for later, over that connection. Then the computer goes off, and the phone leaves it a job.
  const key = await post<InboxKey>('/api/rpc/server:inboxKey', null, token)
  if (!key.ok) throw new Error(key.error.message)
  const id = randomUUID()
  const again = await (async () => {
    const back = restart()
    const payload = { kind: 'claude-code', projectId: project.id, prompt: 'Tidy up the README' }
    cloud.jobs.push({ id, blob: sealJob(key.data, id, { channel: 'agents:create', payload, at: new Date().toISOString() }, (n) => new Uint8Array(randomBytes(n))), state: 'waiting', result: null })
    return (await back).page
  })()

  await expect.poll(() => cloud.jobs[0]!.state, { timeout: 30_000 }).toBe('done')
  const answer = openAnswer(key.data, id, cloud.jobs[0]!.result!)
  const sessions = await ask<AgentSession[]>(again, 'agents:list')
  expect(sessions).toMatchObject([{ id: answer!.sessionId, projectId: project.id }])
  // The phone finds the computer again by itself: the link came back with it.
  await expect.poll(async () => (await post<Project[]>('/api/rpc/projects:list', null, token).catch(() => null))?.ok).toBe(true)
})
