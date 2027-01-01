import { act, render, renderHook, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installBridge, installRemote, settle } from './bridge'

import { cn } from '@/lib/cn'
import { clamp, formatDate, formatTime, formatUptime, pad2 } from '@/lib/format'
import { ACCENTS, applyAppearance, DEFAULT_APPEARANCE, glassFor, loadAppearance, resolveTheme, startAppearance, surfaceTokens, syncAppearance, useAppearance } from '@/lib/theme'
import { backdropColors, GLASS } from '@shared/types/glass'
import type { SharedAppearance } from '@shared/types/appearance'
import { useClock } from '@/hooks/useClock'
import { useBoot } from '@/hooks/useBoot'
import { NAV_ITEMS } from '@/data/navigation'
import { errorMessage, ipc, IpcError, onEvent, setTransport } from '@shared/ipc/client'
import { useLocale } from '@/lib/i18n'
import { blameHover } from '@/features/editor/blame'
import { ADMIN_EVENTS, CHANNEL_ACCESS, DESKTOP_EVENTS, IPC_CHANNELS, IPC_EVENTS, TERMINAL_EVENTS } from '@shared/ipc/contract'
import { DEFAULT_GRAPH_STYLE, GRAPH_COLORS } from '@shared/types/memory'
import { EVENT_CATALOG } from '@shared/types/events'
import { renderMarkdown } from '@/features/memory/markdown'
import { themeFromTokens } from '@/features/terminal/theme'

afterEach(() => {
  vi.useRealTimers()
  document.documentElement.style.cssText = ''
})

