/** Bytes and text, the same in Node, a browser and on the phone. */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const VALUES = new Uint8Array(128)
for (let i = 0; i < ALPHABET.length; i += 1) VALUES[ALPHABET.charCodeAt(i)] = i

export function toBase64(data: Uint8Array): string {
  const parts: string[] = []
  let out = ''
  for (let i = 0; i < data.length; i += 3) {
    const a = data[i]!
    const b = data[i + 1]
    const c = data[i + 2]
    out += ALPHABET[a >> 2]! + ALPHABET[((a & 3) << 4) | ((b ?? 0) >> 4)]! + (b === undefined ? '=' : ALPHABET[((b & 15) << 2) | ((c ?? 0) >> 6)]!) + (c === undefined ? '=' : ALPHABET[c & 63]!)
    if (out.length > 8192) {
      parts.push(out)
      out = ''
    }
  }
  return parts.join('') + out
}

export function fromBase64(text: string): Uint8Array {
  const clean = text.replace(/=+$/, '')
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let at = 0
  let bits = 0
  let held = 0
  for (let i = 0; i < clean.length; i += 1) {
    held = (held << 6) | VALUES[clean.charCodeAt(i) & 127]!
    bits += 6
    if (bits < 8) continue
    bits -= 8
    out[at++] = (held >> bits) & 255
  }
  return out
}

export const toBase64Url = (data: Uint8Array): string => toBase64(data).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

export const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)
export const fromUtf8 = (data: Uint8Array): string => new TextDecoder('utf-8', { ignoreBOM: true }).decode(data)
