import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicState } from '@shared/types/music'

const proc = vi.hoisted(() => ({ execFile: vi.fn(), spawn: vi.fn() }))
vi.mock('node:child_process', async (original) => ({ ...(await original<typeof import('node:child_process')>()), ...proc }))

import { mediaRemoteAdapter, type Adapter } from '../../../electron/main/services/music/adapter'
import { MusicApps, osascript, scriptable, spotifyTarget } from '../../../electron/main/services/music/apps'
import { DUCK_MS, MusicService, RESUME_MS } from '../../../electron/main/services/music/MusicService'
import { registerMusicIpc } from '../../../electron/ipc/music.ipc'
import type { Router } from '../../../electron/ipc/router'

type Done = (err: Error | null, stdout?: string, stderr?: string) => void
const answer = (err: Error | null, stdout = '', stderr = '') => proc.execFile.mockImplementation((_f: string, _a: string[], _o: unknown, done: Done) => done(err, stdout, stderr))

function child() {
  const c = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill: vi.fn() })
  proc.spawn.mockReturnValue(c)
  return c
}

describe('mediaRemoteAdapter', () => {
  it('runs perl with the framework: test, send, seek', async () => {
    answer(null)
    const adapter = mediaRemoteAdapter('/m')
    expect(await adapter.test()).toBe(true)
    await adapter.send(2)
    await adapter.seek(1.5)
    expect(proc.execFile.mock.calls.map((c) => [c[0], (c[1] as string[]).slice(2)])).toEqual([
      ['/usr/bin/perl', ['/m/MediaRemoteAdapterTestClient', 'test']],
      ['/usr/bin/perl', ['send', '2']],
      ['/usr/bin/perl', ['seek', '1500000']]
    ])
    answer(new Error('no'))
    expect(await adapter.test()).toBe(false)
    await expect(adapter.send(2)).rejects.toThrow('no')
  })

  it('hands on the stream line by line and reports its end once — not one it stopped', () => {
    const c = child()
    const lines: string[] = []
    const exit = vi.fn()
    mediaRemoteAdapter('/m').stream((l) => lines.push(l), exit)
    c.stdout.write('{"a":')
    c.stdout.write('1}\n\n{"b":2}\nrest')
    expect(lines).toEqual(['{"a":1}', '{"b":2}'])
    c.emit('error', new Error('gone'))
    c.emit('exit')
    expect(exit).toHaveBeenCalledTimes(1)

    const other = child()
    const stop = mediaRemoteAdapter('/m').stream(() => {}, exit)
    stop()
    other.emit('exit')
    expect(other.kill).toHaveBeenCalled()
    expect(exit).toHaveBeenCalledTimes(1)
  })
})

describe('AppleScript', () => {
  it('runs a script with its arguments, and names a refusal', async () => {
    answer(null, 'out\n')
    expect(await osascript('s', ['a'])).toBe('out')
    expect(proc.execFile.mock.calls[0][1]).toEqual(['-e', 's', 'a'])
    answer(new Error('x'), '', 'execution error: Not authorised (-1743)')
    await expect(osascript('s', [])).rejects.toMatchObject({ code: 'music-not-allowed' })
    answer(new Error('boom'))
    await expect(osascript('s', [])).rejects.toMatchObject({ code: 'music-failed', message: 'boom' })
  })

  it('tells Spotify and Music what to do; values travel as arguments', async () => {
    const run = vi.fn(async (_script: string, _args: string[]) => '40')
    const apps = new MusicApps(run)
    await apps.start('spotify', 'spotify:playlist:1')
    await apps.start('music', 'Focus')
    await apps.play('spotify')
    await apps.pause('music')
    expect(await apps.volume('spotify')).toBe(40)
    await apps.setVolume('music', 12.6)
    expect(run.mock.calls.map((c) => [c[0].split('\n')[2], c[1]])).toEqual([
      ['play track (item 1 of argv)', ['spotify:playlist:1']],
      ['play playlist (item 1 of argv)', ['Focus']],
      ['play', []],
      ['pause', []],
      ['return sound volume', []],
      ['set sound volume to (item 1 of argv as integer)', ['13']]
    ])
    run.mockResolvedValueOnce('A\nB\n')
    expect(await apps.playlists()).toEqual(['A', 'B'])
    expect(new MusicApps()).toBeInstanceOf(MusicApps)
  })

  it('knows its apps and reads Spotify links', () => {
    expect(scriptable('com.spotify.client')).toBe('spotify')
    expect(scriptable('com.apple.Safari')).toBeUndefined()
    expect(spotifyTarget(' spotify:album:Ab1 ')).toBe('spotify:album:Ab1')
    expect(spotifyTarget('https://open.spotify.com/intl-de/playlist/37i9?si=x')).toBe('spotify:playlist:37i9')
    expect(spotifyTarget('https://open.spotify.com/track/9')).toBe('spotify:track:9')
    expect(spotifyTarget('https://evil.example/playlist/1')).toBeUndefined()
  })
})

