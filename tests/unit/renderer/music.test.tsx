import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { choose, fail, installBridge, settle } from './bridge'
import type { MusicState, NowPlaying } from '@shared/types/music'
import { MusicChip } from '@/features/music/components/MusicChip'
import { MusicPanel } from '@/features/music/components/MusicPanel'
import { musicSource } from '@/features/music/commands'
import { clock, positionAt } from '@/features/music/format'
import { errorCode, useMusic } from '@/features/music/store'
import { resumeProject } from '@/features/workspace/resume'
import { useProjects } from '@/features/projects/store'
import { en } from '@/lib/i18n/en'
import { de } from '@/lib/i18n/de'

const reveal = vi.hoisted(() => vi.fn())
vi.mock('@/features/palette/reveal', () => ({ showModule: reveal }))

const initial = useMusic.getState()
const projects = useProjects.getState()
beforeEach(() => {
  useMusic.setState(initial, true)
  useProjects.setState(projects, true)
})
afterEach(() => vi.useRealTimers())

const now = (over: Partial<NowPlaying> = {}): NowPlaying => ({
  title: 'Neon Skyline',
  artist: 'Probe Band',
  album: 'LP',
  playing: true,
  duration: 200,
  position: 10,
  at: Date.now(),
  app: 'com.spotify.client',
  appName: 'Spotify',
  canNext: true,
  canPrevious: true,
  canSeek: true,
  ...over
})
const state = (over: Partial<MusicState> = {}): MusicState => ({ available: true, now: now(), favorites: [], soundtracks: {}, options: { single: false, duck: false }, ...over })

function core(current: MusicState, over: Record<string, (p: never) => unknown> = {}) {
  const routes = {
    'music:state': vi.fn(() => current),
    'music:artwork': vi.fn(() => 'data:image/png;base64,QUJD'),
    'music:command': vi.fn(),
    'music:seek': vi.fn(),
    'music:volume': vi.fn(({ value }: { value?: number }) => value ?? 55),
    'music:open': vi.fn(),
    'music:play': vi.fn(),
    'music:addFavorite': vi.fn(),
    'music:removeFavorite': vi.fn(),
    'music:playlists': vi.fn(() => ['Focus']),
    'music:setSoundtrack': vi.fn(),
    'music:setOptions': vi.fn(),
    'projects:list': vi.fn(() => ['deck', 'site'].map((name, i) => ({ id: i ? 'q' : 'p', name, path: `/x/${name}`, addedAt: '', lastSeenAt: '' }))),
    ...over
  }
  return { bridge: installBridge(routes), routes }
}

describe('music format', () => {
  it('runs on while playing, stops at the end, and reads as a clock', () => {
    expect(positionAt(now({ at: 1000 }), 3000)).toBe(12)
    expect(positionAt(now({ at: 1000, playing: false }), 9000)).toBe(10)
    expect(positionAt(now({ at: 0 }), 1e9)).toBe(200)
    expect(positionAt(now({ at: 0, duration: 0 }), 5000)).toBe(15)
    expect(clock(75)).toBe('1:15')
    expect(clock(3700)).toBe('1:01:40')
    expect(clock(-1)).toBe('0:00')
    expect([de.music.open('X'), de.music.start('X'), de.music.remove('X'), de.music.soundtrackOf('X'), en.music.open('X'), en.music.start('X'), en.music.remove('X'), en.music.soundtrackOf('X')].join()).toContain('X')
  })
})