describe('lib', () => {
  it('cn joins truthy class names', () => {
    expect(cn('a', false, null, undefined, '', 'b')).toBe('a b')
  })

  it('format helpers', () => {
    const d = new Date(2026, 9, 1, 9, 5, 3)
    expect(pad2(7)).toBe('07')
    expect(formatTime(d)).toBe('09:05:03')
    expect(formatDate(d)).toBe('THU 01 OCT 2026') // jsdom locale: en-US
    expect(formatUptime(3725)).toBe('01:02:05')
    expect(clamp(150)).toBe(100)
    expect(clamp(-5)).toBe(0)
    expect(clamp(5, 10, 20)).toBe(10)
  })

  it('appearance: saved choice, the old dark/light choice, defaults for anything unknown; storage errors never throw', () => {
    expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE)
    localStorage.setItem('mindeck.theme', 'light')
    expect(loadAppearance()).toEqual({ ...DEFAULT_APPEARANCE, mode: 'light' })
    localStorage.setItem('mindeck.theme', 'bogus')
    expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE)

    const saved = { mode: 'dark', accent: 'pink', surface: 'graphite' }
    localStorage.setItem('mindeck.appearance', JSON.stringify(saved))
    expect(loadAppearance()).toEqual({ ...DEFAULT_APPEARANCE, ...saved }) // from before the transparency: its default
    localStorage.setItem('mindeck.appearance', JSON.stringify({ ...saved, transparency: 80 }))
    expect(loadAppearance()).toEqual({ ...saved, transparency: 80 })
    // Out of its bounds: the nearest; no number: the default.
    for (const [stored, read] of [[-20, 0], [400, 100], ['80', 50], [null, 50]]) {
      localStorage.setItem('mindeck.appearance', JSON.stringify({ ...saved, transparency: stored }))
      expect(loadAppearance().transparency).toBe(read)
    }
    // Unknown values (and fields of older versions) fall back field by field.
    localStorage.setItem('mindeck.appearance', JSON.stringify({ mode: 'neon', accent: 'violet', surface: 'midnight', effects: 'off' }))
    expect(loadAppearance()).toEqual({ ...DEFAULT_APPEARANCE, accent: 'violet' })
    localStorage.setItem('mindeck.appearance', 'null')
    expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE)
    localStorage.setItem('mindeck.appearance', '{broken')
    expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE)

    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE)
    get.mockRestore()
  })

  it('applyAppearance: system follows the OS; the accent per theme; dark backgrounds only in dark', () => {
    const root = document.documentElement
    const css = (name: string) => root.style.getPropertyValue(name)
    expect(resolveTheme('system')).toBe('dark')
    expect(resolveTheme('light')).toBe('light')

    expect(applyAppearance({ ...DEFAULT_APPEARANCE, mode: 'dark', accent: 'green', surface: 'black' })).toBe('dark')
    expect({ ...root.dataset }).toEqual({ theme: 'dark', accent: 'green', surface: 'black' })
    expect([css('--accent-cyan'), css('--accent-2'), css('--accent-3')]).toEqual(ACCENTS.green.dark)
    expect(css('--bg-void')).toBe('0 0 0')

    // Cyber: surfaces, lines and text in the accent's hue.
    applyAppearance({ ...DEFAULT_APPEARANCE, mode: 'dark', accent: 'green', surface: 'cyber' })
    expect([css('--bg-void'), css('--border-hud')]).toEqual(['4 11 8', '42 84 64'])
    expect(css('--fill-panel')).toBe('')

    // Glass: its fills, the text tokens and the gradient in the accent's colors — and gone again with another background.
    applyAppearance({ ...DEFAULT_APPEARANCE, mode: 'dark', accent: 'green', surface: 'glass' })
    expect(root.dataset.surface).toBe('glass')
    expect([css('--fill-panel'), css('--fill-panel-a'), css('--text-muted')]).toEqual([GLASS.dark['--fill-panel'], GLASS.dark['--fill-panel-a'], GLASS.dark['--text-muted']])
    expect(css('--bg-void')).toBe(backdropColors('dark', { colors: ACCENTS.green.dark, hue: ACCENTS.green.hue }).base)
    expect(css('--glass-backdrop')).toContain(`rgb(${ACCENTS.green.dark[0]} / `)
    applyAppearance({ ...DEFAULT_APPEARANCE, mode: 'dark', accent: 'green', surface: 'black' })
    expect([css('--fill-panel'), css('--glass-backdrop'), css('--bg-void')]).toEqual(['', '', '0 0 0'])

    ;(globalThis as { matchMediaMatches: Record<string, boolean> }).matchMediaMatches['(prefers-color-scheme: light)'] = true
    expect(applyAppearance({ ...DEFAULT_APPEARANCE, mode: 'system', accent: 'green', surface: 'graphite' })).toBe('light')
    expect(css('--accent-cyan')).toBe(ACCENTS.green.light[0])
    expect(css('--bg-void')).toBe('') // light keeps its own surfaces…
    // …but Glass has a light one of its own.
    applyAppearance({ ...DEFAULT_APPEARANCE, mode: 'system', accent: 'green', surface: 'glass' })
    expect([css('--fill-panel-a'), css('--text-primary')]).toEqual([GLASS.light['--fill-panel-a'], GLASS.light['--text-primary']])
    expect(glassFor('light', 'green')['--glass-backdrop']).toBe(css('--glass-backdrop'))
  })

  it('the cyber background in cyan is index.css; mono turns it grey; black and graphite stay neutral', () => {
    expect(surfaceTokens('cyber', 'cyan')).toMatchObject({ '--bg-void': '4 7 11', '--bg-panel': '12 18 26', '--border-hud': '42 60 84' })
    expect(surfaceTokens('cyber', 'mono')['--bg-void']).toBe('7 7 7')
    expect(surfaceTokens('cyber', 'red')['--bg-void']).toBe('11 4 4') // hue 0 is red, not neutral
    expect(surfaceTokens('graphite', 'pink')).toEqual(surfaceTokens('graphite', 'green'))
  })

  it('useAppearance updates, toggles, resets and remembers; on system it follows OS changes', () => {
    const LIGHT = '(prefers-color-scheme: light)'
    const os = (globalThis as { matchMediaMatches: Record<string, boolean> }).matchMediaMatches
    const real = window.matchMedia
    let osChanged = () => {}
    window.matchMedia = ((q: string) => ({
      ...real(q),
      addEventListener: (_: string, cb: () => void) => {
        osChanged = cb
      }
    })) as unknown as typeof window.matchMedia
    const s = () => useAppearance.getState()

    useAppearance.setState({ appearance: DEFAULT_APPEARANCE })
    startAppearance()
    expect(s().theme).toBe('dark')
    os[LIGHT] = true
    osChanged()
    expect([s().theme, document.documentElement.dataset.theme]).toEqual(['light', 'light'])

    s().update({ accent: 'violet' })
    expect(JSON.parse(localStorage.getItem('mindeck.appearance')!)).toEqual({ ...DEFAULT_APPEARANCE, accent: 'violet' })
    s().update({ mode: 'dark' }) // a fixed choice
    expect([s().appearance.mode, s().theme]).toEqual(['dark', 'dark'])
    osChanged() // fixed: the OS no longer decides
    expect(document.documentElement.dataset.theme).toBe('dark')

    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(() => s().reset()).not.toThrow()
    expect(s().appearance).toEqual(DEFAULT_APPEARANCE)
    set.mockRestore()
    window.matchMedia = real
  })
  it('syncAppearance: takes the core\'s look over, gives a core without one its own, and shares only accent and background', async () => {
    useAppearance.setState({ appearance: DEFAULT_APPEARANCE })
    const sent: SharedAppearance[] = []
    let core: SharedAppearance | null = { accent: 'green', surface: 'black' }
    const bridge = installBridge({
      'appearance:get': () => core,
      'appearance:set': (look: SharedAppearance) => {
        sent.push(look)
        return look
      }
    })
    const s = () => useAppearance.getState()

    const off = syncAppearance()
    await vi.waitFor(() => expect(s().appearance).toEqual({ ...DEFAULT_APPEARANCE, accent: 'green', surface: 'black' }))
    expect(JSON.parse(localStorage.getItem('mindeck.appearance')!)).toMatchObject({ accent: 'green', surface: 'black' })
    // Another device's change arrives: taken over, not sent back.
    bridge.emit('appearance:changed', { accent: 'pink', surface: 'glass' })
    expect([s().appearance.surface, document.documentElement.style.getPropertyValue('--fill-panel')]).toEqual(['glass', GLASS.dark['--fill-panel']])
    bridge.emit('appearance:changed', { accent: 'pink', surface: 'cyber' })
    expect([s().appearance.accent, s().appearance.surface, document.documentElement.dataset.accent]).toEqual(['pink', 'cyber', 'pink'])
    expect(sent).toEqual([])
    // The same look again (its own change coming back): nothing to do.
    const before = s().appearance
    bridge.emit('appearance:changed', { accent: 'pink', surface: 'cyber' })
    expect(s().appearance).toBe(before)
    // Light or dark and the transparency stay this device's; a new accent goes to every device.
    s().update({ mode: 'light' })
    s().update({ transparency: 80 })
    expect(sent).toEqual([])
    s().update({ accent: 'amber' })
    await vi.waitFor(() => expect(sent).toEqual([{ accent: 'amber', surface: 'cyber' }]))
    off()
    expect(bridge.listenerCount('appearance:changed')).toBe(0)

    // A core without a look yet gets this device's.
    core = null
    const again = syncAppearance()
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toEqual({ accent: 'amber', surface: 'cyber' })
    again()
  })

  it('syncAppearance with Transparent: it goes out as it is — the phones show the wallpaper — and comes back as it is', async () => {
    useAppearance.setState({ appearance: DEFAULT_APPEARANCE })
    const sent: SharedAppearance[] = []
    const bridge = installBridge({
      'appearance:get': () => ({ accent: 'cyan', surface: 'cyber' }),
      'appearance:set': (look: SharedAppearance) => {
        sent.push(look)
        return look
      }
    })
    const s = () => useAppearance.getState()
    const off = syncAppearance()
    await settle()
    s().update({ surface: 'clear' })
    await vi.waitFor(() => expect(sent).toEqual([{ accent: 'cyan', surface: 'clear' }]))
    // The phone changes the accent: taken over, and this desktop stays Transparent.
    bridge.emit('appearance:changed', { accent: 'green', surface: 'clear' })
    expect([s().appearance.accent, s().appearance.surface]).toEqual(['green', 'clear'])
    // Glass from elsewhere is Glass here too.
    bridge.emit('appearance:changed', { accent: 'green', surface: 'glass' })
    expect(s().appearance.surface).toBe('glass')
    // Transparent chosen on a phone: this desktop goes Transparent as well.
    bridge.emit('appearance:changed', { accent: 'green', surface: 'clear' })
    expect(s().appearance.surface).toBe('clear')
    expect(document.documentElement.style.getPropertyValue('--glass-backdrop')).toContain('radial-gradient')
    expect(sent).toHaveLength(1)
    // Another background from elsewhere replaces it.
    s().update({ transparency: 20 })
    bridge.emit('appearance:changed', { accent: 'green', surface: 'black' })
    expect([s().appearance.surface, s().appearance.transparency]).toEqual(['black', 20])
    off()
  })

  it('syncAppearance in the web UI: an older core leaves the look alone; after a reconnect the core is asked again', async () => {
    useAppearance.setState({ appearance: DEFAULT_APPEARANCE })
    let older = true
    const remote = installRemote({
      'appearance:get': () => {
        if (older) throw Object.assign(new Error('Unknown channel'), { code: 'unknown-channel' })
        return { accent: 'violet', surface: 'graphite' }
      }
    })
    const off = syncAppearance()
    await settle()
    expect(useAppearance.getState().appearance).toEqual(DEFAULT_APPEARANCE)
    older = false
    remote.resync()
    await vi.waitFor(() => expect(useAppearance.getState().appearance).toEqual({ ...DEFAULT_APPEARANCE, accent: 'violet', surface: 'graphite' }))
    off()
  })
})

