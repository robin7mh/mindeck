import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { toBase64Url, utf8 } from './bytes'

/** Random bytes: Node's or the phone's own (there is no common one). */
export type Random = (length: number) => Uint8Array

const NONCE = 24

/**
 * What only holders of `key` can read or make (XChaCha20-Poly1305, a random nonce in front). `about`: what it is —
 * it opens only as that, so nobody in between can pass one thing off as another.
 */
export function seal(key: Uint8Array, data: Uint8Array, about: string, random: Random): Uint8Array {
  const nonce = random(NONCE)
  const sealed = xchacha20poly1305(key, nonce, utf8(about)).encrypt(data)
  const out = new Uint8Array(NONCE + sealed.length)
  out.set(nonce)
  out.set(sealed, NONCE)
  return out
}

/** Throws when the key is another one, or anything was changed. */
export function unseal(key: Uint8Array, sealed: Uint8Array, about: string): Uint8Array {
  return xchacha20poly1305(key, sealed.subarray(0, NONCE), utf8(about)).decrypt(sealed.subarray(NONCE))
}

/** A key of its own for each use of a secret. */
export const deriveKey = (secret: Uint8Array, use: string): Uint8Array => hkdf(sha256, secret, undefined, utf8(`mindeck ${use}`), 32)

/** A name that says nothing to who has not the key, and is the same on every device that has it. */
export const keyedName = (key: Uint8Array, text: string): string => toBase64Url(hmac(sha256, key, utf8(text)))

export const contentHash = (data: Uint8Array): string => toBase64Url(sha256(data).subarray(0, 18))
