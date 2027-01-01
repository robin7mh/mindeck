import { describe, expect, it } from 'vitest'
import { limitedFetch } from '../../../electron/main/lib/limitedFetch'

describe('limitedFetch', () => {
  it('hands a download over as text or bytes', async () => {
    const get = limitedFetch(10, async (url) => new Response(url === 'empty' ? null : 'grün', { status: url === 'gone' ? 404 : 200 }))
    expect(await (await get('a')).text()).toBe('grün')
    expect((await (await get('a')).arrayBuffer()).byteLength).toBe(5)
    expect(await (await get('empty')).text()).toBe('')
    expect(await get('gone')).toMatchObject({ ok: false, status: 404 })
  })

  it('stops one that gets too big, without loading the rest', async () => {
    let sent = 0
    let cancelled = false
    const endless = new ReadableStream<Uint8Array>({
      pull: (c) => {
        sent += 1
        c.enqueue(new Uint8Array(1024 * 1024))
      },
      cancel: () => {
        cancelled = true
      }
    })
    const res = await limitedFetch(3 * 1024 * 1024, async () => new Response(endless))('big')
    await expect(res.arrayBuffer()).rejects.toMatchObject({ code: 'too-large', message: 'The download is larger than 3 MB' })
    expect(sent).toBeLessThan(8)
    expect(cancelled).toBe(true)
  })

  it('takes the global fetch by itself', async () => {
    expect(await (await limitedFetch(100)('data:text/plain,hi')).text()).toBe('hi')
  })
})