describe('platform', () => {
  it('detects macOS from the bridge and follows fullscreen changes', async () => {
    const bridge = installBridge({}, 'darwin')
    bridge.isFullScreen.mockResolvedValueOnce(true)
    vi.resetModules()
    const platform = await import('@/lib/platform')
    expect(platform.isMac).toBe(true)
    const { result, unmount } = renderHook(() => platform.useFullScreen())
    await act(settle)
    expect(result.current).toBe(true)
    act(() => bridge.setFullScreen(false))
    expect(result.current).toBe(false)
    unmount()

    bridge.isFullScreen.mockRejectedValueOnce(new Error('x'))
    renderHook(() => platform.useFullScreen())
    await act(settle)
  })

  it('is not macOS (and fullscreen stays false) without a bridge or on Windows', async () => {
    vi.resetModules()
    const noBridge = await import('@/lib/platform')
    expect(noBridge.isMac).toBe(false)
    const { result } = renderHook(() => noBridge.useFullScreen())
    expect(result.current).toBe(false)

    installBridge({}, 'win32')
    vi.resetModules()
    expect((await import('@/lib/platform')).isMac).toBe(false)
  })
})

describe('hooks', () => {
  it('useClock ticks every second and cleans up', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 1, 10, 0, 0))
    const { result, unmount } = renderHook(() => useClock())
    expect(result.current.getSeconds()).toBe(0)
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(result.current.getSeconds()).toBe(1)
    unmount()
  })

  it('useClock rests off screen and is on time again when back', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 1, 10, 0, 0))
    const { result, rerender } = renderHook(({ active }) => useClock(active), { initialProps: { active: false } })
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(result.current.getSeconds()).toBe(0) // no ticks while it rests
    rerender({ active: true })
    expect(result.current.getSeconds()).toBe(5) // the time now, at once
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(result.current.getSeconds()).toBe(6)
  })

  it('useBoot finishes after the total time, or immediately on skip', () => {
    vi.useFakeTimers()
    const a = renderHook(() => useBoot(500))
    expect(a.result.current.booted).toBe(false)
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(a.result.current.booted).toBe(true)

    const b = renderHook(() => useBoot(10_000))
    act(() => b.result.current.skip())
    expect(b.result.current.booted).toBe(true)
    b.unmount()
  })
})

