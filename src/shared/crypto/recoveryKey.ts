import { sha256 } from '@noble/hashes/sha2.js'

/** Without letters that look like a digit (Crockford's base 32). */
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const SECRET_BYTES = 16
const CHECK_BITS = 12
const LENGTH = (SECRET_BYTES * 8 + CHECK_BITS) / 5

const checkOf = (secret: Uint8Array): number => {
  const h = sha256(secret)
  return (h[0]! << 4) | (h[1]! >> 4)
}

/** The synced memory's secret as a person keeps it: 28 letters and digits in groups of four; a typo is noticed. */
export function recoveryKey(secret: Uint8Array): string {
  let bits = ''
  for (const b of secret) bits += b.toString(2).padStart(8, '0')
  bits += checkOf(secret).toString(2).padStart(CHECK_BITS, '0')
  let out = ''
  for (let i = 0; i < bits.length; i += 5) out += LETTERS[parseInt(bits.slice(i, i + 5), 2)]!
  return out.match(/.{4}/g)!.join('-')
}

/** The secret, or null when that is no recovery key (or a letter is wrong). Case, spaces and dashes don't matter. */
export function readRecoveryKey(text: string): Uint8Array | null {
  const clean = text.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  if (clean.length !== LENGTH) return null
  let bits = ''
  for (const c of clean) {
    const v = LETTERS.indexOf(c)
    if (v < 0) return null
    bits += v.toString(2).padStart(5, '0')
  }
  const secret = new Uint8Array(SECRET_BYTES)
  for (let i = 0; i < SECRET_BYTES; i += 1) secret[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2)
  return parseInt(bits.slice(SECRET_BYTES * 8), 2) === checkOf(secret) ? secret : null
}
