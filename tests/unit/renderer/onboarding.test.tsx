import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentAvailability } from '@shared/types/agents'
import type { RuntimeInfo } from '@shared/types/languages'
import type { Project } from '@shared/types/project'
import type { TerminalInfo } from '@shared/types/terminal'
import { IPC_CHANNELS } from '@shared/ipc/contract'
import { fail, installBridge, installRemote, settle } from './bridge'

// The terminal view itself is xterm.js — tested with the terminal; here its tab is enough.
vi.mock('@/features/terminal/components/XtermPane', () => ({
  XtermPane: ({ tab }: { tab: TerminalInfo }) => <div data-testid="xterm">{tab.id}</div>
}))

import { Onboarding } from '@/features/onboarding/components/Onboarding'
import { loadOnboarding, useOnboarding } from '@/features/onboarding/store'
import { BROWSER_IMPORT_CHANNEL, browserImportStep, fillBrowserImportSlot, type StepProps } from '@/features/onboarding/slots'
import { guides, untilDone, type Machine } from '@/features/onboarding/guides'
import { useAgents } from '@/features/agents/sessions'
import { useProjects } from '@/features/projects/store'
import { useSession } from '@/features/session/store'
import { useTerminals } from '@/features/terminal/store'
import { useSettings } from '@/features/settings/store'
import { useLocale } from '@/lib/i18n'
import { GeneralSection } from '@/features/settings/components/sections/GeneralSection'

const KEY = 'mindeck.onboarding'

const agents = (over: Partial<Record<'claude' | 'codex' | 'gemini', Partial<AgentAvailability>>> = {}): AgentAvailability[] => [
  { kind: 'claude-code', name: 'Claude Code', installed: true, version: '2.1.0', signedIn: true, account: 'Max plan', ready: true, ...over.claude },
  { kind: 'codex', name: 'Codex', installed: true, version: '0.98.0', signedIn: false, ready: true, ...over.codex },
  { kind: 'gemini', name: 'Gemini CLI', installed: false, ready: false, ...over.gemini }
]
const runtimes = (node: Partial<RuntimeInfo> = {}): RuntimeInfo[] => [
  { name: 'node', found: false, ...node },
  { name: 'npm', found: false },
  { name: 'git', found: true, version: '2.45.0' }
]
const project = (name: string): Project => ({ id: name, name, path: `/code/${name}` }) as Project
const tab: TerminalInfo = { id: 't-run', title: '~', cwd: '/h', cwdLabel: '~', shell: 'zsh', createdAt: '2026-01-01T00:00:00Z' }

const initial = { onboarding: useOnboarding.getState(), agents: useAgents.getState(), projects: useProjects.getState(), terminals: useTerminals.getState() }

beforeEach(() => {
  localStorage.clear()
  act(() => useLocale.setState({ locale: 'en' }))
  useOnboarding.setState({ ...initial.onboarding, open: true, done: false, step: 'welcome', known: true })
  useAgents.setState(initial.agents, true)
  useProjects.setState(initial.projects, true)
  useTerminals.setState(initial.terminals, true)
  useSession.setState({ info: { mode: 'desktop', version: '1.0.0', platform: 'darwin', hostname: 'mac', remoteTerminal: false } })
})

afterEach(() => {
  vi.useRealTimers()
  fillBrowserImportSlot(undefined)
})

const next = () => fireEvent.click(screen.getByRole('button', { name: /^Next/ }))
const current = () => screen.getByRole('listitem', { current: 'step' })

describe('onboarding store', () => {
  it('remembers per device whether it was finished, and where it stopped', () => {
    expect(loadOnboarding()).toEqual({ done: false, step: 'welcome', known: false })
    localStorage.setItem(KEY, JSON.stringify({ done: true, step: 'project' }))
    expect(loadOnboarding()).toEqual({ done: true, step: 'project', known: true })
    localStorage.setItem(KEY, JSON.stringify({ done: 'yes', step: 'nowhere' }))
    expect(loadOnboarding()).toEqual({ done: false, step: 'welcome', known: true })
    localStorage.setItem(KEY, '{ broken')
    expect(loadOnboarding()).toEqual({ done: false, step: 'welcome', known: false })

    useOnboarding.getState().go('agents')
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ done: false, step: 'agents' })
    useOnboarding.getState().finish()
    expect(useOnboarding.getState()).toMatchObject({ open: false, done: true, step: 'welcome' })
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ done: true, step: 'welcome' })
    useOnboarding.getState().restart()
    expect(useOnboarding.getState()).toMatchObject({ open: true, done: true, step: 'welcome' })

    // Storage unavailable: it still works for this run.
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    useOnboarding.getState().go('done')
    expect(useOnboarding.getState().step).toBe('done')
    set.mockRestore()
  })
})

