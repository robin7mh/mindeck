import { Readable } from 'node:stream'
import type { ReadableStream as WebStream } from 'node:stream/web'
import type { FetchResponse } from '../services/browser/extensions/ExtensionService'

/** A download that ends as soon as it is bigger than `max` bytes — not only once all of it is in memory. */
export function limitedFetch(max: number, fetcher: (url: string) => Promise<Response> = (url) => globalThis.fetch(url)): (url: string) => Promise<FetchResponse> {
  return async (url) => {
    const res = await fetcher(url)
    const bytes = async (): Promise<Uint8Array<ArrayBuffer>> => {
      const parts: Buffer[] = []
      let size = 0
      // (Leaving the loop by an error cancels the download.)
      for await (const part of Readable.fromWeb((res.body ?? new Response('').body) as WebStream)) {
        size += part.length
        if (size > max) throw Object.assign(new Error(`The download is larger than ${Math.round(max / 1024 / 1024)} MB`), { code: 'too-large' })
        parts.push(part)
      }
      return new Uint8Array(Buffer.concat(parts, size))
    }
    return { ok: res.ok, status: res.status, arrayBuffer: async () => (await bytes()).buffer, text: async () => new TextDecoder().decode(await bytes()) }
  }
}
