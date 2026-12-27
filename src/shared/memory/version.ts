/**
 * Which version of a note's text this is: the same on the computer and on the phone, which keeps a copy
 * and asks "is it still the one I changed?" (`expectedHash`). Not for secrets: two 53-bit hashes (cyrb53)
 * tell a user's own versions apart, and need no crypto on the phone.
 */
export function textVersion(text: string): string {
  return `${text.length.toString(36)}-${cyrb53(text, 0)}${cyrb53(text, 1)}`
}

function cyrb53(text: string, seed: number): string {
  let a = 0xdeadbeef ^ seed
  let b = 0x41c6ce57 ^ seed
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 2654435761)
    b = Math.imul(b ^ c, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36).padStart(11, '0')
}