describe('data & shared constants', () => {
  it('navigation', () => {
    expect(NAV_ITEMS.map((n) => n.id)).toEqual(['core', 'editor', 'terminal', 'browser', 'passwords', 'mail', 'files', 'projects', 'memory', 'agents', 'system', 'logs', 'settings'])
  })

  it('contract allowlists, graph palette and event catalog', async () => {
    expect(IPC_CHANNELS).toContain('memory:link')
    expect(new Set(IPC_CHANNELS).size).toBe(IPC_CHANNELS.length)
    expect(IPC_EVENTS).toEqual([
      'system:tick',
      'context:progress',
      'memory:changed',
      'memory:cloudStatus',
      'terminal:data',
      'terminal:exit',
      'terminal:info',
      'terminal:reveal',
      'terminal:opened',
      'ai:delta',
      'ai:inlineDelta',
      'ai:message',
      'ai:conversationsChanged',
      'permission:request',
      'permission:resolved',
      'events:event',
      'agents:changed',
      'agents:message',
      'cloud:status',
      'update:status',
      'debug:session',
      'debug:output',
      'lsp:diagnostics',
      'tools:progress',
      'liveServer:changed',
      'sftp:progress',
      'remote:changed',
      'tests:changed',
      'search:progress',
      'notebook:event',
      'browser:state',
      'devServers:changed',
      'browser:find',
      'browser:command',
      'browser:reveal',
      'browser:bookmarks',
      'browser:import',
      'finder:progress',
      'appearance:changed',
      'wallpaper:changed',
      'passwords:changed',
      'passwords:prompts',
      'mail:changed',
      'mail:status',
      'mail:open',
      'mail:outbox',
      'music:changed'
    ])
    // The browser's pages are private: none of its events reach remote clients, all its channels are desktop-only.
    // Files reach paired devices only with remote shells; the host's own apps and its clipboard never.
    // A clicked mail notification is the desktop's; the owner's mail reaches admin devices only.
    expect(DESKTOP_EVENTS).toEqual(['browser:state', 'browser:find', 'browser:command', 'browser:reveal', 'browser:bookmarks', 'browser:import', 'remote:changed', 'passwords:changed', 'passwords:prompts', 'mail:open'])
    expect(ADMIN_EVENTS).toEqual(['mail:changed', 'mail:status', 'mail:outbox', 'music:changed', 'memory:cloudStatus'])
    for (const channel of ADMIN_EVENTS) expect(DESKTOP_EVENTS).not.toContain(channel)
    // Music on this computer and the user's playlists: the owner's devices only.
    for (const channel of IPC_CHANNELS.filter((c) => c.startsWith('music:'))) expect(CHANNEL_ACCESS[channel], channel).toBe('admin')
    // Mail reaches the owner's devices only (admin); setting up an account, its password, opening attachments and attaching
    // this machine's files by path: the desktop.
    const desktopMail = ['mail:discover', 'mail:addAccount', 'mail:signIn', 'mail:cancelSignIn', 'mail:updateAccount', 'mail:removeAccount', 'mail:attachment', 'mail:attachFile', 'mail:setAgent']
    for (const channel of IPC_CHANNELS.filter((c) => c.startsWith('mail:'))) expect(CHANNEL_ACCESS[channel], channel).toBe(desktopMail.includes(channel) ? 'desktop' : 'admin')
    // Passwords reach the owner's phones only (admin devices, each opening them for itself); import, export,
    // the device list and the desktop browser's bars never leave the desktop — nor do their events.
    const desktopPasswords = ['passwords:devices', 'passwords:import', 'passwords:export', 'passwords:prompts', 'passwords:fill', 'passwords:answer', 'passwords:dismiss']
    for (const channel of IPC_CHANNELS.filter((c) => c.startsWith('passwords:'))) expect(CHANNEL_ACCESS[channel], channel).toBe(desktopPasswords.includes(channel) ? 'desktop' : 'admin')
    expect(TERMINAL_EVENTS).toContain('finder:progress')
    for (const channel of IPC_CHANNELS.filter((c) => c.startsWith('browser:'))) expect(CHANNEL_ACCESS[channel], channel).toBe('desktop')
    const shared = (prefix: string) => IPC_CHANNELS.filter((c) => c.startsWith(prefix) && CHANNEL_ACCESS[c] !== 'desktop')
    expect(shared('finder:').every((c) => CHANNEL_ACCESS[c] === 'terminal')).toBe(true)
    for (const channel of ['finder:open', 'finder:reveal', 'finder:clipboardRead', 'finder:clipboardWrite', 'finder:privacySettings', 'browser:freeze', 'browser:extensions'] as const) expect(CHANNEL_ACCESS[channel]).toBe('desktop')
    expect(GRAPH_COLORS).toHaveLength(8)
    expect(DEFAULT_GRAPH_STYLE).toEqual({ mode: 'single', color: 'cyan' })
    expect(EVENT_CATALOG['app.started']).toBe('activity')
    // type-only modules: loading them proves they compile to side-effect-free modules
    for (const mod of await Promise.all([
      import('@shared/types/context'),
      import('@shared/types/entity'),
      import('@shared/types/files'),
      import('@shared/types/project'),
      import('@shared/types/settings'),
      import('@shared/types/system'),
      import('@/types')
    ])) {
      expect(Object.keys(mod)).toEqual([])
    }
    // the mail types come with how much of an attachment one piece for the phone holds, which agents may be given mail, and whose mail is which project's
    expect(Object.keys(await import('@shared/types/mail')).sort()).toEqual(['MAIL_AGENTS', 'MAIL_CHUNK', 'ruleFor', 'ruleKey'])
    // the agents' types come with where a plan stands
    expect(Object.keys(await import('@shared/types/agents'))).toEqual(['planPhase'])
    // the Terminal's types come with its defaults and bounds
    expect(Object.keys(await import('@shared/types/terminal')).sort()).toEqual(['DEFAULT_TERMINAL_SETTINGS', 'TERMINAL_CURSORS', 'TERMINAL_LIMITS'])
  })
})

