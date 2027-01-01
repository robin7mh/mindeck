import { generateKeyPairSync, randomBytes, sign, createHash, type KeyObject } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { connect as tlsConnect, type TLSSocket } from 'node:tls'
import { WebSocket, WebSocketServer, createWebSocketStream } from 'ws'

interface Job {
  id: string
  blob: string
  state: 'waiting' | 'done' | 'failed'
  result: string | null
}

const json = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
  let text = ''
  for await (const part of req) text += part
  return text ? (JSON.parse(text) as Record<string, unknown>) : {}
}

/**
 * A stand-in for Mindeck Cloud, as far as away access and jobs for later need it: one account with a lifetime
 * license, the relay (it pairs up two WebSockets and passes bytes on) and the inbox. What passed through the relay is
 * kept, so a test can look for what must not be readable there.
 */
export async function fakeCloud() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const kid = keyId(publicKey)
  const jobs: Job[] = []
  const passed: Buffer[] = []
  const pipes = new Map<string, (ws: WebSocket) => void>()
  let core: WebSocket | null = null

  const signed = (claims: object) => {
    const head = `mindeck1.${Buffer.from(JSON.stringify({ ...claims, kid })).toString('base64url')}`
    return `${head}.${sign(null, Buffer.from(head), privateKey).toString('base64url')}`
  }
  const user = { id: 'u1', email: 'e2e@mindeck.test', name: 'E2E' }
  const license = { plan: 'lifetime', trial: { limitSeconds: 25_200, usedSeconds: 0, remainingSeconds: 25_200 } }

  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://cloud').pathname
    const body = await json(req)
    const send = (data: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data))
    if (path === '/v1/meta') {
      const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
      return send({ webUrl: 'https://mindeck.test', entitlementPublicKey: pem, entitlementKeys: [{ kid, publicKey: pem, active: true }], revokedKeyIds: [] })
    }
    if (path === '/v1/auth/login') return send({ user, license, session: { token: 'session-of-the-core' } })
    if (req.headers.authorization !== 'Bearer session-of-the-core') return send({ error: { code: 'unauthorized' } }, 401)
    if (path === '/v1/me') return send({ user, license })
    if (path === '/v1/license/heartbeat') {
      const iat = Math.floor(Date.now() / 1000)
      return send({ license, entitlement: { token: signed({ sub: user.id, email: user.email, plan: 'lifetime', active: true, reason: 'ok', rem: 0, iat, exp: iat + 3600 }) }, nextHeartbeatSeconds: 900 })
    }
    if (path === '/v1/inbox' && req.method === 'GET') return send({ jobs: jobs.filter((j) => j.state === 'waiting').map(({ id, blob }) => ({ id, blob })) })
    const answered = /^\/v1\/inbox\/([^/]+)\/result$/.exec(path)
    const job = answered && jobs.find((j) => j.id === answered[1])
    if (job) {
      Object.assign(job, { state: body.state, result: (body.blob as string | undefined) ?? null })
      return send({ ok: true })
    }
    return send({ error: { code: 'not_found' } }, 404)
  })

  const sockets = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://cloud')
    if (req.headers.authorization !== 'Bearer session-of-the-core') return void socket.destroy()
    sockets.handleUpgrade(req, socket, head, (ws) => {
      if (url.pathname === '/v1/relay/core') {
        core = ws
        ws.on('close', () => core === ws && (core = null))
        return ws.send(JSON.stringify({ t: 'ready' }))
      }
      const take = pipes.get(url.searchParams.get('pipe') ?? '')
      if (take) take(ws)
      else ws.close()
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))

  /** A phone somewhere else: a pipe to the core, TLS through it. `fingerprint`: what the phone pinned at pairing. */
  const phone = async (fingerprint: string): Promise<TLSSocket> => {
    if (!core) throw new Error('the core is not connected')
    const id = randomBytes(16).toString('hex')
    const accepted = new Promise<WebSocket>((done) => pipes.set(id, done))
    core.send(JSON.stringify({ t: 'open', pipe: id }))
    const pipe: Duplex = createWebSocketStream(await accepted)
    pipe.on('error', () => {})
    pipe.on('data', (part: Buffer) => passed.push(part))
    return new Promise((resolve, reject) => {
      const tls = tlsConnect({ socket: pipe, rejectUnauthorized: false }, () => {
        const shown = tls.getPeerX509Certificate()?.fingerprint256.replaceAll(':', '').toLowerCase()
        if (shown === fingerprint.replaceAll(':', '').toLowerCase()) return resolve(tls)
        tls.destroy()
        reject(new Error(`another certificate: ${shown}`))
      })
      tls.on('error', reject)
    })
  }

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    jobs,
    phone,
    passed: () => Buffer.concat(passed),
    close: () =>
      new Promise<void>((done) => {
        for (const ws of sockets.clients) ws.terminate()
        server.closeAllConnections()
        server.close(() => done())
      })
  }
}

/** As the cloud names its keys (`keyId` in both repos). */
const keyId = (key: KeyObject): string => createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('base64url').slice(0, 16)
