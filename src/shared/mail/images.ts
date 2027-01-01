import { REMOTE_SRC } from './html'
import { toBase64 } from '../crypto/bytes'

export interface ImageOptions {
  fetch?: typeof fetch
  /** At most this many images per mail. */
  max?: number
  maxBytes?: number
  timeoutMs?: number
}

/** Addresses on this machine or its network: a mail must not make the core fetch from them. */
export function privateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '')
  // IPv6 literals: loopback, unique-local, link-local, and IPv4 inside IPv6.
  if (h.includes(':')) return h === '::1' || h === '::' || /^f[cd]/.test(h) || h.startsWith('fe80:') || h.startsWith('::ffff:')
  return (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    /^(0|10|127)\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)
  )
}

const unescape = (v: string): string => v.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")

/**
 * A mail's remote images, fetched by the core and put in as data: URLs — the app's
 * frame loads nothing from outside, and the sender learns nothing about the device.
 * Only http(s) images from public addresses; one that fails just stays out.
 */
export async function inlineImages(html: string, opts: ImageOptions = {}): Promise<string> {
  const fetcher = opts.fetch ?? fetch
  const pattern = new RegExp(`${REMOTE_SRC}="([^"]*)"`, 'g')
  const urls = [...new Set([...html.matchAll(pattern)].map((m) => m[1]))].slice(0, opts.max ?? 40)
  const maxBytes = opts.maxBytes ?? 5 * 1024 * 1024
  const loaded = new Map<string, string>()
  const load = async (raw: string): Promise<void> => {
    try {
      const url = new URL(unescape(raw))
      if (!/^https?:$/.test(url.protocol) || privateHost(url.hostname)) return
      const res = await fetcher(url, { signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000), redirect: 'follow' })
      const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
      if (!res.ok || !type.startsWith('image/') || Number(res.headers.get('content-length') ?? 0) > maxBytes) return
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.length > maxBytes) return
      loaded.set(raw, `data:${type};base64,${toBase64(bytes)}`)
    } catch {
      // not there, too slow, not an address: the image stays out
    }
  }
  // Six at a time, like a browser per host.
  for (let i = 0; i < urls.length; i += 6) await Promise.all(urls.slice(i, i + 6).map(load))
  return html.replace(pattern, (whole, raw: string) => {
    const data = loaded.get(raw)
    return data ? `src="${data}"` : whole
  })
}