describe('ipc client', () => {
  it('unwraps ok results and throws IpcError on failures', async () => {
    installBridge({ 'projects:list': () => [1], 'projects:remove': () => Promise.reject(Object.assign(new Error('gone'), { code: 'not-found' })) })
    expect(await ipc('projects:list')).toEqual([1])
    const err = await ipc('projects:remove', { id: 'x' }).catch((e) => e)
    expect(err).toBeInstanceOf(IpcError)
    expect(err).toMatchObject({ name: 'IpcError', code: 'not-found', message: 'gone' })
  })

  it('fails cleanly without a bridge; events no-op', async () => {
    await expect(ipc('projects:list')).rejects.toMatchObject({ code: 'no-bridge' })
    expect(onEvent('system:tick', () => {})()).toBeUndefined()
  })

  it('subscribes to push events', () => {
    const bridge = installBridge()
    const cb = vi.fn()
    const off = onEvent('system:tick', cb)
    bridge.emit('system:tick', { ts: 1 })
    expect(cb).toHaveBeenCalledWith({ ts: 1 })
    off()
    expect(bridge.listenerCount('system:tick')).toBe(0)
  })

  it('errorMessage', () => {
    expect(errorMessage(new IpcError('c', 'ipc'))).toBe('ipc')
    expect(errorMessage(new Error('plain'))).toBe('plain')
    expect(errorMessage('str')).toBe('str')
  })

  it('words the client\'s own failures in the UI language; the core\'s messages stay as they come', async () => {
    useLocale.getState().setLocale('de')
    expect(errorMessage(Object.assign(new Error('Mindeck core unreachable: Failed to fetch'), { code: 'offline' }))).toBe('Der Mindeck-Core ist nicht erreichbar.')
    expect(errorMessage(Object.assign(new Error('Unexpected response (502)'), { code: 'bad-response' }))).toBe('Unerwartete Antwort vom Mindeck-Core (502)')
    expect(errorMessage(new IpcError('bad-response', 'odd'))).toBe('Unerwartete Antwort vom Mindeck-Core (?)')
    expect(errorMessage(new IpcError('not-found', 'Note not found'))).toBe('Note not found')
    expect(errorMessage(new IpcError('rate-limited', 'Too many ai calls from this device — try again in 42 s'))).toBe('Zu viele Anfragen — bitte versuch es in 42 s noch einmal.')
    expect(errorMessage(new IpcError('rate-limited', 'Too many failed pairing attempts — try again later'))).toBe('Zu viele Anfragen — bitte versuch es gleich noch einmal.')
    expect(errorMessage(Object.assign(new Error('x'), { code: 7 }))).toBe('x')
    await expect(ipc('projects:list')).rejects.toThrow('Nicht mit einem Mindeck-Core verbunden')
    setTransport({ kind: 'remote', invoke: async () => ({ ok: false, error: { code: 'offline', message: 'Mindeck core unreachable: x' } }), on: () => () => {} })
    await expect(ipc('projects:list')).rejects.toMatchObject({ code: 'offline', message: 'Der Mindeck-Core ist nicht erreichbar.' })
    // Dates follow the app's language, not the system's.
    const date = '2026-10-17T09:00:00Z'
    expect(blameHover({ hash: 'abcdef1234567', summary: 's', author: 'a', email: 'e', date } as never)).toContain(new Date(date).toLocaleString('de-DE'))
    useLocale.getState().setLocale('en')
    await expect(ipc('projects:list')).rejects.toThrow('The Mindeck core is not reachable.')
    expect(errorMessage(new IpcError('rate-limited', 'Too many github calls from this device — try again in 3 s'))).toBe('Too many requests — please try again in 3 s.')
    expect(errorMessage(new IpcError('rate-limited', 'x'))).toBe('Too many requests — please try again in a moment.')
    setTransport(null)
  })
})