describe('a real first start', () => {
  const fresh = () => useOnboarding.setState({ open: false, done: false, step: 'welcome', known: false })

  it('opens when this core has no projects, agent sessions or chats', async () => {
    installBridge({ 'projects:list': () => [], 'agents:list': () => undefined, 'ai:conversations': () => fail('no assistant') })
    fresh()
    await useOnboarding.getState().firstStart()
    expect(useOnboarding.getState()).toMatchObject({ open: true, known: true, done: false })
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ done: false, step: 'welcome' })
  })

  it('someone who used Mindeck before gets it marked done, silently', async () => {
    for (const routes of [{ 'projects:list': () => [project('api')] }, { 'agents:list': () => [{ id: 's1' }] }, { 'ai:conversations': () => [{ id: 'c1' }] }]) {
      localStorage.clear()
      installBridge({ 'projects:list': () => [], 'agents:list': () => [], 'ai:conversations': () => [], ...routes })
      fresh()
      await useOnboarding.getState().firstStart()
      expect(useOnboarding.getState()).toMatchObject({ open: false, done: true, known: true })
      expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ done: true, step: 'welcome' })
    }
  })

  it('asks nothing once decided — also when Settings starts it meanwhile', async () => {
    const bridge = installBridge()
    await useOnboarding.getState().firstStart() // known already
    expect(bridge.invoke).not.toHaveBeenCalled()
    let answer!: (projects: Project[]) => void
    installBridge({ 'projects:list': () => new Promise<Project[]>((r) => (answer = r)), 'agents:list': () => [], 'ai:conversations': () => [] })
    fresh()
    const deciding = useOnboarding.getState().firstStart()
    await settle()
    useOnboarding.getState().restart()
    answer([project('api')])
    await deciding
    expect(useOnboarding.getState()).toMatchObject({ open: true, done: false })
  })

  it('the desktop window decides on mount; a browser doesn’t', async () => {
    installRemote()
    fresh()
    const { unmount } = render(<Onboarding />)
    await settle()
    expect(useOnboarding.getState().known).toBe(false)
    unmount()
    installBridge({ 'projects:list': () => [], 'agents:list': () => [], 'ai:conversations': () => [] })
    render(<Onboarding />)
    await settle()
    expect(screen.getByRole('dialog', { name: 'Set up Mindeck' })).toBeInTheDocument()
  })
})

describe('the browser-import slot', () => {
  it("the browser's import panel by default; only when the core has its channel", async () => {
    vi.resetModules()
    const fresh = await import('@/features/onboarding/slots')
    const { ImportStep } = await import('@/features/browser/components/ImportDialog')
    expect(fresh.browserImportStep()).toBe(ImportStep) // this core has the channel
    expect(fresh.browserImportStep(['x'])).toBeUndefined()
    const Step = (_: StepProps) => null
    fillBrowserImportSlot(Step)
    expect(browserImportStep(['x', BROWSER_IMPORT_CHANNEL])).toBe(Step)
  })
})