describe('MusicService', () => {
  let dir: string
  let line: (l: string) => void
  let ended: () => void
  let works: boolean
  let services: MusicService[]
  const stop = vi.fn()
  const adapter = {
    test: vi.fn<Adapter['test']>(),
    stream: vi.fn<Adapter['stream']>(),
    send: vi.fn<Adapter['send']>(),
    seek: vi.fn<Adapter['seek']>()
  }
  const apps = { start: vi.fn(), play: vi.fn(), pause: vi.fn(), volume: vi.fn(), setVolume: vi.fn(), playlists: vi.fn() }
  const publish = vi.fn<(s: MusicState) => void>()
  const openApp = vi.fn(async () => {})

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mindeck-music-'))
    works = true
    services = []
    adapter.test.mockImplementation(async () => works)
    adapter.stream.mockImplementation((onLine: (l: string) => void, onExit: () => void) => {
      line = onLine
      ended = onExit
      return stop
    })
    for (const f of [adapter.send, adapter.seek, apps.start, apps.play, apps.pause, apps.setVolume]) f.mockResolvedValue(undefined)
    apps.volume.mockResolvedValue(80)
    apps.playlists.mockResolvedValue(['Focus'])
  })
  afterEach(async () => {
    vi.useRealTimers()
    await Promise.all(services.map((s) => s.dispose()))
    await rm(dir, { recursive: true, force: true })
  })

  async function start(over: Partial<ConstructorParameters<typeof MusicService>[0]> = {}) {
    const service = new MusicService({ file: join(dir, 'music.json'), adapter, apps: apps as unknown as MusicApps, publish, openApp, ...over })
    services.push(service)
    await service.init()
    await new Promise((r) => setImmediate(r))
    return service
  }
  const data = (payload: object, diff = false) => line(JSON.stringify({ type: 'data', diff, payload }))
  const song = (app = 'com.spotify.client', playing = true) => ({ bundleIdentifier: app, title: 'Song', artist: 'Band', album: 'LP', playing, duration: 200, elapsedTime: 10, timestamp: '2026-12-27T10:00:00Z' })

  it('is unavailable without an adapter, or when macOS no longer answers', async () => {
    const none = await start({ adapter: undefined, apps: undefined })
    expect(none.state()).toMatchObject({ available: false, now: null })
    await expect(none.command('toggle')).rejects.toMatchObject({ code: 'music-unavailable' })
    await none.startSoundtrack('p')
    works = false
    expect((await start()).state().available).toBe(false)
    expect(adapter.stream).not.toHaveBeenCalled()
  })

  it('reads what plays, merges the changes and keeps the cover apart', async () => {
    const s = await start()
    expect(s.state().available).toBe(true)
    line('nonsense')
    line(JSON.stringify({ type: 'other' }))
    data({ ...song('com.apple.WebKit.GPU'), parentApplicationBundleIdentifier: 'com.apple.Safari', artworkData: 'QUJD', artworkMimeType: 'image/png', supportedCommands: [{ id: 2 }, { id: 4 }, { id: 5, enabled: false }, { id: 24 }] })
    const now = s.state().now!
    expect(now).toMatchObject({ title: 'Song', app: 'com.apple.Safari', appName: 'Safari', canNext: true, canPrevious: false, canSeek: true, position: 10, at: Date.parse('2026-12-27T10:00:00Z') })
    expect(s.artwork(now.artworkId!)).toBe('data:image/png;base64,QUJD')
    expect(s.artwork('old')).toBeNull()

    data({ playing: false }, true)
    expect(s.state().now).toMatchObject({ title: 'Song', playing: false, artworkId: now.artworkId })
    data({ artworkData: 'REVG', artworkMimeType: 'text/html' }, true)
    expect(s.artwork(s.state().now!.artworkId!)).toBe('data:image/jpeg;base64,REVG')

    // a source that says little: a live stream of an app nobody has a name for
    data({ bundleIdentifier: 'org.example.radio', title: 'Live', timestamp: 'never', duration: 'x', elapsedTime: Infinity })
    expect(s.state().now).toMatchObject({ artist: '', appName: 'radio', duration: 0, position: 0, canNext: true, canSeek: false, artworkId: undefined })
    data({ title: 'x' })
    expect(s.state().now).toMatchObject({ app: '', appName: '' })
    data({})
    expect(s.state().now).toBeNull()
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ now: null }))
  })

  it('starts the stream again when it ends, and gives up after a few tries', async () => {
    const s = await start()
    vi.useFakeTimers()
    data(song())
    for (const wait of [1000, 5000, 30_000]) {
      ended()
      expect(s.state().now).toBeNull()
      vi.advanceTimersByTime(wait)
    }
    expect(adapter.stream).toHaveBeenCalledTimes(4)
    ended()
    expect(s.state().available).toBe(false)
  })

  it('steers, seeks, sets the volume of Spotify and Music only, and brings the app up', async () => {
    const s = await start()
    expect(await s.volume()).toBeNull()
    await s.open()
    data(song())
    await s.command('next')
    await s.command('previous')
    await s.seek(30)
    expect(adapter.send.mock.calls).toEqual([[4], [5]])
    expect(adapter.seek).toHaveBeenCalledWith(30)
    expect(await s.volume()).toBe(80)
    expect(await s.volume(20)).toBe(20)
    expect(apps.setVolume).toHaveBeenCalledWith('spotify', 20)
    await s.open()
    expect(openApp).toHaveBeenCalledWith('com.spotify.client')
    data(song('com.apple.Safari'))
    expect(await s.volume(10)).toBeNull()
    expect(await s.playlists()).toEqual(['Focus'])
  })

  it('keeps favorites and project soundtracks in a file, and starts them', async () => {
    const s = await start()
    await expect(s.addFavorite({ app: 'spotify', name: 'x', target: 'nope' })).rejects.toMatchObject({ code: 'music-bad-link' })
    const a = await s.addFavorite({ app: 'spotify', name: ' ', target: 'https://open.spotify.com/playlist/1' })
    expect(a).toMatchObject({ name: 'spotify:playlist:1', target: 'spotify:playlist:1' })
    const b = await s.addFavorite({ app: 'music', name: 'Deep', target: ' Deep Work ' })
    expect(await s.addFavorite({ app: 'music', name: 'Renamed', target: 'Deep Work' })).toMatchObject({ id: b.id, name: 'Renamed' })
    await s.setSoundtrack('p1', a.id)
    await s.setSoundtrack('p2', b.id)
    await s.setSoundtrack('p3', 'gone')
    await s.setOptions({ duck: true })
    expect(JSON.parse(await readFile(join(dir, 'music.json'), 'utf8'))).toMatchObject({ soundtracks: { p1: a.id, p2: b.id }, options: { single: false, duck: true } })

    const again = await start()
    expect(again.state().favorites.map((f) => f.name)).toEqual(['spotify:playlist:1', 'Renamed'])
    await again.play(a.id)
    expect(apps.start).toHaveBeenCalledWith('spotify', 'spotify:playlist:1')
    await expect(again.play('gone')).rejects.toMatchObject({ code: 'music-no-favorite' })

    apps.start.mockClear()
    await again.startSoundtrack('p2')
    expect(apps.start).toHaveBeenCalledWith('music', 'Deep Work')
    apps.start.mockClear()
    data(song())
    await again.startSoundtrack('p2') // something plays: it stays
    await again.startSoundtrack('other')
    expect(apps.start).not.toHaveBeenCalled()

    await again.removeFavorite(a.id)
    await again.setSoundtrack('p2', null)
    expect(again.state()).toMatchObject({ soundtracks: {}, favorites: [{ id: b.id }] })
  })

  it('never two at once: pauses Spotify for a video and goes on once it is quiet', async () => {
    const s = await start()
    data(song())
    data(song('com.apple.Safari'))
    expect(apps.pause).not.toHaveBeenCalled() // off by default
    await s.setOptions({ single: true })
    vi.useFakeTimers()

    data(song())
    data(song('com.apple.Safari'))
    expect(apps.pause).toHaveBeenCalledWith('spotify')
    data(song('com.apple.Safari', false))
    vi.advanceTimersByTime(RESUME_MS - 1)
    data(song('com.apple.Safari')) // the next video: still theirs
    vi.advanceTimersByTime(RESUME_MS)
    expect(apps.play).not.toHaveBeenCalled()
    data(song('com.apple.Safari', false))
    data({})
    vi.advanceTimersByTime(RESUME_MS)
    expect(apps.play).toHaveBeenCalledWith('spotify')

    // one music app taking over from another: pause it, nothing to resume
    apps.play.mockClear()
    data(song())
    data(song('com.apple.Music'))
    data(song('com.apple.Music', false))
    vi.advanceTimersByTime(RESUME_MS)
    expect(apps.pause).toHaveBeenLastCalledWith('spotify')
    expect(apps.play).not.toHaveBeenCalled()
    data(song())
    data(song())

    // what the user does themselves cancels the plan — so does switching it off, or a refused pause
    for (const cancel of [() => s.command('toggle'), () => s.setOptions({ single: false })]) {
      await s.setOptions({ single: true })
      data(song())
      data(song('com.apple.Safari'))
      data(song('com.apple.Safari', false))
      await cancel()
      vi.advanceTimersByTime(RESUME_MS)
    }
    await s.setOptions({ single: true })
    apps.pause.mockRejectedValueOnce(new Error('no'))
    data(song())
    data(song('com.apple.Safari'))
    await vi.advanceTimersByTimeAsync(0)
    data(song('com.apple.Safari', false))
    vi.advanceTimersByTime(RESUME_MS)
    expect(apps.play).not.toHaveBeenCalled()

    // refusals don't throw
    apps.pause.mockRejectedValueOnce(new Error('no'))
    data(song())
    data(song('com.apple.Music'))
    apps.play.mockRejectedValueOnce(new Error('no'))
    data(song())
    data(song('com.apple.Safari'))
    data({})
    await vi.advanceTimersByTimeAsync(RESUME_MS)
    expect(apps.play).toHaveBeenCalledTimes(1)
  })

  it('gets quieter for a moment when an agent needs the user', async () => {
    const s = await start()
    data(song())
    await s.duck()
    expect(apps.volume).not.toHaveBeenCalled() // off by default
    await s.setOptions({ duck: true })
    vi.useFakeTimers()
    await s.duck()
    await s.duck() // already quiet
    expect(apps.setVolume.mock.calls).toEqual([['spotify', 24]])
    apps.setVolume.mockRejectedValueOnce(new Error('no'))
    await vi.advanceTimersByTimeAsync(DUCK_MS)
    expect(apps.setVolume).toHaveBeenLastCalledWith('spotify', 80)
    apps.volume.mockRejectedValueOnce(new Error('no'))
    await s.duck()
    data(song('com.apple.Safari'))
    await s.duck()
    expect(apps.setVolume).toHaveBeenCalledTimes(2)
  })

  it('a favorite that can’t be written is reported, and doesn’t hold up the quit', async () => {
    const s = await start({ file: join(dir, 'music.json', 'sub', 'music.json') })
    await writeFile(join(dir, 'music.json'), 'a file where a folder would have to be')
    await expect(s.addFavorite({ app: 'music', name: 'n', target: 't' })).rejects.toThrow()
    await s.dispose()
  })

  it('goes over IPC', async () => {
    const s = await start()
    const routes = new Map<string, (p: never) => unknown>()
    registerMusicIpc({ register: (name: string, run: (p: never) => unknown) => routes.set(name, run) } as unknown as Router, s)
    data(song())
    const call = (name: string, payload?: object) => routes.get(`music:${name}`)!(payload as never)
    expect(call('state')).toMatchObject({ available: true })
    expect(call('artwork', { id: 'x' })).toBeNull()
    await call('command', { command: 'toggle' })
    await call('seek', { seconds: 1 })
    await call('volume', {})
    await call('open')
    await call('playlists')
    const favorite = (await call('addFavorite', { app: 'music', name: 'n', target: 't' })) as { id: string }
    await call('play', { id: favorite.id })
    await call('setSoundtrack', { projectId: 'p', favoriteId: favorite.id })
    await call('startSoundtrack', { projectId: 'p' })
    await call('setOptions', { duck: true })
    await call('removeFavorite', { id: favorite.id })
    expect(routes.size).toBe(13)
  })
})
