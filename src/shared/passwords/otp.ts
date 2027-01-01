import { hmac } from '@noble/hashes/hmac.js'
import { sha1 } from '@noble/hashes/legacy.js'
import { sha256, sha512 } from '@noble/hashes/sha2.js'

/** A verification-code setup: what authenticator apps read from the QR code. */
export interface OtpSetup {
  secret: Uint8Array
  digits: number
  period: number
  algorithm: 'sha1' | 'sha256' | 'sha512'
}

const HASHES = { sha1, sha256, sha512 }
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

/** Base32 (RFC 4648) without padding, spaces or case; undefined when it is none. */
export function base32(text: string): Uint8Array | undefined {
  const clean = text.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase()
  if (!clean || /[^A-Z2-7]/.test(clean)) return undefined
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const c of clean) {
    value = ((value << 5) | BASE32.indexOf(c)) & 0xfff
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Uint8Array.from(out)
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
  // Taken apart by hand: a phone's URL reads the host of an address that is none of the web's in its own way.
  const parts = /^otpauth:\/\/totp(?:\/[^?#]*)?\?([^#]*)/i.exec(value)
  if (!parts) return undefined
  const params = new URLSearchParams(parts[1])
  const secret = base32(params.get('secret') ?? '')
  if (!secret) return undefined
  const digits = Number(params.get('digits') ?? 6)
  const period = Number(params.get('period') ?? 30)
  const algorithm = (params.get('algorithm') ?? 'SHA1').toLowerCase()
  if (![6, 7, 8].includes(digits) || !Number.isInteger(period) || period < 1 || period > 300) return undefined
  if (algorithm !== 'sha1' && algorithm !== 'sha256' && algorithm !== 'sha512') return undefined
  return { secret, digits, period, algorithm }
}

/** The code at `now` (ms) and when it runs out (RFC 6238). */
export function totp(setup: OtpSetup, now: number): { code: string; expires: number } {
  const step = Math.floor(now / 1000 / setup.period)
  const counter = new Uint8Array(8)
  const view = new DataView(counter.buffer)
  view.setUint32(0, Math.floor(step / 2 ** 32))
  view.setUint32(4, step >>> 0)
  const mac = hmac(HASHES[setup.algorithm], setup.secret, counter)
  const offset = mac[mac.length - 1]! & 0x0f
  const number = (new DataView(mac.buffer, mac.byteOffset).getUint32(offset) & 0x7fff_ffff) % 10 ** setup.digits
  return { code: String(number).padStart(setup.digits, '0'), expires: (step + 1) * setup.period * 1000 }
}
