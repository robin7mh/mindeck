import { readFileSync } from 'node:fs'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installBridge, settle } from './bridge'

import { Panel } from '@/components/ui/Panel'
import { StatusDot } from '@/components/ui/StatusDot'
import { TechLabel } from '@/components/ui/TechLabel'
import { GlowBackground } from '@/components/shell/GlowBackground'
import { SideNavigation } from '@/components/nav/SideNavigation'
import { WindowControls } from '@/components/topbar/WindowControls'
import { StatusIndicator } from '@/components/topbar/StatusIndicator'
import { Clock } from '@/components/topbar/Clock'
import { RadialGauge } from '@/components/monitor/RadialGauge'
import { Sparkline } from '@/components/monitor/Sparkline'
import { BootSequence, BOOT_TOTAL_MS } from '@/components/boot/BootSequence'
import { MindeckMark } from '@/components/brand/MindeckMark'
import { ACCENTS, useAppearance, type Accent } from '@/lib/theme'
import { useAssistant as staticAssistant } from '@/features/agents/store'
import { useAgents as staticAgents } from '@/features/agents/sessions'
import { HudClock } from '@/features/dashboard/components/HudClock'
import { NAV_ITEMS } from '@/data/navigation'
import { en } from '@/lib/i18n/en'

afterEach(() => {
  vi.useRealTimers()
})

describe('ui primitives', () => {
  it('Panel renders header parts only when given, corners and flush body', () => {
    const { container, rerender } = render(<Panel>body</Panel>)
    expect(container.querySelector('header')).toBeNull()
    expect(container.querySelector('.p-3')).not.toBeNull()

    rerender(
      <Panel title="T" corners flush className="x" bodyClassName="y">
        body
      </Panel>
    )
    expect(screen.getByText('T')).toBeInTheDocument()
    expect(container.querySelector('[aria-hidden]')).toBeNull() // no HUD corner ticks in the modern design
    expect(container.querySelector('.p-3')).toBeNull()

    rerender(<Panel headerRight={<b>R</b>}>body</Panel>)
    expect(screen.getByText('R')).toBeInTheDocument()
    expect(container.querySelector('.tech-label')).toBeNull()
  })

  it('StatusDot tones and pulse; TechLabel tags', () => {
    const { container, rerender } = render(<StatusDot />)
    expect(container.querySelector('.bg-cyan.animate-pulse-dot')).not.toBeNull()
    rerender(<StatusDot tone="error" pulse={false} />)
    expect(container.querySelector('.bg-danger')).not.toBeNull()
    expect(container.querySelector('.animate-pulse-dot')).toBeNull()
    rerender(<TechLabel as="h2">L</TechLabel>)
    expect(container.querySelector('h2.tech-label')).toHaveTextContent('L')
  })

  it('StatusIndicator shows label and value', () => {
    render(<StatusIndicator label="Mode" value="LOCAL" />)
    expect(screen.getByText('Mode')).toBeInTheDocument()
    expect(screen.getByText('LOCAL')).toBeInTheDocument()
  })
})