describe('markdown', () => {
  it('renders wikilinks (alias, anchor, unresolved), tags, and sanitizes', () => {
    const html = renderMarkdown(
      'See [[A]] [[B|Bee]] [[C#Part]] [[Missing]] ![[Embed]] [[]] #tag #123 C#sharp\n\n<a class="wikilink">raw</a><script>x()</script><img src=x onerror=alert(1)>',
      { A: 'A.md', B: 'B.md', C: 'C.md', Embed: 'E.md' }
    )
    expect(html).toContain('<a class="wikilink" href="#" data-target="A">A</a>')
    expect(html).toContain('data-target="B">Bee</a>')
    expect(html).toContain('data-target="C">C › Part</a>')
    expect(html).toContain('class="wikilink unresolved" href="#" data-target="Missing"')
    expect(html).toContain('<a class="wikilink unresolved">raw</a>')
    expect(html).toContain('[[]]')
    expect(html).toContain('<span class="md-tag">#tag</span>')
    expect(html).not.toContain('#123</span>')
    expect(html).not.toContain('#sharp</span>')
    expect(html).not.toMatch(/<script|onerror/)
  })

  it('shows pictures only from the vault: embeds and sources move to data-embed, data: stays', () => {
    const html = renderMarkdown('![[bild.png]] ![[w.jpg|300]] ![[Note]] ![alt](attachments/a%20b.png) ![remote](https://x.dev/p.png) ![inline](data:image/png;base64,AA)', {})
    expect(html).toContain('<img class="embed" data-embed="bild.png" alt="bild.png">')
    expect(html).toContain('<img class="embed" data-embed="w.jpg" alt="w.jpg" width="300">')
    expect(html).toContain('data-target="Note">Note</a>')
    expect(html).toContain('<img alt="alt" data-embed="attachments/a%20b.png">')
    expect(html).toContain('<img alt="remote" data-embed="https://x.dev/p.png">')
    expect(html).toContain('<img src="data:image/png;base64,AA" alt="inline">')
  })

  it('escapes HTML inside link labels and tags', () => {
    const html = renderMarkdown('[[a&b|<x>"]]', {})
    expect(html).toContain('data-target="a&amp;b"')
    expect(html).toContain('&lt;x&gt;"')
  })
})