describe('MusicChip', () => {
  it('shows nothing while nothing plays, then the song with its controls and player', async () => {
    const { routes, bridge } = core(state({ now: null }))
    const view = render(<MusicChip />)
    await settle()
    expect(view.container).toBeEmptyDOMElement()

    await act(async () => bridge.emit('music:changed', state({ now: now({ artworkId: 'a' }), favorites: [{ id: 'f', name: 'Deep', app: 'spotify', target: 't' }] })))
    await settle()
    expect(view.container.querySelector('img')).toHaveAttribute('src', 'data:image/png;base64,QUJD')
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
    expect(routes['music:command'].mock.calls.map((c) => (c as unknown[])[0])).toEqual([{ command: 'toggle' }, { command: 'next' }, { command: 'previous' }])

    fireEvent.click(screen.getByRole('button', { name: 'Player' }))
    const player = within(screen.getByRole('dialog', { name: 'Player' }))
    fireEvent.click(player.getByRole('button', { name: 'Deep' }))
    expect(routes['music:play']).toHaveBeenCalledWith({ id: 'f' })

    const bar = player.getByRole('slider', { name: 'Position' })
    fireEvent.pointerUp(bar) // nothing dragged
    fireEvent.change(bar, { target: { value: '90' } })
    fireEvent.keyUp(bar)
    expect(routes['music:seek']).toHaveBeenCalledWith({ seconds: 90 })

    fireEvent.click(player.getByRole('button', { name: 'Volume' }))
    await settle()
    const volume = player.getByRole('slider', { name: 'Volume' })
    expect(volume).toHaveValue('55')
    fireEvent.change(volume, { target: { value: '30' } })
    await settle()
    expect(routes['music:volume']).toHaveBeenLastCalledWith({ value: 30 })

    // a click outside, Escape and the button itself close it; inside it stays
    fireEvent.mouseDown(player.getByRole('button', { name: 'Deep' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
    const toggle = () => fireEvent.click(screen.getByRole('button', { name: 'Player' }))
    toggle()
    fireEvent.keyDown(window, { key: 'a' })
    fireEvent.keyDown(window, { key: 'Escape' })
    toggle()
    toggle()
    expect(screen.queryByRole('dialog')).toBeNull()
    toggle()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Set up music' }))
    expect(useMusic.getState().setup).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    view.unmount()
  })

  it('goes to the source: its app, and the browser when it is Mindeck’s own', async () => {
    const { routes, bridge } = core(state())
    render(<MusicChip />)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Open Spotify' }))
    expect(reveal).not.toHaveBeenCalled()
    await act(async () => bridge.emit('music:changed', state({ now: now({ appName: 'Mindeck', artist: '', playing: false, canNext: false }) })))
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open Mindeck' }))
    expect(reveal).toHaveBeenCalledWith('browser')
    expect(routes['music:open']).toHaveBeenCalledTimes(2)
  })
})

describe('MusicPanel', () => {
  it('stays away where the core has no music', async () => {
    core(state({ available: false }))
    const view = render(<MusicPanel />)
    await settle()
    expect(view.container).toBeEmptyDOMElement()
  })

  it('invites to add playlists when idle, and shows errors', async () => {
    const { bridge } = core(state({ now: null }), { 'music:play': () => fail('x', 'music-not-allowed') })
    render(<MusicPanel />)
    await settle()
    expect(screen.getByText(en.music.idleEmpty)).toBeInTheDocument()
    await act(async () => bridge.emit('music:changed', state({ now: null, favorites: [{ id: 'f', name: 'Deep', app: 'spotify', target: 't' }] })))
    expect(screen.getByText(en.music.idle)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Deep' }))
    await settle()
    expect(screen.getByRole('alert')).toHaveTextContent('Automation')
    act(() => useMusic.setState({ error: 'something-new' }))
    expect(screen.getByRole('alert')).toHaveTextContent(en.music.errors['music-failed'])
  })

  it('plays big, in the user’s accent, not the cover’s colors; a live stream has no bar, another app no volume', async () => {
    vi.useFakeTimers()
    const { bridge } = core(state({ now: now({ artworkId: 'a' }) }), { 'music:volume': () => null })
    const view = render(<MusicPanel />)
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(view.container.querySelectorAll('img')).toHaveLength(1)
    expect(view.container.querySelector('.from-cyan\\/10')).toBeInTheDocument()
    expect(screen.getByText('Spotify').parentElement).toHaveClass('text-cyan')
    expect(screen.getByText('0:10')).toBeInTheDocument()
    // the bar is Mindeck's own, filled up to the position
    const position = screen.getByRole('slider', { name: 'Position' })
    expect(position).toHaveClass('slider')
    expect(position.style.getPropertyValue('--at')).toBe('0.05')
    await act(async () => vi.advanceTimersByTimeAsync(2000))
    expect(screen.getByText('0:12')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Volume' }))
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(screen.queryByRole('slider', { name: 'Volume' })).toBeNull()
    await act(async () => bridge.emit('music:changed', state({ now: now({ duration: 0, appName: 'Safari', app: 'com.apple.Safari' }) })))
    expect(screen.queryByRole('slider')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Volume' })).toBeNull()
    // paused: calm, without the accent
    await act(async () => bridge.emit('music:changed', state({ now: now({ playing: false, duration: 0.2 }) })))
    expect(view.container.querySelector('.from-cyan\\/10')).toBeNull()
    expect(screen.getByText('Spotify').parentElement).toHaveClass('text-text-muted')
    expect(screen.getByRole('slider', { name: 'Position' }).style.getPropertyValue('--at')).toBe('0')
  })

  it('says why the volume can’t be had', async () => {
    core(state(), { 'music:volume': () => fail('x', 'music-not-allowed') })
    render(<MusicPanel />)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Volume' }))
    await settle()
    expect(screen.getByRole('alert')).toHaveTextContent('Automation')
  })

  it('sets up favorites, soundtracks and the automatics', async () => {
    const favorites = [{ id: 'f', name: 'Deep', app: 'spotify' as const, target: 't' }]
    const { routes } = core(state({ favorites, soundtracks: { p: 'f' } }))
    render(<MusicPanel />)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Set up music' }))
    await settle()
    const dialog = within(screen.getByRole('dialog'))

    const link = dialog.getByRole('textbox', { name: 'Spotify link' })
    const add = dialog.getByRole('button', { name: 'Add' })
    fireEvent.submit(link.closest('form')!) // empty: nothing
    expect(add).toBeDisabled()
    fireEvent.change(link, { target: { value: 'spotify:playlist:1' } })
    fireEvent.click(add)
    await settle()
    expect(routes['music:addFavorite']).toHaveBeenCalledWith({ app: 'spotify', name: 'Playlist', target: 'spotify:playlist:1' })
    expect(link).toHaveValue('')

    fireEvent.click(dialog.getByRole('button', { name: 'Remove Deep' }))
    expect(routes['music:removeFavorite']).toHaveBeenCalledWith({ id: 'f' })

    await choose('Soundtrack of deck', 'None')
    expect(routes['music:setSoundtrack']).toHaveBeenCalledWith({ projectId: 'p', favoriteId: null })
    fireEvent.click(dialog.getByRole('switch', { name: en.music.options.single.label }))
    fireEvent.click(dialog.getByRole('switch', { name: en.music.options.duck.label }))
    expect(routes['music:setOptions'].mock.calls.map((c) => (c as unknown[])[0])).toEqual([{ single: true }, { duck: true }])

    await choose('App', 'Apple Music')
    await settle()
    await choose('Playlist', 'Focus')
    fireEvent.change(dialog.getByRole('textbox', { name: 'Name' }), { target: { value: 'Mine' } })
    fireEvent.click(add)
    await settle()
    expect(routes['music:addFavorite']).toHaveBeenLastCalledWith({ app: 'music', name: 'Mine', target: 'Focus' })
    await choose('Playlist', 'Focus')
    fireEvent.click(add)
    await settle()
    expect(routes['music:addFavorite']).toHaveBeenLastCalledWith({ app: 'music', name: 'Focus', target: 'Focus' })

    fireEvent.click(dialog.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps what was typed when adding fails, and says so for unreadable playlists', async () => {
    core(state(), { 'music:addFavorite': () => fail('x', 'music-bad-link'), 'music:playlists': () => fail('x', 'music-not-allowed') })
    render(<MusicPanel />)
    await settle()
    act(() => useMusic.setState({ setup: true }))
    const link = screen.getByRole('textbox', { name: 'Spotify link' })
    fireEvent.change(link, { target: { value: 'x' } })
    fireEvent.submit(link.closest('form')!)
    await settle()
    expect(link).toHaveValue('x')
    expect(screen.getAllByRole('alert')[0]).toHaveTextContent('Spotify link')
    await choose('App', 'Apple Music')
    await settle()
    expect(screen.getAllByRole('alert')[0]).toHaveTextContent('Automation')
  })
})

describe('project soundtrack', () => {
  it('is asked for when a project is taken up again — and a core without music doesn’t matter', async () => {
    const { routes } = core(state(), { 'music:startSoundtrack': vi.fn(() => fail('unknown')) })
    await resumeProject('p', vi.fn())
    expect((routes as unknown as Record<string, unknown>)['music:startSoundtrack']).toHaveBeenCalledWith({ projectId: 'p' })
  })
})

describe('a paused song', () => {
  it('offers to play, big and small, and an error without a code reads as a failure', async () => {
    const { bridge } = core(state({ now: now({ playing: false }) }))
    render(<MusicPanel />)
    await settle()
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument()
    expect(errorCode(new Error('x'))).toBe('music-failed')
    await act(async () => bridge.emit('music:changed', state({ now: null })))
  })
})

describe('music store and commands', () => {
  it('shares one subscription, ignores a late cover, and survives a core without music', async () => {
    let cover!: (url: string) => void
    const { bridge } = core(state({ now: now({ artworkId: 'a' }) }), { 'music:artwork': ({ id }: { id: string }) => (id === 'a' ? new Promise((r) => (cover = r)) : fail('x')) })
    const one = useMusic.getState().connect()
    const two = useMusic.getState().connect()
    await settle()
    act(() => bridge.emit('music:changed', state({ now: now({ artworkId: 'b' }) })))
    await act(async () => cover('late'))
    await settle()
    expect(useMusic.getState().cover).toBeNull()
    one()
    expect(useMusic.getState().state).not.toBeNull()
    two()
    expect(useMusic.getState().state).toBeNull()

    installBridge({ 'music:state': () => fail('unknown'), 'music:command': () => fail('unknown') })
    const off = useMusic.getState().connect()
    await settle()
    expect(useMusic.getState().state).toBeNull()
    await useMusic.getState().command('toggle')
    expect(useMusic.getState().error).not.toBeNull()
    off()
  })

  it('lists play, pause, skip and the favorites in ⌘K', async () => {
    const { routes } = core(state())
    expect(musicSource.commands(en)).toEqual([])
    useMusic.setState({ state: state({ favorites: [{ id: 'f', name: 'Deep', app: 'spotify', target: 't' }] }) })
    const list = musicSource.commands(en)
    expect(list.map((c) => c.label)).toEqual(['Pause', 'Next', 'Previous', 'Play “Deep”'])
    for (const c of list) await c.run()
    expect(routes['music:command']).toHaveBeenCalledTimes(3)
    expect(routes['music:play']).toHaveBeenCalledWith({ id: 'f' })
    useMusic.setState({ state: state({ now: now({ playing: false }) }) })
    expect(musicSource.commands(en)[0].label).toBe('Play')
    useMusic.setState({ state: state({ now: null }) })
    expect(musicSource.commands(en)).toEqual([])
    const changed = vi.fn()
    const off = musicSource.subscribe!(changed)
    useMusic.setState({ error: null })
    expect(changed).toHaveBeenCalled()
    off()
  })
})