describe('install guides', () => {
  it('Git: Apple’s own, winget, Homebrew — or the distribution’s', () => {
    const git = (m: Machine) => guides(m)[0].install
    expect([git({ platform: 'darwin', brew: true }), git({ platform: 'win32' }), git({ platform: 'linux', brew: true }), git({ platform: 'linux' })]).toEqual([
      'xcode-select --install',
      'winget install --id Git.Git --exact',
      'brew install git',
      undefined
    ])
  })

  it('each platform and machine its own commands', () => {
    const by = (m: Machine) => Object.fromEntries(guides(m).map((g) => [g.id, g]))
    const mac = { platform: 'darwin' }
    expect(by({ platform: 'win32' })['claude-code'].install).toBe('irm https://claude.ai/install.ps1 | iex')
    expect(by(mac)['claude-code'].install).toBe('curl -fsSL https://claude.ai/install.sh | bash')
    // Codex: its own installer — no npm, no admin rights.
    expect(by({ platform: 'win32' }).codex).toMatchObject({ install: 'irm https://chatgpt.com/codex/install.ps1 | iex', signIn: 'codex login' })
    expect(by({ platform: 'linux' }).codex.install).toBe('curl -fsSL https://chatgpt.com/codex/install.sh | sh')
    expect(by(mac).codex.npm).toBeUndefined()
    expect(by({ platform: 'win32' }).node.install).toBe('winget install --id OpenJS.NodeJS.LTS --exact')
    expect(by({ ...mac, brew: true }).node.install).toBe('brew install node')
    expect(by(mac).node.install).toBeUndefined() // no Homebrew: the installer from nodejs.org
    expect(by({ platform: 'linux' }).node.install).toBeUndefined()
    // Gemini CLI: npm where it may write, else Homebrew, else sudo; without npm yet, Node.js first.
    expect(by({ ...mac, npm: { globalWritable: true } }).gemini).toMatchObject({ install: 'npm install -g @google/gemini-cli', npm: true })
    expect(by({ ...mac, npm: {} }).gemini.install).toBe('npm install -g @google/gemini-cli') // not known: npm
    const brewed = by({ ...mac, npm: { globalWritable: false }, brew: true }).gemini
    expect([brewed.install, brewed.npm]).toEqual(['brew install gemini-cli', undefined]) // Homebrew brings its own Node.js
    expect(by({ ...mac, brew: true }).gemini.install).toBe('brew install gemini-cli')
    expect(by({ ...mac, npm: { globalWritable: false } }).gemini).toMatchObject({ install: 'sudo npm install -g @google/gemini-cli', sudo: true, npm: true })
    expect(by(mac).gemini).toMatchObject({ install: 'npm install -g @google/gemini-cli', npm: true })
    expect(by({ platform: 'win32', npm: { globalWritable: false } }).gemini.install).toBe('npm install -g @google/gemini-cli')
    // Run here, the shell ends once the command succeeded.
    expect(untilDone('codex login', 'darwin')).toBe('codex login && exit')
    expect(untilDone('codex login', 'win32')).toBe('codex login; if ($?) { exit }')
  })
})