describe('shell pieces', () => {
  it('GlowBackground: the plain background color, nothing on top', () => {
    const { container } = render(<GlowBackground />)
    expect(container.firstElementChild).toHaveClass('bg-void')
    expect(container.firstElementChild!.children).toHaveLength(0)
  })

  it('SideNavigation marks the active item and selects', () => {
    const onSelect = vi.fn()
    render(<SideNavigation active="terminal" onSelect={onSelect} />)
    expect(screen.getAllByRole('button')).toHaveLength(NAV_ITEMS.length + 3) // + new agent, fold, profile
    expect(screen.getByTitle('Terminal').className).toContain('text-text-primary')
    expect(screen.getByTitle('Core').className).toContain('text-text-muted')
    fireEvent.click(screen.getByTitle('Memory'))
    expect(onSelect).toHaveBeenCalledWith('memory')
  })

  it('SideNavigation ends in the profile tab', () => {
    const onSelect = vi.fn()
    const { rerender } = render(<SideNavigation active="core" onSelect={onSelect} />)
    const profile = screen.getByLabelText('Profile')
    expect(profile.className).toContain('border-transparent')
    expect(screen.getByText('Not signed in')).toBeInTheDocument()
    fireEvent.click(profile)
    expect(onSelect).toHaveBeenCalledWith('account')
    rerender(<SideNavigation active="account" onSelect={onSelect} />)
    expect(screen.getByLabelText('Profile').className).toContain('border-cyan/40')
  })

  it('SideNavigation folds to icons and back, remembers it, and the panes measure their place again', async () => {
    const { onRelayout } = await import('@/lib/relayout')
    const moved = vi.fn()
    const off = onRelayout(moved)
    const first = render(<SideNavigation active="core" open={['core', 'browser']} onSelect={vi.fn()} />)
    expect(moved).not.toHaveBeenCalled() // the first look moves nothing
    expect(screen.getByText('Workspace')).toBeInTheDocument() // the first group's label
    fireEvent.click(screen.getByRole('button', { name: 'Collapse the modules' }))
    expect(moved).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('mindeck.nav.collapsed')).toBe('1')
    expect(screen.queryByText('Workspace')).toBeNull()
    expect(screen.queryByText('Memory')).toBeNull() // icons only, the name in the tooltip
    expect(screen.getByTitle('Memory')).toBeInTheDocument()
    expect(screen.queryByText('Not signed in')).toBeNull()
    expect(screen.getByTestId('open-browser')).toHaveClass('absolute') // the dot sits on the icon
    first.unmount()

    // remembered on the next start; unfolds again
    render(<SideNavigation active="core" onSelect={vi.fn()} />)
    const unfold = screen.getByRole('button', { name: 'Expand the modules' })
    expect(unfold).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(unfold)
    expect(screen.getByText('Memory')).toBeInTheDocument()
    expect(localStorage.getItem('mindeck.nav.collapsed')).toBe('0')
    off()
  })

  it('SideNavigation without storage: unfolded, and folding still works', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    render(<SideNavigation active="core" onSelect={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Collapse the modules' }))
    expect(screen.getByRole('button', { name: 'Expand the modules' })).toBeInTheDocument()
    get.mockRestore()
    set.mockRestore()
  })

  it('WindowControls drive the bridge and follow the maximized state', async () => {
    const bridge = installBridge({}, 'win32')
    render(<WindowControls />)
    await act(settle)
    fireEvent.click(screen.getByLabelText('Minimize'))
    fireEvent.click(screen.getByLabelText('Maximize'))
    fireEvent.click(screen.getByLabelText('Close'))
    expect(bridge.minimize).toHaveBeenCalled()
    expect(bridge.toggleMaximize).toHaveBeenCalled()
    expect(bridge.close).toHaveBeenCalled()
    act(() => bridge.setMaximized(true))
    expect(screen.getByLabelText('Restore')).toBeInTheDocument()
  })

  it('WindowControls: a window that can’t say whether it is maximized still works and follows later changes', async () => {
    const bridge = installBridge({}, 'win32')
    bridge.isMaximized.mockRejectedValueOnce(new Error('window is gone'))
    render(<WindowControls />)
    await act(settle)
    expect(bridge.isMaximized).toHaveBeenCalled()
    fireEvent.click(screen.getByLabelText('Maximize'))
    expect(bridge.toggleMaximize).toHaveBeenCalled()
    act(() => bridge.setMaximized(true))
    expect(screen.getByLabelText('Restore')).toBeInTheDocument()
  })

  it('WindowControls no-op without a bridge', () => {
    render(<WindowControls />)
    fireEvent.click(screen.getByLabelText('Minimize'))
    fireEvent.click(screen.getByLabelText('Maximize'))
    fireEvent.click(screen.getByLabelText('Close'))
    expect(screen.getByLabelText('Maximize')).toBeInTheDocument()
  })

  it('Clock and HudClock show the time', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 2, 7, 8, 9))
    render(<Clock />)
    expect(screen.getByText('07:08:09')).toBeInTheDocument()
    render(<HudClock now={new Date(2026, 0, 2, 7, 8, 9)} />)
    expect(screen.getByLabelText('07:08:09')).toHaveTextContent('07:0809')
  })
})

describe('TopStatusBar', () => {
  const load = async (platform?: string) => {
    if (platform) installBridge({}, platform)
    vi.resetModules()
    return (await import('@/components/topbar/TopStatusBar')).TopStatusBar
  }

  it('on macOS leaves room for the traffic lights and has no custom controls', async () => {
    const TopStatusBar = await load('darwin')
    const { container } = render(<TopStatusBar since={Date.now() - 61_000} />)
    await act(settle)
    expect(container.querySelector('header')!.className).toContain('pl-[88px]')
    expect(screen.queryByLabelText('Close')).toBeNull()
    expect(screen.getByText('00:01:01')).toBeInTheDocument()
  })

  it('elsewhere shows window controls; hides the clock on request', async () => {
    const TopStatusBar = await load('linux')
    const { container } = render(<TopStatusBar showClock={false} />)
    expect(screen.getByText('00:00:00')).toBeInTheDocument() // not booted yet
    expect(container.querySelector('header')!.className).not.toContain('pl-[88px]')
    expect(screen.getByLabelText('Close')).toBeInTheDocument()
  })
})

