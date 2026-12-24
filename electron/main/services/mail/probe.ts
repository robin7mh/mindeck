import { connect as netConnect, type Socket } from 'node:net'
import { connect as tlsConnect, type ConnectionOptions } from 'node:tls'
import type { MailServer } from '@shared/types/mail'

export interface ProbeOptions {
  timeoutMs?: number
  /** More for the TLS handshake (the tests' own CA). */
  tls?: ConnectionOptions
}

/**
 * Whether a mail server is there with a certificate valid for its name — TLS from the
 * start (993, 465) or upgraded with STARTTLS (IMAP 143, SMTP 587). Nothing is signed in:
 * how a guessed host is checked before the password goes to it.
 */
export function probe(server: MailServer, opts: ProbeOptions = {}): Promise<boolean> {
  return new Promise((resolve) => {
    const sockets: Socket[] = []
    // Called again (an error after the answer): resolved already, nothing more to close.
    const finish = (ok: boolean): void => {
      clearTimeout(timer)
      // The TLS socket before the one under it: the other way round crashes Node (26) with a segfault.
      for (const s of [...sockets].reverse()) s.destroy()
      resolve(ok)
    }
    const timer = setTimeout(() => finish(false), opts.timeoutMs ?? 5000)
    const secure = (socket?: Socket): Socket => {
      const s = tlsConnect({ ...opts.tls, host: server.host, port: server.port, servername: server.host, socket })
      sockets.push(s)
      // An invalid certificate ends in 'error' (rejectUnauthorized is never turned off).
      s.on('error', () => finish(false))
      return s
    }

    if (server.security === 'tls') {
      const s = secure()
      s.once('data', (chunk: Buffer) => finish(/^(\* OK|220)/.test(chunk.toString('latin1'))))
      return
    }

    const plain = netConnect({ host: server.host, port: server.port })
    sockets.push(plain)
    plain.on('error', () => finish(false))
    let seen = ''
    let step: 'greeting' | 'ehlo' | 'starttls' = 'greeting'
    const onData = (chunk: Buffer): void => {
      seen += chunk.toString('latin1')
      if (step === 'greeting') {
        if (!seen.includes('\n')) return
        const imap = seen.startsWith('* OK')
        if (!imap && !seen.startsWith('220')) return finish(false)
        seen = ''
        step = imap ? 'starttls' : 'ehlo'
        plain.write(imap ? 'a STARTTLS\r\n' : 'EHLO mindeck.local\r\n')
        return
      }
      if (step === 'ehlo') {
        if (!/^250 /m.test(seen)) return
        if (!/^250[ -]STARTTLS/im.test(seen)) return finish(false)
        seen = ''
        step = 'starttls'
        plain.write('STARTTLS\r\n')
        return
      }
      if (!seen.includes('\n')) return
      if (!/^(a OK|220)/.test(seen)) return finish(false)
      plain.off('data', onData)
      secure(plain).once('secureConnect', () => finish(true))
    }
    plain.on('data', onData)
  })
}