describe('Onboarding', () => {
  it('nothing outside the desktop window, nothing once closed', () => {
    installRemote()
    const { container, rerender } = render(<Onboarding />)
    expect(container).toBeEmptyDOMElement()
    installBridge()
    act(() => useOnboarding.setState({ open: false }))
    rerender(<Onboarding />)
    expect(container).toBeEmptyDOMElement()
  })

  it('walks through welcome, agents, project, import and done — and remembers it is done', async () => {
    const bridge = installBridge({
      'agents:detect': () => agents(),
      'tools:runtimes': () => [...runtimes(), { name: 'brew', found: true, version: '4.6.3' }],
      'projects:list': () => [],
      'projects:pickFolder': () => ({ path: '/code/shop' }),
      'projects:add': () => project('shop'),
      'migrate:scan': () => [],
      'server:status': () => ({ running: false, configurable: false, urls: [], config: { enabled: false, lan: false, relay: false } }),
      'server:devices': () => [],
      'permission:grants': () => []
    })
    render(<Onboarding />)
    const dialog = screen.getByRole('dialog', { name: 'Set up Mindeck' })
    expect(within(dialog).getByText('Step 1 of 6')).toBeInTheDocument()
    expect(current()).toHaveTextContent('Welcome')
    expect(screen.getByText('Welcome to Mindeck')).toBeInTheDocument()
    // Language and look right here.
    fireEvent.click(screen.getByRole('radio', { name: 'Deutsch' }))
    expect(screen.getByText('Willkommen bei Mindeck')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'English' }))
    expect(screen.getByRole('radiogroup', { name: 'Mode' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Back/ })).not.toBeInTheDocument()

    next()
    expect(current()).toHaveTextContent('Coding agents')
    expect(screen.getByText('Checking …')).toBeInTheDocument()
    await settle()
    expect(screen.getByText('Installed · v2.1.0 · Signed in · Max plan')).toBeInTheDocument()
    expect(screen.getByText('Installed · v0.98.0 · Not signed in yet')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Run in terminal: codex login' })).toBeInTheDocument()
    // No npm yet, but Homebrew: Gemini CLI and Node.js through it.
    expect(screen.getAllByText('Not installed')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Copy: brew install gemini-cli' })).toBeInTheDocument()
    expect(screen.getByText('Mindeck needs Node.js to connect Codex and Gemini CLI.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy: brew install node' })).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument() // no instructions to follow elsewhere
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ done: false, step: 'agents' })

    next()
    expect(current()).toHaveTextContent('First project')
    await settle()
    expect(screen.getByText(/No project yet/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Choose a folder …' }))
    await settle()
    expect(screen.getByText('shop')).toBeInTheDocument()
    expect(screen.getByText('/code/shop')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Back/ }))
    expect(current()).toHaveTextContent('Coding agents')
    next()
    next()
    expect(current()).toHaveTextContent('VS Code / Cursor')
    await settle()
    expect(bridge.invoke).toHaveBeenCalledWith('migrate:scan', undefined)

    next()
    expect(current()).toHaveTextContent('Phone')
    await settle()
    next()
    expect(current()).toHaveTextContent('Done')
    expect(screen.getByText('Split screen')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Animation: one module, then a second one next to it' })).toBeInTheDocument()
    expect(screen.getByText('Command palette')).toBeInTheDocument()
    expect(screen.getByText('Agents')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Skip setup' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Start working/ }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ done: true, step: 'welcome' })
  })

  it('agents: copy a command, run it in a terminal here — once it succeeded, checked again by itself; check again by hand', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const written: unknown[] = []
    const bridge = installBridge({
      'agents:detect': () => agents({ gemini: { installed: true, signedIn: true, version: undefined } }),
      'tools:runtimes': () => runtimes({ found: true, version: '22.11.0' }),
      'terminal:list': () => [],
      'terminal:create': () => tab,
      'terminal:write': (p: unknown) => void written.push(p)
    })
    act(() => useOnboarding.setState({ step: 'agents' }))
    render(<Onboarding />)
    await settle()
    expect(screen.getByText('Installed · v22.11.0')).toBeInTheDocument()
    expect(screen.getByText('Installed · Signed in')).toBeInTheDocument() // Gemini: no version, no account shown
    expect(screen.queryByRole('button', { name: /Copy: brew install node/ })).not.toBeInTheDocument()

    vi.useFakeTimers()
    const copy = screen.getByRole('button', { name: 'Copy: codex login' })
    fireEvent.click(copy)
    await act(async () => {})
    expect(writeText).toHaveBeenCalledWith('codex login')
    expect(copy).toHaveAttribute('title', 'Copied')
    act(() => vi.advanceTimersByTime(1500))
    expect(copy).not.toHaveAttribute('title')
    vi.useRealTimers()
    writeText.mockRejectedValueOnce(new Error('denied'))
    fireEvent.click(copy)
    await settle()
    expect(copy).not.toHaveAttribute('title')

    fireEvent.click(screen.getByRole('button', { name: 'Run in terminal: codex login' }))
    await settle()
    expect(written).toEqual([{ id: 't-run', data: 'codex login && exit\r' }])
    expect(screen.getByTestId('xterm')).toHaveTextContent('t-run')
    expect(screen.getByText(/Runs in a terminal/)).toBeInTheDocument()

    const detects = () => bridge.invoke.mock.calls.filter(([c]) => c === 'agents:detect').length
    expect(detects()).toBe(1)
    // The sign-in went through: the shell ends, and the step looks again.
    act(() => useTerminals.getState().markExited('t-run', 0))
    await settle()
    expect(detects()).toBe(2)
    fireEvent.click(screen.getByRole('button', { name: /Check again/ }))
    await settle()
    expect(detects()).toBe(3)
  })

  it('agents: npm may not write its global folder and there is no Homebrew — Gemini CLI through sudo, and it says so', async () => {
    installBridge({
      'agents:detect': () => agents(),
      'tools:runtimes': () => [
        { name: 'node', found: true, version: '22.15.1' },
        { name: 'npm', found: true, version: '10.9.2', globalWritable: false },
        { name: 'git', found: false }
      ]
    })
    act(() => useOnboarding.setState({ step: 'agents' }))
    render(<Onboarding />)
    await settle()
    expect(screen.getByRole('button', { name: 'Copy: sudo npm install -g @google/gemini-cli' })).toBeInTheDocument()
    expect(screen.getByText(/so the command asks for your password/)).toBeInTheDocument()
  })

  it('agents: Windows commands; nothing to run for Node.js on Linux; a terminal that can’t open; checks that fail', async () => {
    useSession.setState({ info: undefined })
    installBridge({
      'agents:detect': () => agents({ claude: { installed: false } }),
      'tools:runtimes': () => fail('no'),
      'terminal:list': () => [],
      'terminal:create': () => fail('remote shells are off')
    })
    act(() => useOnboarding.setState({ step: 'agents' }))
    const { unmount } = render(<Onboarding />)
    await settle()
    // Unknown platform: the POSIX installer; Node.js only through its installer from nodejs.org.
    expect(screen.getByRole('button', { name: 'Copy: curl -fsSL https://claude.ai/install.sh | bash' })).toBeInTheDocument()
    expect(screen.getByText('Mindeck needs Node.js to connect Codex and Gemini CLI. Get the installer at nodejs.org.')).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Run in terminal: curl -fsSL https://claude.ai/install.sh | bash' }))
    await settle()
    expect(screen.getByText('remote shells are off')).toBeInTheDocument()
    expect(screen.queryByTestId('xterm')).not.toBeInTheDocument()
    unmount()

    useSession.setState({ info: { mode: 'desktop', version: '1.0.0', platform: 'win32', hostname: 'pc', remoteTerminal: false } })
    installBridge({ 'agents:detect': () => agents({ claude: { installed: false } }), 'tools:runtimes': () => runtimes() })
    render(<Onboarding />)
    await settle()
    expect(screen.getByRole('button', { name: 'Copy: irm https://claude.ai/install.ps1 | iex' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy: winget install --id OpenJS.NodeJS.LTS --exact' })).toBeInTheDocument()
  })

  it('agents: Git is missing — how to get it, per platform', async () => {
    for (const [platform, hint] of [
      ['darwin', /Apple’s installer/],
      ['win32', /Git Bash/],
      ['linux', /your package manager/]
    ] as const) {
      useSession.setState({ info: { mode: 'desktop', version: '1.0.0', platform, hostname: 'x', remoteTerminal: false } })
      installBridge({ 'agents:detect': () => agents(), 'tools:runtimes': () => [{ name: 'git', found: false }] })
      act(() => useOnboarding.setState({ step: 'agents' }))
      const { unmount } = render(<Onboarding />)
      await settle()
      expect(screen.getByText(hint)).toBeInTheDocument()
      unmount()
    }
  })

  it('phone: nothing reaches this computer until the user says so; then a code pairs the phone', async () => {
    const config = { enabled: true, lan: false, relay: false, tls: true, port: 7777, remoteTerminal: false, keepAwake: false }
    let status: Record<string, unknown> = { running: true, configurable: true, urls: ['https://127.0.0.1:7777'], config }
    let devices: unknown[] = []
    const bridge = installBridge({
      'server:status': () => status,
      'server:devices': () => devices,
      'permission:grants': () => [],
      'projects:list': () => [],
      'server:configure': (patch: object) => (status = { ...status, urls: ['https://192.168.1.4:7777'], config: { ...(status.config as object), ...patch } }),
      'server:createPairingCode': () => ({ code: '123456', expiresAt: '2027-01-01T00:10:00Z', role: 'member', urls: ['https://192.168.1.4:7777'] })
    })
    useSettings.setState({ server: undefined, devices: [], pairing: undefined, busy: false, error: undefined })
    act(() => useOnboarding.setState({ step: 'phone' }))
    const { unmount } = render(<Onboarding />)
    expect(screen.queryByText('Where may devices connect from?')).not.toBeInTheDocument() // not loaded yet
    await settle()
    expect(screen.getByText(/only if you allow it here/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Pair your phone' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Home network' }))
    await settle()
    expect(bridge.invoke).toHaveBeenCalledWith('server:configure', { enabled: true, lan: true, relay: false })
    fireEvent.click(screen.getByRole('button', { name: 'Pair your phone' }))
    await settle()
    expect(bridge.invoke).toHaveBeenCalledWith('server:createPairingCode', { role: 'member' })
    expect(screen.getByText('123456')).toBeInTheDocument()
    unmount()

    devices = [{ id: 'd', name: 'Pixel', role: 'member', createdAt: '2027-01-01T00:00:00Z' }]
    status = { ...status, running: false, relay: { state: 'connecting' }, config: { ...config, relay: true } }
    act(() => useSettings.setState({ pairing: undefined, error: 'port in use' }))
    render(<Onboarding />)
    await settle()
    expect(screen.getByRole('button', { name: 'Pair your phone' })).toBeDisabled()
    expect(screen.getByText('1 device is paired.')).toBeInTheDocument()
    expect(screen.getByText('port in use')).toBeInTheDocument()
  })

  it('a project that can’t be added says why; skipping and closing end the setup', async () => {
    installBridge({ 'projects:list': () => [project('api')], 'projects:pickFolder': () => fail('dialog failed') })
    act(() => useOnboarding.setState({ step: 'project' }))
    const { unmount } = render(<Onboarding />)
    await settle()
    expect(screen.getByText('api')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Choose a folder …' }))
    await settle()
    expect(screen.getByText('dialog failed')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Skip setup' }))
    expect(useOnboarding.getState()).toMatchObject({ open: false, done: true })
    unmount()

    act(() => useOnboarding.getState().restart())
    render(<Onboarding />)
    expect(current()).toHaveTextContent('Welcome')
    fireEvent.click(screen.getByRole('button', { name: 'Close setup' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('the browser package’s step, between moving over and done, when the core can import browser data', async () => {
    installBridge({ 'migrate:scan': () => [], 'server:status': () => fail('no'), 'server:devices': () => [] })
    const channels = IPC_CHANNELS as unknown as string[]
    channels.push(BROWSER_IMPORT_CHANNEL)
    try {
      fillBrowserImportSlot(({ next: done }: StepProps) => (
        <button type="button" onClick={done}>
          Import bookmarks
        </button>
      ))
      act(() => useOnboarding.setState({ step: 'import' }))
      render(<Onboarding />)
      expect(screen.getByText('Step 4 of 7')).toBeInTheDocument()
      next()
      expect(current()).toHaveTextContent('Browser data')
      fireEvent.click(screen.getByRole('button', { name: 'Import bookmarks' }))
      expect(current()).toHaveTextContent('Phone')
    } finally {
      channels.pop()
    }
  })

  it('a remembered step that isn’t there any more starts from the beginning', () => {
    installBridge()
    act(() => useOnboarding.setState({ step: 'browserImport' }))
    render(<Onboarding />)
    expect(current()).toHaveTextContent('Welcome')
  })
})

describe('Settings → Setup', () => {
  it('starts the setup again (desktop window only)', async () => {
    installBridge({ 'desktop:status': () => ({ platform: 'darwin', logsDir: '/l', secretsEncrypted: true, closeBehavior: 'ask' }) })
    act(() => useOnboarding.setState({ open: false, done: true, step: 'done' }))
    const { unmount } = render(<GeneralSection />)
    const row = (await screen.findByText('Run the setup again')).parentElement!.parentElement!
    expect(row).toHaveTextContent('Language, coding agents, the first project and moving over from VS Code — step by step.')
    fireEvent.click(within(row).getByRole('button', { name: 'Start setup' }))
    expect(useOnboarding.getState()).toMatchObject({ open: true, step: 'welcome' })
    unmount()
    delete (window as { mindeck?: unknown }).mindeck
    installRemote()
    render(<GeneralSection />)
    await settle()
    expect(screen.getByRole('heading', { name: 'General & appearance' })).toBeInTheDocument()
    expect(screen.queryByText('Run the setup again')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Start setup' })).not.toBeInTheDocument()
  })
})