describe('TopStatusBar in a browser', () => {
  it('shows the remote core, the live link state and a disconnect button', async () => {
    vi.resetModules()
    const { TopStatusBar } = await import('@/components/topbar/TopStatusBar')
    const { useSession } = await import('@/features/session/store')
    const logout = vi.fn(async () => {})
    useSession.setState({ link: 'online', info: { mode: 'server', version: '2.0.0', platform: 'linux', hostname: 'nas', remoteTerminal: false }, logout })
    render(<TopStatusBar />)
    expect(screen.queryByLabelText('Close')).toBeNull()
    expect(screen.getByText('REMOTE · nas')).toBeInTheDocument()
    expect(screen.getByText('v2.0.0')).toBeInTheDocument()
    expect(screen.getByText('OK')).toBeInTheDocument()
    act(() => useSession.setState({ link: 'connecting', info: undefined }))
    expect(screen.getByText('SYNC')).toBeInTheDocument()
    expect(screen.getByText('REMOTE · core')).toBeInTheDocument()
    act(() => useSession.setState({ link: 'offline' }))
    expect(screen.getByText('DOWN')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Disconnect this browser'))
    expect(logout).toHaveBeenCalled()
  })
})

describe('gauges', () => {
  it('RadialGauge clamps and labels', () => {
    const { container, rerender } = render(<RadialGauge value={150} label="CPU" />)
    expect(screen.getByText('150')).toBeInTheDocument()
    expect(screen.getByText('CPU')).toBeInTheDocument()
    rerender(<RadialGauge value={-3} />)
    expect(container.querySelectorAll('circle')[1].getAttribute('stroke-dasharray')).toMatch(/^0 /)
  })

  it('Sparkline needs two points', () => {
    const { container, rerender } = render(<Sparkline data={[1]} />)
    expect(container.querySelector('path')).toBeNull()
    rerender(<Sparkline data={[0, 50, 200]} />)
    expect(container.querySelectorAll('path')).toHaveLength(2)
  })
})

describe('BootSequence', () => {
  it('shows the logo and the name for under a second; a click skips; leaving, it fades and lets clicks through, then says it is gone', () => {
    const onSkip = vi.fn()
    const onGone = vi.fn()
    const { container, rerender } = render(<BootSequence leaving={false} onSkip={onSkip} onGone={onGone} />)
    const screenEl = container.querySelector('[data-boot]')!
    expect(screenEl.querySelector('.start-mark svg[data-accent]')).not.toBeNull()
    expect(BOOT_TOTAL_MS).toBeLessThan(1000)
    fireEvent.click(screenEl)
    expect(onSkip).toHaveBeenCalled()
    fireEvent.transitionEnd(screenEl) // not leaving: nothing ends
    expect(onGone).not.toHaveBeenCalled()

    rerender(<BootSequence leaving onSkip={onSkip} onGone={onGone} />)
    expect(screenEl.className).toContain('opacity-0')
    expect(screenEl.className).toContain('pointer-events-none')
    fireEvent.transitionEnd(screenEl)
    expect(onGone).toHaveBeenCalledTimes(1)
  })

  it('one entrance for the screens before the shell: a later logo goes on where the first one stood; a long wait says what for', async () => {
    vi.resetModules()
    const { StartScreen, BootSequence: Boot } = await import('@/components/boot/BootSequence')
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    const first = render(<StartScreen caption="Checking your license…" />)
    expect(screen.getByRole('status')).toHaveTextContent('Checking your license…')
    expect(first.container.querySelector<HTMLElement>('.start-mark')!.style.animationDelay).toBe('0ms')
    expect(first.container.querySelector('[data-boot]')).toBeNull() // waiting is not the start screen: nothing to skip
    first.unmount()

    now.mockReturnValue(1300)
    const { container } = render(<Boot leaving={false} onSkip={() => {}} onGone={() => {}} />)
    expect(container.querySelector<HTMLElement>('.start-mark')!.style.animationDelay).toBe('-300ms')
    expect(container.querySelector<HTMLElement>('.start-name')!.style.animationDelay).toBe('-150ms')
    expect(container.querySelector('[role=status]')).toBeNull()
    now.mockRestore()
  })
})

describe('MindeckMark', () => {
  it('is the app icon\'s ring and deck, shape for shape, without the tile — in the user\'s accent, in both themes', () => {
    const before = useAppearance.getState()
    const wear = (accent: Accent, theme: 'dark' | 'light') => act(() => useAppearance.setState({ theme, appearance: { ...before.appearance, accent } }))
    wear('cyan', 'dark')
    const { container } = render(<MindeckMark size={26} className="x" />)
    const svg = container.querySelector('svg')!
    expect([svg.getAttribute('width'), svg.getAttribute('height'), svg.getAttribute('aria-hidden'), svg.getAttribute('class')]).toEqual(['26', '26', 'true', 'x'])
    expect(container.querySelector('rect, img')).toBeNull()

    // The same parts at the same places as in the icon's tile.
    const shapes = (root: Element) =>
      [...root.querySelectorAll('circle, path')].map((el) => ['cx', 'cy', 'r', 'd', 'stroke-dasharray', 'stroke-dashoffset'].map((a) => el.getAttribute(a)))
    const icon = document.createElement('div')
    icon.innerHTML = readFileSync('build/brand/tile.svg', 'utf8')
    expect(shapes(svg)).toEqual(shapes(icon))

    for (const accent of Object.keys(ACCENTS) as Accent[]) {
      for (const theme of ['dark', 'light'] as const) {
        wear(accent, theme)
        expect(svg).toHaveAttribute('data-accent', accent)
        expect(svg.outerHTML).toContain(`rgb(${ACCENTS[accent][theme][0]})`)
        expect(svg.outerHTML).toContain(`rgb(${ACCENTS[accent][theme][1]})`)
        expect(svg.querySelectorAll('filter')).toHaveLength(theme === 'dark' ? 1 : 0) // it glows on dark only, like the icon
      }
    }
    act(() => useAppearance.setState(before))
  })

  it('two on the page (the start screen over the top bar) each glow with their own filter', () => {
    const before = useAppearance.getState().theme
    act(() => useAppearance.setState({ theme: 'dark' }))
    const { container } = render(<><MindeckMark size={32} /><MindeckMark size={64} /></>)
    const ids = [...container.querySelectorAll('filter')].map((el) => el.id)
    expect(new Set(ids).size).toBe(2)
    expect([...container.querySelectorAll('g[filter]')].map((g) => g.getAttribute('filter'))).toEqual(ids.map((id) => `url(#${id})`))
    act(() => useAppearance.setState({ theme: before }))
  })
})

describe('AppShell', () => {
  it('boots, switches modules, keeps terminal and editor mounted and counts uptime', async () => {
    vi.doMock('@/features/terminal/components/TerminalView', () => ({ TerminalView: () => <div>TERMINAL</div> }))
    vi.doMock('@/features/editor/components/EditorView', () => ({
      EditorView: ({ active, onNavigate }: { active: boolean; onNavigate: (id: string) => void }) => (
        <button onClick={() => onNavigate('projects')}>{active ? 'EDITOR ON' : 'EDITOR OFF'}</button>
      )
    }))
    vi.doMock('@/features/dashboard/components/Dashboard', () => ({
      Dashboard: ({ onNavigate }: { onNavigate: (id: string) => void }) => (
        <button onClick={() => onNavigate('projects')}>DASHBOARD</button>
      )
    }))
    vi.doMock('@/features/projects/components/ProjectsView', () => ({ ProjectsView: () => <div>PROJECTS</div> }))
    vi.doMock('@/features/memory/components/MemoryView', () => ({ MemoryView: () => <div>MEMORY</div> }))
    vi.doMock('@/features/agents/components/AgentsView', () => ({
      AgentsView: ({ onOpenNote, onOpenSettings }: { onOpenNote: (p: string) => void; onOpenSettings: () => void }) => (
        <div>
          AGENTS
          <button onClick={() => onOpenNote('Agents/x.md')}>OPEN NOTE</button>
          <button onClick={onOpenSettings}>OPEN SETTINGS</button>
        </div>
      )
    }))
    vi.doMock('@/features/settings/components/SettingsView', () => ({
      SettingsView: ({ onOpenAccount }: { onOpenAccount: () => void }) => (
        <div>
          SETTINGS
          <button onClick={onOpenAccount}>SIGN IN</button>
        </div>
      )
    }))
    vi.doMock('@/features/system/components/SystemView', () => ({ SystemView: () => <div>SYSTEM</div> }))
    vi.doMock('@/features/account/components/AccountView', () => ({ AccountView: () => <div>ACCOUNT</div> }))
    vi.doMock('@/features/logs/components/LogsView', () => ({ LogsView: () => <div>LOGS</div> }))
    vi.doMock('@/features/passwords/components/PasswordsView', () => ({ PasswordsView: () => <div>PASSWORDS</div> }))
    vi.resetModules()
    const { AppShell } = await import('@/components/shell/AppShell')
    const { useAssistant } = await import('@/features/agents/store')
    const { useAgents } = await import('@/features/agents/sessions')
    const { useMemory } = await import('@/features/memory/store')
    const { useSettings } = await import('@/features/settings/store')
    const connect = vi.fn(() => () => {})
    const open = vi.fn(async () => {})
    const agentsConnect = vi.fn(() => () => {})
    const openSession = vi.fn(async () => {})
    const openNote = vi.fn(async () => {})
    useAgents.setState({ connect: agentsConnect, open: openSession })
    useMemory.setState({ open: openNote })
    useAssistant.setState({ connect, open })

    vi.useFakeTimers()
    render(<AppShell />)
    expect(document.querySelector('[data-boot]')).not.toBeNull()
    fireEvent.click(document.querySelector('[data-boot]')!)
    // Skipped, it fades out first and goes once the fade has ended (never back over the app).
    expect(document.querySelector('[data-boot]')!.className).toContain('opacity-0')
    fireEvent.transitionEnd(document.querySelector('[data-boot]')!)
    expect(document.querySelector('[data-boot]')).toBeNull()
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(screen.getByText('00:00:02')).toBeInTheDocument() // uptime

    fireEvent.click(screen.getByText('DASHBOARD'))
    expect(screen.getByText('PROJECTS')).toBeInTheDocument()

    expect(screen.queryByText('TERMINAL')).toBeNull()
    fireEvent.click(screen.getByTitle('Terminal'))
    expect(screen.getByText('TERMINAL').parentElement!).not.toHaveClass('hidden')

    expect(screen.queryByText(/EDITOR/)).toBeNull()
    fireEvent.click(screen.getByTitle('Editor'))
    expect(screen.getByText('EDITOR ON').parentElement!).not.toHaveClass('hidden')
    expect(screen.getByText('TERMINAL').parentElement!.className).toBe('hidden')
    fireEvent.click(screen.getByTitle('Terminal')) // second visit: both stay mounted
    expect(screen.getByText('EDITOR OFF').parentElement!.className).toBe('hidden')
    fireEvent.click(screen.getByTitle('Editor'))
    fireEvent.click(screen.getByText('EDITOR ON')) // the editor can send you elsewhere
    expect(screen.getByText('PROJECTS')).toBeInTheDocument()

    fireEvent.click(screen.getByTitle('Memory'))
    expect(screen.getByText('MEMORY')).toBeInTheDocument()
    expect(screen.getByText('TERMINAL').parentElement!.className).toBe('hidden')

    fireEvent.click(screen.getByTitle('Agents'))
    expect(screen.getByText('AGENTS')).toBeInTheDocument()
    expect(connect).toHaveBeenCalled()
    expect(agentsConnect).toHaveBeenCalled()
    fireEvent.click(screen.getByText('OPEN NOTE')) // a session's note → Memory
    expect(screen.getByText('MEMORY')).toBeInTheDocument()
    expect(openNote).toHaveBeenCalledWith('Agents/x.md')
    fireEvent.click(screen.getByTitle('Agents'))
    fireEvent.click(screen.getByText('OPEN SETTINGS')) // the agents' settings: AI & agents
    expect(screen.getByText('SETTINGS')).toBeInTheDocument()
    expect(useSettings.getState().section).toBe('ai')
    fireEvent.click(screen.getByText('SIGN IN')) // signing in from the settings: the account
    expect(screen.getByText('ACCOUNT')).toBeInTheDocument()
    fireEvent.click(screen.getByTitle('System'))
    expect(screen.getByText('SYSTEM')).toBeInTheDocument()
    fireEvent.click(screen.getByTitle('Logs'))
    expect(screen.getByText('LOGS')).toBeInTheDocument()
    fireEvent.click(screen.getByTitle('Passwords'))
    expect(screen.getByText('PASSWORDS')).toBeInTheDocument()
    fireEvent.click(screen.getByTitle('Settings'))
    expect(screen.getByText('SETTINGS')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Profile'))
    expect(screen.getByText('ACCOUNT')).toBeInTheDocument()

    // approvals float above modules; the chat open in Agents shows its own inline
    fireEvent.click(screen.getByTitle('Core'))
    act(() =>
      useAssistant.setState({
        pending: [{ id: 'p1', conversationId: 'c1', agentName: 'Assistant', toolTitle: 'Create note', risk: 'write', summary: 'Create X', reason: '', allowAlways: true } as never],
        conversations: [{ id: 'c1', title: 'Chat one', agentId: 'assistant', createdAt: '', updatedAt: '', running: true }],
        running: { c1: true },
        activeId: 'c1'
      })
    )
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    fireEvent.click(screen.getByTitle('Agents'))
    act(() => useAgents.getState().showAssistant())
    expect(screen.getByText('AGENTS')).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).toBeNull() // the open chat shows it inline
    act(() => useAssistant.setState({ pending: [], conversations: [], running: {}, activeId: undefined }))

    // …and a coding agent session
    act(() =>
      useAgents.setState({
        sessions: [{ id: 's1', title: 'Fix login', status: 'working', live: true, terminalId: 't', projectId: 'p', projectName: 'P', kind: 'claude-code', cwd: '/', isolated: false, plan: [], notes: [], createdAt: '', updatedAt: '' }]
      })
    )
    // its approval shows inline in the open session, not as a toast
    act(() =>
      useAssistant.setState({
        pending: [{ id: 'p2', conversationId: 's1', agentName: 'Claude Code', toolTitle: 'Run command', risk: 'execute', summary: 'npm test', reason: '', allowAlways: false } as never]
      })
    )
    expect(screen.getByRole('alertdialog')).toBeInTheDocument() // the session isn't the open one yet
    act(() => useAgents.setState({ view: 'session', activeId: 's1' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    act(() => useAssistant.setState({ pending: [] }))
    act(() => useAgents.setState({ sessions: [] }))

    vi.doUnmock('@/features/agents/components/AgentsView')
    vi.doUnmock('@/features/settings/components/SettingsView')
    vi.doUnmock('@/features/system/components/SystemView')
    vi.doUnmock('@/features/account/components/AccountView')
    vi.doUnmock('@/features/logs/components/LogsView')
    vi.doUnmock('@/features/passwords/components/PasswordsView')
    vi.doUnmock('@/features/terminal/components/TerminalView')
    vi.doUnmock('@/features/editor/components/EditorView')
    vi.doUnmock('@/features/dashboard/components/Dashboard')
    vi.doUnmock('@/features/projects/components/ProjectsView')
    vi.doUnmock('@/features/memory/components/MemoryView')
  })
})

describe('AppShell in a browser without remote shells', () => {
  it('explains instead of opening a terminal', async () => {
    vi.doMock('@/features/terminal/components/TerminalView', () => ({ TerminalView: () => <div>TERMINAL</div> }))
    vi.doMock('@/features/dashboard/components/Dashboard', () => ({ Dashboard: () => <div>DASHBOARD</div> }))
    vi.resetModules()
    const { AppShell } = await import('@/components/shell/AppShell')
    const { useSession } = await import('@/features/session/store')
    const { useAssistant } = await import('@/features/agents/store')
    useAssistant.setState({ connect: () => () => {} })
    useSession.setState({ info: { mode: 'server', version: '1', platform: 'linux', hostname: 'nas', remoteTerminal: false } })
    render(<AppShell />)
    fireEvent.click(screen.getByTitle('Terminal'))
    expect(screen.getByText('Remote shells are off')).toBeInTheDocument()
    expect(screen.queryByText('TERMINAL')).toBeNull()
    useSession.setState({ info: undefined })
    vi.doUnmock('@/features/terminal/components/TerminalView')
    vi.doUnmock('@/features/dashboard/components/Dashboard')
  })
})

describe('AppShell with the Browser and Files', () => {
  it('keeps the browser mounted, follows what it asks for, shows Files — and lets the page show approvals itself', async () => {
    vi.doMock('@/features/browser/components/BrowserView', () => ({ BrowserView: ({ active }: { active: boolean }) => <div>{active ? 'BROWSER ON' : 'BROWSER OFF'}</div> }))
    vi.doMock('@/features/files/components/FilesView', () => ({
      FilesView: ({ onNavigate }: { onNavigate: (id: string) => void }) => <button onClick={() => onNavigate('terminal')}>FILES</button>
    }))
    vi.doMock('@/features/terminal/components/TerminalView', () => ({ TerminalView: () => <div>TERMINAL</div> }))
    vi.doMock('@/features/dashboard/components/Dashboard', () => ({ Dashboard: () => <div>DASHBOARD</div> }))
    vi.doMock('@/components/topbar/TopStatusBar', () => ({ TopStatusBar: () => null }))
    vi.doMock('@/features/agents/components/AgentsView', () => ({ AgentsView: () => <div>AGENTS</div> }))
    vi.doMock('@/features/settings/components/SettingsView', () => ({ SettingsView: () => <div>SETTINGS</div> }))
    vi.doMock('@/features/mail/components/MailView', () => ({ MailView: () => <div>MAIL</div> }))
    vi.resetModules()
    const bridge = installBridge() // the desktop app: the page covers toasts
    const { AppShell } = await import('@/components/shell/AppShell')
    const { useAssistant } = await import('@/features/agents/store')
    const { useAgents } = await import('@/features/agents/sessions')
    const { useBrowser } = await import('@/features/browser/store')
    const { useSettings } = await import('@/features/settings/store')
    const { tab } = await import('./browserFixtures')
    let handlers!: Parameters<ReturnType<typeof useBrowser.getState>['connect']>[0]
    const disconnect = vi.fn()
    useBrowser.setState({
      connect: (h) => {
        handlers = h
        return disconnect
      }
    })
    useAssistant.setState({ connect: () => () => {} })
    const openDialog = vi.fn()
    useAgents.setState({ connect: () => () => {}, openDialog })

    vi.useFakeTimers()
    const view = render(<AppShell />)
    // The browser learns Mindeck's look and language at once — not only once the Browser is opened.
    expect(bridge.invoke).toHaveBeenCalledWith('browser:ui', { theme: expect.stringMatching(/^(system|dark|light)$/), locale: expect.stringMatching(/^(de|en)$/) })
    fireEvent.click(document.querySelector('[data-boot]')!)
    act(() => {
      vi.advanceTimersByTime(BOOT_TOTAL_MS)
    })
    vi.useRealTimers()

    fireEvent.click(screen.getByTitle('Files'))
    fireEvent.click(screen.getByText('FILES')) // Files sends you on (a terminal in a folder, …)
    expect(screen.getByText('TERMINAL').parentElement!).not.toHaveClass('hidden')

    expect(screen.queryByText(/BROWSER/)).toBeNull()
    act(() => handlers.reveal()) // a link opened somewhere: show the browser
    expect(screen.getByText('BROWSER ON').parentElement!).not.toHaveClass('hidden')
    act(() =>
      useAssistant.setState({
        pending: [{ id: 'p1', conversationId: 'c1', agentName: 'Assistant', toolTitle: 'Create note', risk: 'write', summary: 'Create X', reason: '', allowAlways: true } as never]
      })
    )
    expect(screen.queryByRole('alertdialog')).toBeNull() // the browser shows approvals over the page itself

    act(() => handlers.sendToAgent(tab('a', 'https://a.dev/')))
    expect(screen.getByText('AGENTS')).toBeInTheDocument()
    expect(openDialog).toHaveBeenCalledWith(en.browser.agentPrompt('https://a.dev/', 'https://a.dev/'))
    expect(screen.getByText('BROWSER OFF').parentElement!.className).toBe('hidden') // still mounted
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    act(() => handlers.sendToAgent(tab('b', 'https://b.dev/', { title: 'Docs' })))
    expect(openDialog).toHaveBeenLastCalledWith(en.browser.agentPrompt('Docs', 'https://b.dev/'))
    act(() => handlers.settings())
    expect(screen.getByText('SETTINGS')).toBeInTheDocument()
    expect(useSettings.getState().section).toBe('browser') // the browser's own settings
    // An agent started a command in a terminal: that terminal's tab, and the Terminal on screen.
    const { useTerminals } = await import('@/features/terminal/store')
    const reveal = vi.fn(async () => {})
    useTerminals.setState({ reveal })
    const info = { id: 't9', title: 'demo', cwd: '/w', cwdLabel: 'w', shell: 'zsh', createdAt: '2026-10-29T00:00:00Z' }
    act(() => bridge.emit('terminal:reveal', { info, by: 'Claude Code' }))
    expect(reveal).toHaveBeenCalledWith(info)
    expect(screen.getByText('TERMINAL').parentElement!).not.toHaveClass('hidden')
    // A new-mail notification clicked: that message, selected in Mail, and Mail on screen.
    const { useMail } = await import('@/features/mail/store')
    act(() => bridge.emit('mail:open', { id: 'm-42' }))
    expect(useMail.getState().selected).toBe('m-42')
    expect(screen.getByText('MAIL')).toBeInTheDocument()
    act(() => useAssistant.setState({ pending: [] }))
    view.unmount()
    expect(disconnect).toHaveBeenCalled()

    for (const m of [
      '@/features/browser/components/BrowserView',
      '@/features/files/components/FilesView',
      '@/features/terminal/components/TerminalView',
      '@/features/dashboard/components/Dashboard',
      '@/components/topbar/TopStatusBar',
      '@/features/agents/components/AgentsView',
      '@/features/settings/components/SettingsView',
      '@/features/mail/components/MailView'
    ])
      vi.doUnmock(m)
    Reflect.deleteProperty(window, 'mindeck')
  })
})

describe('AppShell with panes', () => {
  it('shows modules side by side, follows the page’s focus, and hides the chrome in zen mode', async () => {
    vi.doMock('@/features/browser/components/BrowserView', () => ({ BrowserView: ({ active }: { active: boolean }) => <div>{active ? 'BROWSER ON' : 'BROWSER OFF'}</div> }))
    vi.doMock('@/features/agents/components/AgentsView', () => ({ AgentsView: () => <div>AGENTS</div> }))
    vi.doMock('@/features/terminal/components/TerminalView', () => ({ TerminalView: () => <div>TERMINAL</div> }))
    vi.doMock('@/features/dashboard/components/Dashboard', () => ({ Dashboard: () => <div>DASHBOARD</div> }))
    vi.doMock('@/components/topbar/TopStatusBar', () => ({ TopStatusBar: ({ showClock }: { showClock: boolean }) => <div>{showClock ? 'TOPBAR CLOCK' : 'TOPBAR'}</div> }))
    vi.resetModules()
    installBridge({}, 'linux')
    const { AppShell } = await import('@/components/shell/AppShell')
    const { useAssistant } = await import('@/features/agents/store')
    const { useAgents } = await import('@/features/agents/sessions')
    const { useBrowser } = await import('@/features/browser/store')
    const { useWorkspace } = await import('@/features/workspace/store')
    const { makeLayout } = await import('@/features/workspace/layout')
    let handlers!: Parameters<ReturnType<typeof useBrowser.getState>['connect']>[0]
    useBrowser.setState({
      connect: (h) => {
        handlers = h
        return () => {}
      }
    })
    useAssistant.setState({ connect: () => () => {} })
    useAgents.setState({ connect: () => () => {} })
    useWorkspace.setState({ layout: makeLayout('columns', ['agents', 'browser']) })

    vi.useFakeTimers()
    render(<AppShell />)
    expect(screen.getByText('BROWSER OFF')).toBeInTheDocument() // not over the boot screen
    fireEvent.click(document.querySelector('[data-boot]')!)
    act(() => {
      vi.advanceTimersByTime(BOOT_TOTAL_MS)
    })
    vi.useRealTimers()

    expect(screen.getByText('AGENTS')).toBeInTheDocument()
    expect(screen.getByText('BROWSER ON')).toBeInTheDocument()
    expect(screen.getByText('TOPBAR CLOCK')).toBeInTheDocument()
    expect(screen.getByTestId('open-browser')).toBeInTheDocument() // on screen in the other pane
    expect(screen.queryByTestId('open-agents')).toBeNull() // the focused one is marked in full

    act(() => handlers.focused!()) // a click into the page
    expect(useWorkspace.getState().layout.focus).toBe('p2')
    // a workspace key pressed in the page: the focus moves to the pane on the left
    const { macKeys } = await import('@/features/workspace/keys')
    const mac = macKeys()
    const paneKey = (key: string) => ({ key, code: key, metaKey: mac, ctrlKey: !mac, altKey: true, shiftKey: false })
    act(() => handlers.workspaceKey!(paneKey('PageUp'))) // not one of the workspace's
    expect(useWorkspace.getState().layout.focus).toBe('p2')
    act(() => handlers.workspaceKey!(paneKey('ArrowLeft')))
    expect(useWorkspace.getState().layout.focus).toBe('p1')
    act(() => handlers.focused!())
    const { usePalette } = await import('@/features/palette/store')
    act(() => handlers.palette!()) // ⇧⌘P while the page has the keyboard: the palette, over everything
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument()
    act(() => handlers.palette!()) // …and the same key closes it
    expect(usePalette.getState().view).toBeUndefined()
    fireEvent.click(screen.getByTitle('Core')) // the side navigation fills the focused pane
    expect(useWorkspace.getState().layout.panes.map((p) => p.module)).toEqual(['agents', 'core'])
    expect(screen.getByText('DASHBOARD')).toBeInTheDocument()
    expect(screen.getByText('TOPBAR')).toBeInTheDocument()
    expect(screen.getByText('BROWSER OFF')).toBeInTheDocument() // kept, hidden

    act(() => useWorkspace.getState().setZen(true))
    expect(screen.queryByText('TOPBAR')).toBeNull()
    expect(screen.queryByTitle('Terminal')).toBeNull()
    expect(screen.getAllByRole('button', { name: /Leave zen mode/ }).length).toBeGreaterThan(0)
    act(() => useWorkspace.getState().setZen(false))
    expect(screen.getByText('TOPBAR')).toBeInTheDocument()

    for (const m of [
      '@/features/browser/components/BrowserView',
      '@/features/agents/components/AgentsView',
      '@/features/terminal/components/TerminalView',
      '@/features/dashboard/components/Dashboard',
      '@/components/topbar/TopStatusBar'
    ])
      vi.doUnmock(m)
  })
})

describe('SideNavigation: new agent', () => {
  it('opens the Agents module with the new-chat dialog', () => {
    const openDialog = vi.fn()
    staticAgents.setState({ openDialog })
    const onSelect = vi.fn()
    render(<SideNavigation active="core" onSelect={onSelect} />)
    fireEvent.click(screen.getByTitle('New agent'))
    expect(onSelect).toHaveBeenCalledWith('agents')
    expect(openDialog).toHaveBeenCalled()
  })
})
