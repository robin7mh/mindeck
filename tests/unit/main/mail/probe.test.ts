import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer, type Server, type Socket } from 'node:net'
import { dirname, join } from 'node:path'
import { createServer as createTlsServer, TLSSocket } from 'node:tls'
import { afterEach, describe, expect, it } from 'vitest'
import { probe } from '../../../../electron/main/services/mail/probe'

const require = createRequire(import.meta.url)
const certDir = join(dirname(require.resolve('hoodiecrow-imap/package.json')), 'cert')
const cert = readFileSync(join(certDir, 'server.crt'))
const key = readFileSync(join(certDir, 'server.key'))
const tls = { ca: cert }

const servers: Server[] = []

/** A TLS server that greets, then hangs up (the probe hanging up first is no error of the test's). */
function greets(greeting: string): Server {
  return createTlsServer({ key, cert }, (s) => {
    s.on('error', () => {})
    s.end(greeting)
  }).on('tlsClientError', () => {})
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))))
})

async function listen(server: Server): Promise<number> {
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return (server.address() as { port: number }).port
}

const pause = () => new Promise((r) => setTimeout(r, 30))
/** Each piece on its own, a moment apart (a line can come in several packets). */
async function pieces(socket: Socket, parts: string[]): Promise<void> {
  for (const [i, p] of parts.entries()) {
    if (i) await pause()
    if (socket.destroyed) return
    socket.write(p)
  }
}

/** A plain server answering lines (in pieces), upgrading to TLS after STARTTLS. */
function plain(greeting: string[], answers: Record<string, string[]>, upgrade = true): Server {
  return createServer((socket: Socket) => {
    let talking = pieces(socket, greeting)
    let buf = ''
    socket.on('data', (d) => {
      buf += d.toString()
      while (buf.includes('\r\n')) {
        const line = buf.slice(0, buf.indexOf('\r\n'))
        buf = buf.slice(buf.indexOf('\r\n') + 2)
        const answer = answers[line] ?? []
        const starttls = upgrade && /STARTTLS$/.test(line)
        talking = talking.then(async () => {
          await pieces(socket, answer)
          if (starttls) new TLSSocket(socket, { isServer: true, key, cert }).on('error', () => {})
        })
        if (starttls) socket.removeAllListeners('data')
      }
    })
    socket.on('error', () => {})
  })
}

describe('probe', () => {
  it('accepts a TLS server with a certificate for its name (IMAP and SMTP greetings)', async () => {
    for (const greeting of ['* OK ready\r\n', '220 smtp ready\r\n']) {
      const port = await listen(greets(greeting))
      expect(await probe({ host: 'localhost', port, security: 'tls' }, { tls })).toBe(true)
    }
  })

  it('refuses a certificate it can’t trust, a wrong greeting, a closed port and silence', async () => {
    const port = await listen(greets('* OK\r\n'))
    expect(await probe({ host: 'localhost', port, security: 'tls' })).toBe(false)
    const http = await listen(greets('HTTP/1.1 400\r\n'))
    expect(await probe({ host: 'localhost', port: http, security: 'tls' }, { tls })).toBe(false)
    const closed = await listen(createServer())
    await new Promise((r) => servers.pop()!.close(r))
    expect(await probe({ host: '127.0.0.1', port: closed, security: 'starttls' })).toBe(false)
    const silent = await listen(createServer((s) => s.on('error', () => {})))
    expect(await probe({ host: '127.0.0.1', port: silent, security: 'starttls' }, { timeoutMs: 50 })).toBe(false)
  })

  it('goes through SMTP’s STARTTLS, also when the lines come in pieces', async () => {
    const port = await listen(plain(['220 smtp', '.example ready\r\n'], { 'EHLO mindeck.local': ['250-smtp.example\r\n250-SIZE 1000\r\n', '250 STARTTLS\r\n'], STARTTLS: ['220 ', 'go ahead\r\n'] }))
    expect(await probe({ host: 'localhost', port, security: 'starttls' }, { tls })).toBe(true)
    // Untrusted after STARTTLS: refused (the plain socket closing too is no second answer).
    expect(await probe({ host: 'localhost', port, security: 'starttls' })).toBe(false)
  })

  it('goes through IMAP’s STARTTLS', async () => {
    const port = await listen(plain(['* OK IMAP ready\r\n'], { 'a STARTTLS': ['a OK begin TLS\r\n'] }))
    expect(await probe({ host: 'localhost', port, security: 'starttls' }, { tls })).toBe(true)
  })

  it('refuses a server without STARTTLS, one that won’t start it, and an unknown greeting', async () => {
    const noTls = await listen(plain(['220 ready\r\n'], { 'EHLO mindeck.local': ['250-x\r\n250 AUTH PLAIN\r\n'] }, false))
    expect(await probe({ host: '127.0.0.1', port: noTls, security: 'starttls' })).toBe(false)
    const refuses = await listen(plain(['220 ready\r\n'], { 'EHLO mindeck.local': ['250 STARTTLS\r\n'], STARTTLS: ['454 not now\r\n'] }, false))
    expect(await probe({ host: '127.0.0.1', port: refuses, security: 'starttls' })).toBe(false)
    const odd = await listen(plain(['SSH-2.0-OpenSSH\r\n'], {}, false))
    expect(await probe({ host: '127.0.0.1', port: odd, security: 'starttls' })).toBe(false)
  })
})
