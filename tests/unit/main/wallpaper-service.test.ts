import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WallpaperFile, WallpaperPictures, WallpaperSource } from '../../../electron/main/platform/wallpaper'
import { WallpaperService } from '../../../electron/main/services/wallpaper/WallpaperService'

/** A desktop whose wallpaper the test sets: `file` where it lies, `probe` what the cheap look sees. */
function desktop(pictures: WallpaperPictures | null = { light: Buffer.from('L'), dark: Buffer.from('D') }) {
  const state = { file: { path: '/w/a.heic' } as WallpaperFile | null, probe: 'p1', pictures }
  const source: WallpaperSource & { [K in keyof WallpaperSource]: ReturnType<typeof vi.fn> } = {
    probe: vi.fn(async () => state.probe),
    locate: vi.fn(async () => state.file),
    render: vi.fn(async () => state.pictures)
  }
  const times = new Map<string, number>([['/w/a.heic', 1]])
  const stat = vi.fn(async (path: string) => {
    const t = times.get(path)
    if (t === undefined) throw Object.assign(new Error('gone'), { code: 'ENOENT' })
    return { mtimeMs: t, size: 10 }
  })
  const published: (string | null)[] = []
  const service = (opts: { intervalMs?: number; fullEvery?: number } = {}) => new WallpaperService({ source, publish: (id) => published.push(id), stat, ...opts })
  return { state, source, times, stat, published, service }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('the wallpaper for the phones', () => {
  it('none on a server: no source, nothing to give and nothing to watch', async () => {
    const service = new WallpaperService({ publish: vi.fn(), stat: vi.fn() })
    expect(await service.get()).toBeNull()
    vi.useFakeTimers()
    service.watch(true)
    expect(vi.getTimerCount()).toBe(0)
    service.dispose()
  })

  it('made once when a phone first asks — light and dark — and only the id for a phone that has it', async () => {
    const d = desktop()
    const s = d.service()
    const first = await s.get()
    expect(first).toEqual({ id: expect.stringMatching(/^[0-9a-f]{16}$/), light: Buffer.from('L').toString('base64'), dark: Buffer.from('D').toString('base64') })
    const id = (first as { id: string }).id
    expect(await s.get(id)).toEqual({ id, unchanged: true })
    // A second phone without it: the same pictures, not made again.
    expect(await s.get('older')).toEqual(first)
    expect(d.source.render).toHaveBeenCalledTimes(1)
    // The first look tells nobody.
    expect(d.published).toEqual([])
  })

  it('one picture for both modes; none where there is no wallpaper or it can’t be read', async () => {
    const d = desktop({ light: Buffer.from('only') })
    const s = d.service()
    expect(await s.get()).toEqual({ id: expect.any(String), light: Buffer.from('only').toString('base64') })
    // A video or an unknown format.
    d.state.file = { path: '/w/b.mov' }
    d.state.pictures = null
    expect(await s.get()).toBeNull()
    // A picture that fails to render counts as unreadable too.
    d.state.file = { path: '/w/c.png' }
    d.source.render.mockRejectedValueOnce(new Error('ImageIO'))
    expect(await s.get()).toBeNull()
    // A plain color: no picture at all.
    d.state.file = null
    expect(await s.get()).toBeNull()
    expect(d.published).toEqual([expect.any(String), expect.any(String), null])
    // A picture again after none: everyone hears of it.
    d.state.file = { path: '/w/a.heic' }
    d.state.pictures = { light: Buffer.from('back') }
    expect(await s.get()).toMatchObject({ light: Buffer.from('back').toString('base64') })
    expect(d.published).toHaveLength(4)
  })

  it('a new picture under the same name, or GNOME’s dark one, is a new id; a file that is gone counts by its name', async () => {
    const d = desktop()
    const s = d.service()
    const a = ((await s.get()) as { id: string }).id
    d.times.set('/w/a.heic', 2)
    const b = ((await s.get()) as { id: string }).id
    expect(b).not.toBe(a)
    d.state.file = { path: '/w/a.heic', dark: '/w/a-dark.heic' }
    const c = ((await s.get()) as { id: string }).id
    expect(c).not.toBe(b)
    d.times.delete('/w/a.heic')
    const gone = ((await s.get()) as { id: string }).id
    expect(gone).not.toBe(c)
    expect(d.published).toEqual([b, c, gone])
  })

  it('watched while Transparent is the look: a cheap probe, the full look when it moved or once a minute', async () => {
    vi.useFakeTimers()
    const d = desktop()
    const s = d.service()
    s.watch(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(d.source.probe).toHaveBeenCalledTimes(1)
    expect(d.source.locate).toHaveBeenCalledTimes(1)
    expect(d.published).toEqual([])
    // Nothing moved: only the probe.
    await vi.advanceTimersByTimeAsync(5_000)
    expect(d.source.probe).toHaveBeenCalledTimes(2)
    expect(d.source.locate).toHaveBeenCalledTimes(1)
    // The wallpaper changes: every device hears of it within a probe.
    d.state.probe = 'p2'
    d.state.file = { path: '/w/new.jpg' }
    await vi.advanceTimersByTimeAsync(5_000)
    expect(d.published).toEqual([expect.any(String)])
    // The same file name changed under the probe's nose: the minute's full look finds it.
    d.times.set('/w/new.jpg', 7)
    await vi.advanceTimersByTimeAsync(5_000 * 9)
    expect(d.published).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(d.published).toHaveLength(2)
    // Gone to a plain color: null.
    d.state.probe = 'p3'
    d.state.file = null
    await vi.advanceTimersByTimeAsync(5_000)
    expect(d.published.at(-1)).toBeNull()
    // Asked again: no second timer. Off: nothing runs.
    s.watch(true)
    expect(vi.getTimerCount()).toBe(1)
    s.watch(false)
    expect(vi.getTimerCount()).toBe(0)
    s.watch(false)
    const probes = d.source.probe.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(d.source.probe).toHaveBeenCalledTimes(probes)
  })

  it('never two looks at once, and a probe that fails just waits for the next', async () => {
    vi.useFakeTimers()
    const d = desktop()
    let answer!: (probe: string) => void
    d.source.probe.mockImplementationOnce(() => new Promise<string>((r) => (answer = r)))
    const s = d.service({ intervalMs: 1_000, fullEvery: 100 })
    s.watch(true)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(d.source.probe).toHaveBeenCalledTimes(1)
    answer('p1')
    await vi.advanceTimersByTimeAsync(0)
    expect(d.source.locate).toHaveBeenCalledTimes(1)
    d.source.probe.mockRejectedValueOnce(new Error('stat'))
    await vi.advanceTimersByTimeAsync(1_000)
    d.state.probe = 'p2'
    d.state.file = { path: '/w/b.png' }
    d.times.set('/w/b.png', 3)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(d.published).toEqual([expect.any(String)])
    s.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })
})
