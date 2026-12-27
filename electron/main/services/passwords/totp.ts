import { createHmac } from 'node:crypto'

/** A verification-code setup: what authenticator apps read from the QR code. */
export interface OtpSetup {
  secret: Buffer
  digits: number
  period: number
  algorithm: 'sha1' | 'sha256' | 'sha512'
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

/** Base32 (RFC 4648) without padding, spaces or case; undefined when it is none. */
export function base32(text: string): Buffer | undefined {
  const clean = text.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase()
  if (!clean || /[^A-Z2-7]/.test(clean)) return undefined
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const c of clean) {
    value = (value << 5) | BASE32.indexOf(c)
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(out)
}

/**
 * A setup key as people paste it: an `otpauth://totp/…?secret=…` address (with
 * its digits, period and algorithm) or the bare key. Undefined when it is
 * neither (or a counter-based `hotp` one, which Mindeck does not keep).
 */
export function parseOtp(text: string): OtpSetup | undefined {
  const value = text.trim()
  if (!/^otpauth:/i.test(value)) {
    const secret = base32(value)
    return secret ? { secret, digits: 6, period: 30, algorithm: 'sha1' } : undefined
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  if (url.host.toLowerCase() !== 'totp') return undefined
  const secret = base32(url.searchParams.get('secret') ?? '')
  if (!secret) return undefined
  const digits = Number(url.searchParams.get('digits') ?? 6)
  const period = Number(url.searchParams.get('period') ?? 30)
  const algorithm = (url.searchParams.get('algorithm') ?? 'SHA1').toLowerCase()
  if (![6, 7, 8].includes(digits) || !Number.isInteger(period) || period < 1 || period > 300) return undefined
  if (algorithm !== 'sha1' && algorithm !== 'sha256' && algorithm !== 'sha512') return undefined
  return { secret, digits, period, algorithm }
}

/** The code at `now` (ms) and when it runs out (RFC 6238). */
export function totp(setup: OtpSetup, now: number): { code: string; expires: number } {
  const step = Math.floor(now / 1000 / setup.period)
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const mac = createHmac(setup.algorithm, setup.secret).update(counter).digest()
  const offset = mac[mac.length - 1] & 0x0f
  const number = (mac.readUInt32BE(offset) & 0x7fff_ffff) % 10 ** setup.digits
  return { code: String(number).padStart(setup.digits, '0'), expires: (step + 1) * setup.period * 1000 }
}