describe('terminal theme', () => {
  it('maps CSS tokens to xterm colors with fallbacks', () => {
    document.documentElement.style.setProperty('--accent-cyan', '1 2 3')
    document.documentElement.style.setProperty('--text-primary', 'nope nope nope')
    const t = themeFromTokens()
    expect(t.cyan).toBe('#010203')
    expect(t.selectionBackground).toBe('#01020340')
    expect(t.foreground).toBe('#e2ecf7') // NaN → fallback
    expect(t.blue).toBe('#4a84ff') // unset → fallback
  })
})

describe('entry points', () => {
  it('main.tsx applies the theme before rendering <App/> into #root', async () => {
    const render = vi.fn()
    vi.doMock('react-dom/client', () => ({ default: { createRoot: vi.fn(() => ({ render })) } }))
    vi.doMock('@/App', () => ({ default: () => null }))
    document.body.innerHTML = '<div id="root"></div>'
    localStorage.setItem('mindeck.theme', 'light')
    vi.resetModules()
    await import('@/main')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(render).toHaveBeenCalledTimes(1)
    // and follows how the user moves around (for the focus rings)
    document.dispatchEvent(new Event('pointerdown'))
    expect(document.documentElement.dataset.input).toBe('pointer')
    vi.doUnmock('react-dom/client')
    vi.doUnmock('@/App')
  })

  it('App renders the shell behind the session gate', async () => {
    installBridge({ 'app:info': () => ({ mode: 'desktop' }) })
    vi.doMock('@/components/shell/AppShell', () => ({ AppShell: () => <div>shell</div> }))
    vi.resetModules()
    const { default: App } = await import('@/App')
    render(<App />)
    expect(await screen.findByText('shell')).toBeInTheDocument()
    vi.doUnmock('@/components/shell/AppShell')
  })
})
