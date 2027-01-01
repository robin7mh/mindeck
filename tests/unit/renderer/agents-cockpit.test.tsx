import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fail, installBridge, installRemote, settle, choose } from './bridge'
import type { AgentAvailability, AgentSession } from '@shared/types/agents'
import { CLAUDE_MODELS, CLAUDE_MODES } from '@shared/types/claude'
import type { ChatMessage, PermissionRequest } from '@shared/types/ai'
import type { MindeckEvent } from '@shared/types/events'

// --- xterm (the session's terminal) and Monaco (diffs): jsdom runs neither ----------
const x = vi.hoisted(() => ({
  diff: { created: 0, models: [] as { value: string; path: string; disposed: boolean }[], disposed: 0 }
}))
vi.mock('@xterm/xterm', async () => (await import('./xtermFake')).xtermModule)
vi.mock('@xterm/addon-fit', async () => (await import('./xtermFake')).fitModule)
vi.mock('@xterm/addon-web-links', async () => (await import('./xtermFake')).webLinksModule)
vi.mock('@xterm/addon-search', async () => (await import('./xtermFake')).searchModule)
vi.mock('@xterm/addon-serialize', async () => (await import('./xtermFake')).serializeModule)
vi.mock('@xterm/addon-unicode11', async () => (await import('./xtermFake')).unicodeModule)
vi.mock('@xterm/addon-webgl', async () => (await import('./xtermFake')).webglModule)
vi.mock('@/features/editor/monaco/setup', () => ({
  THEME: 'mindeck',
  applyMonacoTheme: vi.fn(),
  monaco: {
    Uri: { file: (path: string) => ({ path }) },
    editor: {
      createModel: (value: string, _l: unknown, uri: { path: string }) => {
        const m = { value, path: uri.path, disposed: false, dispose: () => (m.disposed = true) }
        x.diff.models.push(m)
        return m
      },
      createDiffEditor: () => {
        x.diff.created += 1
        return { setModel: vi.fn(), dispose: () => (x.diff.disposed += 1) }
      }
    }
  }
}))

import { xt } from './xtermFake'
import { useAgents, useActiveSession } from '@/features/agents/sessions'
import { CACHED_CHATS, useAssistant } from '@/features/agents/store'
import { describeEvent } from '@/features/agents/format'
import { AgentsView } from '@/features/agents/components/AgentsView'
import { NewChatDialog } from '@/features/agents/components/NewChatDialog'
import { SessionPane } from '@/features/agents/components/SessionPane'
import { DiffModal, SessionSide } from '@/features/agents/components/SessionSide'
import { AssistantPane } from '@/features/agents/components/AssistantPane'
import { useProjects } from '@/features/projects/store'

const initialAgents = useAgents.getState()
const initialAssistant = useAssistant.getState()
beforeEach(() => {
  useAgents.setState(initialAgents, true)
  useAssistant.setState(initialAssistant, true)
  useProjects.setState({ projects: [project('p1', 'Demo'), project('p2', 'Site')], selectedId: undefined, load: vi.fn(async () => {}) })
  xt.terms.length = 0
  xt.fitThrows = false
  x.diff = { created: 0, models: [], disposed: 0 }
})

function project(id: string, name: string) {
  return { id, name, path: `/code/${id}`, addedAt: '', lastSeenAt: '' }
}
const session = (over: Partial<AgentSession> = {}): AgentSession => ({
  id: 's1',
  kind: 'claude-code',
  projectId: 'p1',
  projectName: 'Demo',
  title: 'Fix login',
  cwd: '/code/p1',
  isolated: false,
  status: 'idle',
  live: true,
  terminalId: 'pty1',
  plan: [],
  notes: [],
  createdAt: '2026-10-03T08:00:00.000Z',
  updatedAt: '2026-10-03T09:00:00.000Z',
  ...over
})
const claude = (over: Partial<AgentAvailability> = {}): AgentAvailability => ({
  kind: 'claude-code',
  name: 'Claude Code',
  installed: true,
  version: '2.1.287',
  signedIn: true,
  account: 'Pro plan',
  ready: true,
  ...over
})
const codex: AgentAvailability = { kind: 'codex', name: 'Codex', installed: true, version: '1.0.0', ready: false, hint: 'Coming to Mindeck soon' }
const msg = (id: string, role: ChatMessage['role'], text: string): ChatMessage => ({ id, role, parts: [{ type: 'text', text }], createdAt: '', status: 'done' })
const ag = () => useAgents.getState()

describe('useAgents store', () => {
  it('connects once (ref-counted), follows pushes and unsubscribes at the end', async () => {
    const bridge = installBridge({ 'agents:list': () => [session()] })
    const off1 = ag().connect()
    const off2 = ag().connect()
    await act(settle)
    expect(bridge.invoke.mock.calls.filter((c) => c[0] === 'agents:list')).toHaveLength(1)
    expect(ag().sessions).toHaveLength(1)

    act(() => bridge.emit('agents:changed', { session: session({ id: 's2', updatedAt: '2026-10-03T10:00:00.000Z' }) }))
    act(() => bridge.emit('agents:changed', { session: session({ status: 'working' }) }))
    expect(ag().sessions.map((s) => [s.id, s.status])).toEqual([
      ['s2', 'idle'],
      ['s1', 'working']
    ])
    act(() => bridge.emit('agents:message', { sessionId: 's1', message: msg('m', 'user', 'hi') })) // not loaded: ignored
    expect(ag().messages.s1).toBeUndefined()
    useAgents.setState({ messages: { s1: [] }, activeId: 's1', view: 'session' })
    act(() => bridge.emit('agents:message', { sessionId: 's1', message: msg('m', 'user', 'hi') }))
    expect(ag().messages.s1).toHaveLength(1)
    act(() => bridge.emit('agents:changed', { removed: 's2' }))
    expect(ag().view).toBe('session') // another one was removed
    act(() => bridge.emit('agents:changed', { removed: 's1' }))
    expect(ag()).toMatchObject({ sessions: [], activeId: undefined, view: 'empty' })

    off1()
    off2()
    expect(bridge.listenerCount('agents:changed')).toBe(0)
  })

  it('an answer about the changes that overtakes a newer one is dropped: the list shows the latest look', async () => {
    const answers: ((changes: unknown[]) => void)[] = []
    installBridge({
      'agents:changes': () => new Promise((resolve) => answers.push(resolve))
    })
    const older = ag().loadChanges('s1')
    const newer = ag().loadChanges('s1')
    const other = ag().loadChanges('s2')
    answers[1]([{ path: 'written.txt', status: 'added', added: 1, removed: 0 }])
    answers[2]([{ path: 'there.txt', status: 'added', added: 1, removed: 0 }])
    await Promise.all([newer, other])
    answers[0]([]) // asked before the file was written, answered after
    await older
    expect(ag().changes.s1).toEqual([{ path: 'written.txt', status: 'added', added: 1, removed: 0 }])
    expect(ag().changes.s2).toHaveLength(1)
  })

  it('opening a running session: what arrives while it loads is kept, the answer doesn’t replace it', async () => {
    let answer: (v: unknown) => void = () => {}
    const bridge = installBridge({ 'agents:list': () => [], 'agents:get': () => new Promise((r) => (answer = r)) })
    const off = ag().connect()
    await act(settle)
    const opening = ag().open('s1')
    // The agent's last answer lands after the snapshot was taken, before it arrives.
    act(() => bridge.emit('agents:message', { sessionId: 's1', message: msg('last', 'assistant', 'done') }))
    answer({ ...session(), messages: [msg('m1', 'user', 'hi'), msg('last', 'assistant', 'do')] })
    await opening
    expect(ag().messages.s1.map((m) => m.id)).toEqual(['m1', 'last'])
    expect(ag().messages.s1[1].parts).toEqual(msg('last', 'assistant', 'done').parts)
    off()
  })

  it('messages stay in memory for the sessions opened last; a removed session leaves nothing behind', async () => {
    installBridge({ 'agents:get': ({ id }: { id: string }) => ({ ...session({ id }), messages: [msg('m', 'user', id)] }), 'agents:remove': () => undefined, 'agents:list': () => [] })
    useAgents.setState({ messages: {}, changes: {}, branches: {} })
    for (let i = 0; i <= CACHED_CHATS; i += 1) await ag().open(`old${i}`)
    expect(ag().messages.old0).toBeUndefined()
    expect(ag().messages.old1).toBeDefined()
    expect(ag().messages[`old${CACHED_CHATS}`]).toBeDefined()

    useAgents.setState((s) => ({ changes: { ...s.changes, old1: [] }, branches: { ...s.branches, old1: null } }))
    await ag().remove('old1')
    expect(ag().messages.old1).toBeUndefined()
    expect(ag().changes.old1).toBeUndefined()
    expect('old1' in ag().branches).toBe(false)

    // Removed from elsewhere: just the same.
    const bridge = installBridge({ 'agents:list': () => [] })
    const off = ag().connect()
    await act(settle)
    act(() => bridge.emit('agents:changed', { removed: 'old2' }))
    expect(ag().messages.old2).toBeUndefined()
    off()
  })

  it('after an outage, a session not on screen comes back as the core has it, not as it was left', async () => {
    let a: ChatMessage[] = [{ ...msg('a1', 'assistant', 'half a sent'), status: 'streaming' }]
    const remote = installRemote({ 'agents:list': () => [], 'agents:get': ({ id }: { id: string }) => ({ ...session({ id }), messages: id === 'A' ? a : [msg('b1', 'user', 'hi')] }) })
    useAgents.setState({ messages: {}, activeId: undefined })
    const off = ag().connect()
    await act(settle)
    await ag().open('A')
    await ag().open('B')
    // The socket drops; A's turn ends on the core, no event says so.
    a = [msg('a1', 'assistant', 'half a sentence, then the rest')]
    await act(async () => {
      remote.resync()
      await settle()
    })
    await ag().open('A')
    expect(ag().messages.A[0]).toMatchObject({ status: 'done', parts: [{ text: 'half a sentence, then the rest' }] })

    // Nothing open, or the open session not loaded yet: nothing to keep.
    useAgents.setState({ activeId: undefined })
    await act(async () => {
      remote.resync()
      await settle()
    })
    expect(ag().messages).toEqual({})
    useAgents.setState({ activeId: 'B', messages: { A: [] } })
    await act(async () => {
      remote.resync()
      await settle()
    })
    expect(Object.keys(ag().messages)).toEqual(['B'])
    off()
  })

  it('after an outage of the push channel: statuses and the open session reload', async () => {
    let status: AgentSession['status'] = 'working'
    let messages = [msg('m1', 'user', 'hi')]
    const remote = installRemote({ 'agents:list': () => [session({ status })], 'agents:get': () => ({ ...session({ status }), messages }) })
    const off = ag().connect()
    await act(settle)
    // No session open: only the list.
    status = 'idle'
    await act(async () => {
      remote.resync()
      await settle()
    })
    expect(ag().sessions[0].status).toBe('idle')
    expect(remote.invoke.mock.calls.some((c) => c[0] === 'agents:get')).toBe(false)
    await ag().open('s1')
    // The gap swallowed the agent's answer and its status change.
    status = 'waiting'
    messages = [msg('m1', 'user', 'hi'), msg('m2', 'assistant', 'done')]
    await act(async () => {
      remote.resync()
      await settle()
    })
    expect(ag().sessions[0].status).toBe('waiting')
    expect(ag().messages.s1.map((m) => m.id)).toEqual(['m1', 'm2'])
    remote.routes['agents:get'] = () => fail('gone')
    await act(async () => {
      remote.resync()
      await settle()
    })
    expect(ag().error).toBe('gone')
    off()
  })

  it('refresh and detect report failures; the dialog detects agents', async () => {
    installBridge({ 'agents:list': () => fail('core down'), 'agents:detect': () => fail('probe failed') })
    await ag().refresh()
    expect(ag().error).toBe('core down')
    ag().openDialog('Fix it')
    expect(ag().dialog).toEqual({ prompt: 'Fix it' })
    await act(settle)
    expect(ag()).toMatchObject({ detecting: false, error: 'probe failed' })
    ag().closeDialog()
    expect(ag().dialog).toBeUndefined()
    installBridge({ 'agents:detect': () => [claude()] })
    await ag().detect()
    expect(ag().availability).toEqual([claude()])
  })

  it('create, open, send and the session actions', async () => {
    const calls: [string, unknown][] = []
    const route = (ch: string, value: unknown) => (p: unknown) => {
      calls.push([ch, p])
      return value
    }
    installBridge({
      'agents:create': route('agents:create', session({ id: 's9' })),
      'agents:get': route('agents:get', { ...session({ id: 's9', status: 'working' }), messages: [msg('u', 'user', 'go')] }),
      'agents:send': route('agents:send', undefined),
      'agents:interrupt': route('agents:interrupt', undefined),
      'agents:stop': route('agents:stop', undefined),
      'agents:resume': route('agents:resume', session()),
      'agents:changes': route('agents:changes', [{ path: 'a.ts', status: 'modified', added: 1, removed: 0 }]),
      'agents:branch': route('agents:branch', { pushed: true, merged: false, uncommitted: 0 }),
      'agents:diff': route('agents:diff', { path: 'a.ts', original: 'a', modified: 'b' }),
      'agents:accept': route('agents:accept', { files: 1 }),
      'agents:discard': route('agents:discard', undefined),
      'agents:remove': route('agents:remove', undefined)
    })
    expect(await ag().send('nobody listening')).toBe(false) // no active session
    await ag().interrupt() // no active session: nothing
    useAgents.setState({ dialog: {} })
    expect(await ag().create({ kind: 'claude-code', projectId: 'p1', prompt: 'go' })).toBe(true)
    expect(ag()).toMatchObject({ activeId: 's9', view: 'session', dialog: undefined, busy: false, messages: { s9: [] } })
    await ag().open('s9')
    expect(ag().messages.s9).toHaveLength(1)
    expect(ag().sessions[0].status).toBe('working')

    expect(await ag().send('hello')).toBe(true)
    expect(await ag().send('see', { refs: [{ kind: 'file', path: 'a.ts' }] })).toBe(true)
    expect(calls.filter(([ch]) => ch === 'agents:send').map(([, p]) => p)).toEqual([
      { id: 's9', text: 'hello' },
      { id: 's9', text: 'see', refs: [{ kind: 'file', path: 'a.ts' }] }
    ])
    await ag().interrupt()
    await ag().stop()
    await ag().resume('other')
    await ag().loadChanges()
    expect(ag().changes.s9).toHaveLength(1)
    await ag().loadBranch()
    expect(ag().branches.s9).toEqual({ pushed: true, merged: false, uncommitted: 0 })
    await ag().showDiff('a.ts')
    expect(ag().diff).toEqual({ path: 'a.ts', original: 'a', modified: 'b' })
    ag().closeDiff()
    expect(ag().diff).toBeUndefined()
    await ag().accept()
    expect(ag().changes.s9).toEqual([])
    await ag().discard()
    expect(ag().busy).toBe(false)
    expect(calls.map(([c]) => c)).toEqual([
      'agents:create',
      'agents:get',
      'agents:send',
      'agents:send',
      'agents:interrupt',
      'agents:stop',
      'agents:resume',
      'agents:changes',
      'agents:branch',
      'agents:diff',
      'agents:accept',
      'agents:discard'
    ])
    expect(calls[6][1]).toEqual({ id: 'other' })

    useAgents.setState({ sessions: [session({ id: 'keep' }), ...ag().sessions] })
    await ag().remove('keep') // not the active one
    expect(ag().activeId).toBe('s9')
    await ag().remove('s9')
    expect(ag()).toMatchObject({ activeId: undefined, view: 'empty', sessions: [] })
    ag().showAssistant()
    expect(ag().view).toBe('assistant')
  })

  it('rename, a shell for the session', async () => {
    installBridge({
      'agents:rename': ({ title }: { title: string }) => session({ title }),
      'agents:shell': () => ({ terminalId: 'sh1' })
    })
    useAgents.setState({ sessions: [session()] })
    await ag().rename('s1', 'Auth fix')
    expect(ag().sessions[0].title).toBe('Auth fix')
    expect(await ag().openShell('s1')).toBe('sh1')
    expect(ag().error).toBeUndefined()

    installBridge({ 'agents:shell': () => fail('folder gone') })
    expect(await ag().openShell('s1')).toBeUndefined()
    expect(ag().error).toBe('folder gone')
  })

  it('failures land in error (and clear)', async () => {
    installBridge({
      'agents:create': () => fail('no claude'),
      'agents:get': () => fail('gone'),
      'agents:send': () => fail('not running'),
      'agents:accept': () => fail('conflict')
    })
    expect(await ag().create({ kind: 'claude-code', projectId: 'p1' })).toBe(false)
    expect(ag()).toMatchObject({ error: 'no claude', busy: false })
    await ag().open('s1')
    expect(ag().error).toBe('gone')
    expect(await ag().send('x')).toBe(false)
    expect(ag().error).toBe('not running')
    await ag().accept()
    expect(ag()).toMatchObject({ error: 'conflict', busy: false })
    ag().clearError()
    expect(ag().error).toBeUndefined()
  })

  it('useActiveSession: the open session and its messages', () => {
    let seen: ReturnType<typeof useActiveSession> | undefined
    const Probe = () => {
      seen = useActiveSession()
      return null
    }
    render(<Probe />)
    expect(seen).toEqual({ session: undefined, messages: [] })
    act(() => useAgents.setState({ sessions: [session()], activeId: 's1', messages: { s1: [msg('m', 'user', 'x')] } }))
    expect(seen!.session!.id).toBe('s1')
    expect(seen!.messages).toHaveLength(1)
  })

  it('describes session events for the activity timeline', () => {
    const e = (type: string, payload: Record<string, unknown>) => ({ id: '1', type, ts: '', actor: { kind: 'agent' }, payload }) as MindeckEvent
    expect(describeEvent(e('session.started', { agent: 'Claude Code', title: 'Fix login' }))).toEqual({ text: 'Claude Code started: Fix login', tone: 'cyan' })
    expect(describeEvent(e('session.started', {}))).toEqual({ text: 'Agent started:', tone: 'cyan' })
    expect(describeEvent(e('session.ended', { code: 2 }))).toEqual({ text: 'Session ended (exit code 2)', tone: 'warn' })
    expect(describeEvent(e('session.ended', { code: 0 }))).toEqual({ text: 'Session ended', tone: 'muted' })
  })

  it('describes what a paired device did with the files', () => {
    const e = (type: string, payload: Record<string, unknown>) => ({ id: '1', type, ts: '', actor: { kind: 'device', id: 'd1' }, payload }) as MindeckEvent
    const text = (type: string, payload: Record<string, unknown>) => describeEvent(e(type, { device: 'iPhone', ...payload })).text
    expect(text('device.files', { action: 'download', path: '/home/ada/a.pdf' })).toBe('iPhone downloaded /home/ada/a.pdf')
    expect(text('device.files', { action: 'rename', path: '/a.txt', dest: '/b.txt' })).toBe('iPhone renamed /a.txt → /b.txt')
    expect(text('device.files', { action: 'move', paths: ['/a', '/b', '/c'], count: 3, dest: '/Archive' })).toBe('iPhone moved 3 items → /Archive')
    expect(text('device.files', { action: 'copy', paths: ['/a'], count: 1, dest: '/USB' })).toBe('iPhone copied /a → /USB')
    expect(text('device.files', { action: 'undo', count: 1 })).toBe('iPhone undid a move')
    expect(text('device.files', { action: 'mkdir', paths: [] })).toBe('iPhone created the folder ')
    expect(text('device.files', { action: 'something-new' })).toBe('iPhone: something-new')
    expect(text('device.inbox', { action: 'agents:create' })).toBe('Started a job from iPhone that had waited for this computer')
    expect(text('device.inbox', { action: 'agents:send' })).toBe('Delivered a message from iPhone that had waited for this computer')
    expect(text('device.inbox', { action: 'inbox-failed' })).toBe('A waiting job from iPhone could not start')
    expect(describeEvent(e('device.files', { device: 'iPhone', action: 'trash', paths: ['/a'], count: 1 }))).toEqual({ text: 'iPhone moved /a to the trash', tone: 'warn' })
    expect(describeEvent(e('device.files', { device: 'iPhone', action: 'download', path: '/a' })).tone).toBe('cyan')
  })
})

describe('NewChatDialog', () => {
  const dialog = (props: { prompt?: string; onOpenSettings?: () => void } = {}) => render(<NewChatDialog onOpenSettings={props.onOpenSettings ?? vi.fn()} prompt={props.prompt} />)

  it('picks the ready agent, the project, an own folder when the project is busy; starts with the first message', async () => {
    const create = vi.fn(async () => true)
    useAgents.setState({ availability: [claude(), codex], create, sessions: [session({ projectId: 'p1', terminalId: 'x' })] })
    useProjects.setState({ selectedId: 'p1' })
    dialog({ prompt: 'Fix the login' })
    expect(screen.getByRole('button', { name: /Claude Code/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Pro plan · v2.1.287')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Codex/ })).toBeDisabled()
    expect(screen.getByText('Coming to Mindeck soon')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Mindeck Assistant/ })).toBeDisabled() // no API key
    expect(screen.getByLabelText('Own working folder')).toBeChecked() // another agent works in p1
    expect(screen.getByText(/Another agent works in this project/)).toBeInTheDocument()
    expect(screen.getByLabelText('First message')).toHaveValue('Fix the login')

    choose('Project', /^Site/)
    expect(screen.getByLabelText('Own working folder')).not.toBeChecked()
    fireEvent.click(screen.getByLabelText('Own working folder'))
    fireEvent.click(screen.getByText('Start'))
    await act(settle)
    expect(create).toHaveBeenCalledWith({ kind: 'claude-code', projectId: 'p2', isolated: true, prompt: 'Fix the login', model: 'default', mode: 'default' })

    // Claude Code starts with a model and a permission mode of the user's choice.
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Default model')
    choose('Model', 'Opus')
    choose('Mode', /^Plan first/)
    fireEvent.change(screen.getByLabelText('First message'), { target: { value: '   ' } })
    fireEvent.click(screen.getByText('Start'))
    await act(settle)
    expect(create).toHaveBeenLastCalledWith({ kind: 'claude-code', projectId: 'p2', isolated: true, prompt: undefined, model: 'opus', mode: 'plan' })

    // No project, for a coding agent too: an empty folder of its own — no worktree to choose.
    choose('Project', 'No project')
    expect(screen.queryByLabelText('Own working folder')).toBeNull()
    expect(screen.getByText(/Without a project, the agent works in an empty folder of its own/)).toBeInTheDocument()
    fireEvent.click(screen.getByText('Start'))
    await act(settle)
    expect(create).toHaveBeenLastCalledWith({ kind: 'claude-code', prompt: undefined, model: 'opus', mode: 'plan' })
  })

  it('goes on with a Claude Code chat from the terminal: this project’s, filtered, under its own id', async () => {
    const chats = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, title: i ? `Chat ${i}` : 'Fix the login', updatedAt: '2026-10-03T09:00:00.000Z' }))
    const lists: Record<string, () => unknown> = { p1: () => chats(9), p2: () => [] }
    const bridge = installBridge({ 'agents:claudeChats': (req) => lists[(req as { projectId: string }).projectId]() })
    const create = vi.fn(async () => true)
    const open = vi.fn(async () => {})
    useAgents.setState({ availability: [claude(), { ...codex, ready: true }], create, open })
    useProjects.setState({ selectedId: 'p1' })
    dialog()
    fireEvent.click(screen.getByRole('radio', { name: 'Continue a chat' }))
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(screen.queryByLabelText('First message')).toBeNull() // it goes on where it stopped
    expect(screen.queryByLabelText('Own working folder')).toBeNull() // its chats belong to the project's folder
    await act(settle)
    expect(bridge.invoke).toHaveBeenCalledWith('agents:claudeChats', { projectId: 'p1' })
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()

    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'nothing like it' } })
    expect(screen.getByText('No chat matches.')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: ' LOGIN ' } })
    const row = screen.getByRole('button', { name: /Fix the login/ })
    expect(screen.queryByRole('button', { name: /Chat 1/ })).toBeNull()
    fireEvent.click(row)
    expect(row).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await act(settle)
    expect(create).toHaveBeenCalledWith({ kind: 'claude-code', projectId: 'p1', resume: 'c0', model: 'default', mode: 'default' })
    expect(open).toHaveBeenCalledWith('c0') // with its last messages

    // It could not be taken up: the dialog stays and says why.
    create.mockResolvedValueOnce(false)
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await act(settle)
    expect(open).toHaveBeenCalledTimes(1)

    // Another project: its chats, nothing picked — here there are none; then a core that refuses; then no project.
    choose('Project', /^Site/)
    await act(settle)
    expect(screen.getByText(/No Claude Code chats from the terminal/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    lists.p1 = () => fail('not allowed')
    choose('Project', /^Demo/)
    await act(settle)
    expect(screen.getByText('not allowed')).toBeInTheDocument()
    choose('Project', 'No project')
    expect(screen.getByText('Pick a project to continue one of its chats.')).toBeInTheDocument()
    // Only Claude Code has such chats.
    fireEvent.click(screen.getByRole('button', { name: /Codex/ }))
    expect(screen.queryByRole('radio', { name: 'Continue a chat' })).toBeNull()
    expect(screen.getByLabelText('First message')).toBeInTheDocument()
  })

  it('an answer for the project chosen before is not shown', async () => {
    const answers: Record<string, (v: unknown) => void> = {}
    const refusals: Record<string, (e: Error) => void> = {}
    installBridge({ 'agents:claudeChats': (req) => new Promise((resolve, reject) => ([answers[(req as { projectId: string }).projectId], refusals[(req as { projectId: string }).projectId]] = [resolve, reject])) })
    useAgents.setState({ availability: [claude()] })
    useProjects.setState({ selectedId: 'p1' })
    dialog()
    fireEvent.click(screen.getByRole('radio', { name: 'Continue a chat' }))
    await act(settle)
    choose('Project', /^Site/)
    await act(settle)
    answers.p1([{ id: 'x', title: 'Of Demo', updatedAt: '2026-10-03T09:00:00.000Z' }])
    await act(settle)
    expect(screen.queryByText('Of Demo')).toBeNull()
    choose('Project', /^Demo/)
    await act(settle)
    refusals.p2(new Error('too late'))
    answers.p1([{ id: 'x', title: 'Of Demo', updatedAt: '2026-10-03T09:00:00.000Z' }])
    await act(settle)
    expect(screen.getByText('Of Demo')).toBeInTheDocument()
    expect(screen.queryByLabelText('Search chats')).toBeNull() // few: nothing to search
    expect(screen.queryByText('too late')).toBeNull()
  })

  it('Mindeck Assistant: chosen when no agent is ready; sends the first message into a new assistant chat', async () => {
    const a = { newChat: vi.fn(), setProject: vi.fn(), send: vi.fn(async () => true) }
    useAssistant.setState({ status: { configured: true, model: 'claude-opus-5-5', cloud: null, source: 'stored', settings: { model: 'm', effort: 'high', inline: false, inlineModel: 'claude-opus-5-5', cloudModel: 'claude-haiku-5-5' } }, ...a })
    useAgents.setState({ availability: [claude({ ready: false, signedIn: false, hint: 'Sign in once: claude auth login' })] })
    dialog({ prompt: 'Hello' })
    await act(settle)
    expect(screen.getByRole('button', { name: /Mindeck Assistant/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Sign in once: claude auth login')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Mindeck Assistant/ })).toHaveTextContent('API key')
    act(() => useAssistant.setState((st) => ({ status: { ...st.status!, source: 'cloud' } })))
    expect(screen.getByRole('button', { name: /Mindeck Assistant/ })).toHaveTextContent('Through your Mindeck account')
    expect(screen.queryByLabelText('Own working folder')).toBeNull()
    choose('Project', 'No project') // "No project" exists for the assistant
    fireEvent.click(screen.getByText('Start'))
    await act(settle)
    expect(a.newChat).toHaveBeenCalledWith('assistant')
    expect(a.setProject).toHaveBeenCalledWith(undefined)
    expect(a.send).toHaveBeenCalledWith('Hello')
    expect(ag().view).toBe('assistant')
  })

  it('assistant without a first message; switching between agents', async () => {
    const a = { newChat: vi.fn(), setProject: vi.fn(), send: vi.fn(async () => true) }
    useAssistant.setState({ status: { configured: true, model: 'claude-opus-5-5', cloud: null, source: 'stored', settings: { model: 'm', effort: 'high', inline: false, inlineModel: 'claude-opus-5-5', cloudModel: 'claude-haiku-5-5' } }, ...a })
    useAgents.setState({ availability: [claude()], create: vi.fn(async () => true) })
    dialog()
    fireEvent.click(screen.getByRole('button', { name: /Mindeck Assistant/ }))
    fireEvent.click(screen.getByText('Start'))
    await act(settle)
    expect(a.setProject).toHaveBeenCalledWith('p1')
    expect(a.send).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Claude Code/ }))
    expect(screen.getByLabelText('Own working folder')).toBeInTheDocument()
  })

  it('waits for detection, links to Settings, closes; no choice: nothing to start; no projects: an agent starts without one', async () => {
    const onOpenSettings = vi.fn()
    useAgents.setState({ detecting: true, availability: [] })
    useProjects.setState({ projects: [] })
    dialog({ onOpenSettings })
    expect(screen.getByText('Looking for your agents…')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Project' })).toHaveTextContent('No project')
    expect(screen.getByText('Start')).toBeDisabled()
    fireEvent.submit(screen.getByText('Start').closest('form')!) // no choice: ignored
    fireEvent.click(screen.getByText(/API keys and agent sign-in live in Settings/))
    expect(onOpenSettings).toHaveBeenCalled()

    const create = vi.fn(async () => true)
    useAgents.setState({ dialog: {}, detecting: false, availability: [claude()], error: 'no claude', busy: true, create })
    await act(settle)
    expect(screen.getByText('no claude')).toBeInTheDocument()
    expect(screen.getByText('Start').querySelector('.animate-spin')).not.toBeNull()
    act(() => useAgents.setState({ busy: false }))
    fireEvent.submit(screen.getByText('Start').closest('form')!) // no project: Claude Code in a folder of its own
    await act(settle)
    expect(create).toHaveBeenCalledWith({ kind: 'claude-code', prompt: undefined, model: 'default', mode: 'default' })
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' })
    expect(ag().dialog).toEqual({})
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(ag().dialog).toBeUndefined()
    useAgents.setState({ dialog: {} })
    fireEvent.click(screen.getByLabelText('Close'))
    useAgents.setState({ dialog: {} })
    fireEvent.click(screen.getByText('Cancel'))
    expect(ag().dialog).toBeUndefined()
  })
})

describe('SessionPane', () => {
  const pane = (s: AgentSession, messages: ChatMessage[] = []) => render(<SessionPane session={s} messages={messages} />)

  it('a session without a project says so — in its header and before the first message', () => {
    installBridge({})
    pane(session({ projectId: '', projectName: '', status: 'idle', cwd: '/h/Mindeck/chats/2026-11-10-abcd1234' }))
    expect(screen.getAllByText(/No project/)).toHaveLength(2)
    expect(screen.getByText('Claude Code · No project')).toBeInTheDocument()
  })

  it('starting: explains; the terminal opens by itself only when the start takes long (a question there); ends', async () => {
    installBridge({ 'terminal:attach': () => ({ buffer: 'trust?', end: 6 }) })
    const stop = vi.fn(async () => {})
    useAgents.setState({ stop })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { rerender } = pane(session({ status: 'starting', branch: 'mindeck/abc' }))
    expect(screen.getByText(/Claude Code is starting/)).toBeInTheDocument()
    expect(screen.getByText(/mindeck\/abc/)).toBeInTheDocument()
    expect(screen.getByText('· Starting…')).toBeInTheDocument()
    // A quick start (a resume, a trusted folder): ready before the grace — no terminal flashes up.
    await act(() => vi.advanceTimersByTimeAsync(1000))
    rerender(<SessionPane session={session({ status: 'idle', branch: 'mindeck/abc' })} messages={[]} />)
    await act(() => vi.advanceTimersByTimeAsync(5000))
    expect(xt.terms).toHaveLength(0)
    // The next start takes long: the agent asks something in its terminal, which opens.
    rerender(<SessionPane session={session({ status: 'starting', branch: 'mindeck/abc', terminalId: 'pty2' })} messages={[]} />)
    await act(() => vi.advanceTimersByTimeAsync(2900))
    expect(xt.terms).toHaveLength(0)
    await act(() => vi.advanceTimersByTimeAsync(100))
    vi.useRealTimers()
    await act(settle)
    expect(xt.terms).toHaveLength(1)
    expect(xt.terms[0].written).toContain('trust?')
    expect(screen.getByLabelText('Hide terminal')).toBeInTheDocument()
    await act(() => new Promise((r) => requestAnimationFrame(() => r(undefined))))
    expect(xt.terms[0].focus).toHaveBeenCalled() // ready to answer the prompt
    fireEvent.click(screen.getByLabelText('End session'))
    expect(stop).toHaveBeenCalledWith('s1')
  })

  it('working: interrupt, terminal toggle, approvals inline, messages go to the agent', async () => {
    const bridge = installBridge({ 'terminal:attach': () => ({ buffer: '', end: 0 }) })
    const interrupt = vi.fn(async () => {})
    const send = vi.fn(async () => true)
    const respond = vi.fn(async () => {})
    const req = { id: 'req1', conversationId: 's1', toolTitle: 'Run command', risk: 'execute', summary: 'Run command: npm test', allowAlways: false } as PermissionRequest
    useAgents.setState({ interrupt, send })
    useAssistant.setState({ pending: [req, { ...req, id: 'other', conversationId: 'x' }], respond })
    const messages: ChatMessage[] = [
      msg('u', 'user', 'run the tests'),
      { id: 'a', role: 'assistant', createdAt: '', status: 'streaming', parts: [{ type: 'tool', id: 't', name: 'Bash', title: 'Run command', risk: 'execute', input: { command: 'npm test' }, status: 'awaiting-approval', requestId: 'req1' }] }
    ]
    const { rerender } = pane(session({ status: 'approval' }), messages)
    expect(screen.getByText('· Needs your approval')).toBeInTheDocument()
    expect(xt.terms).toHaveLength(0) // terminal only on request
    fireEvent.click(screen.getByLabelText('Interrupt'))
    fireEvent.click(screen.getByLabelText('Stop')) // the composer's stop does the same
    expect(interrupt).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByText('Allow once'))
    expect(respond).toHaveBeenCalledWith('req1', 'once')

    fireEvent.click(screen.getByLabelText('Show terminal'))
    await act(settle)
    expect(xt.terms).toHaveLength(1)
    fireEvent.click(screen.getByLabelText('Hide terminal'))
    await act(settle) // the view is disposed a task later
    expect(xt.terms[0].disposed).toBe(true)

    rerender(<SessionPane session={session({ status: 'idle' })} messages={messages} />)
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'next step' } })
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter' })
    await act(settle)
    expect(send).toHaveBeenCalledWith('next step', { refs: [], images: [] })
    expect(screen.queryByLabelText('Interrupt')).toBeNull()
    void bridge
  })

  it('an approval that belongs to no tool card (a Mindeck tool\'s own gate) shows at the end of the thread', () => {
    installBridge({})
    const respond = vi.fn(async () => {})
    const gate = { id: 'gate1', conversationId: 's1', toolTitle: 'Append to note', risk: 'write', summary: 'Append to Plan.md', allowAlways: true } as PermissionRequest
    useAssistant.setState({ pending: [gate, { ...gate, id: 'elsewhere', conversationId: 'x', summary: 'Not this session' }], respond })
    pane(session({ status: 'working' }), [msg('u', 'user', 'note it')])
    expect(screen.getByText('Append to Plan.md')).toBeInTheDocument()
    expect(screen.queryByText('Not this session')).toBeNull()
    fireEvent.click(screen.getByText('Allow once'))
    expect(respond).toHaveBeenCalledWith('gate1', 'once')
  })

  it('waiting: the terminal opens (even when it can\'t be measured yet); its end is noted', async () => {
    const bridge = installBridge({ 'terminal:attach': () => ({ buffer: '', end: 0 }) })
    xt.fitThrows = true
    pane(session({ status: 'waiting' }))
    await act(settle)
    await act(() => new Promise((r) => requestAnimationFrame(() => r(undefined))))
    expect(xt.terms[0].focus).toHaveBeenCalled()
    act(() => bridge.emit('terminal:exit', { id: 'pty1', exitCode: 0 }))
    expect(xt.terms[0].written.join('')).toContain('[the agent ended]')
  })

  it('ended: resume; errors from the session and the store (dismissible); empty state', async () => {
    const resume = vi.fn(async () => {})
    const clearError = vi.fn()
    useAgents.setState({ resume, clearError, error: 'not running' })
    const { rerender } = pane(session({ status: 'error', live: false, terminalId: undefined, error: 'Claude Code stopped right away' }))
    expect(screen.getByText('not running')).toBeInTheDocument() // the newer, store error wins
    fireEvent.click(screen.getByLabelText('Dismiss'))
    expect(clearError).toHaveBeenCalled()
    act(() => useAgents.setState({ error: undefined }))
    rerender(<SessionPane session={session({ status: 'error', live: false, terminalId: undefined, error: 'Claude Code stopped right away' })} messages={[]} />)
    expect(screen.getByText('Claude Code stopped right away')).toBeInTheDocument()
    expect(screen.queryByLabelText('Dismiss')).toBeNull()
    expect(screen.getByText(/Runs with your own Claude Code sign-in/)).toBeInTheDocument()
    expect(screen.getByLabelText('Message')).toBeDisabled()
    expect(screen.getByLabelText('Message')).toHaveAttribute('placeholder', 'Resume the session to continue')
    expect(screen.getByLabelText('Show terminal')).toHaveAttribute('title', "A shell in the session's folder") // the agent's own is gone
    fireEvent.click(screen.getByLabelText('Resume'))
    expect(resume).toHaveBeenCalledWith('s1')
  })

  it('the name: click, edit, Enter or leaving saves; Esc or nothing new keeps it', () => {
    const rename = vi.fn(async () => {})
    useAgents.setState({ rename })
    const { rerender } = pane(session())
    const input = screen.getByLabelText('Session name')
    expect(input).toHaveValue('Fix login')
    fireEvent.change(input, { target: { value: '  Auth fix ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.blur(input)
    expect(rename).toHaveBeenCalledWith('s1', 'Auth fix')

    rerender(<SessionPane session={session({ title: 'Auth fix' })} messages={[]} />)
    const fresh = screen.getByLabelText('Session name')
    expect(fresh).toHaveValue('Auth fix')
    fireEvent.change(fresh, { target: { value: 'Oops' } })
    fireEvent.keyDown(fresh, { key: 'Escape' })
    expect(fresh).toHaveValue('Auth fix')
    fireEvent.change(fresh, { target: { value: '   ' } })
    fireEvent.blur(fresh)
    expect(fresh).toHaveValue('Auth fix')
    fireEvent.keyDown(fresh, { key: 'a' })
    expect(rename).toHaveBeenCalledTimes(1)
  })

  it('the repo page (GitHub, GitLab, any host); no VS Code', () => {
    installBridge()
    const { rerender } = pane(session({ repoUrl: 'https://github.com/me/demo', worktree: '/wt', cwd: '/wt' }))
    expect(screen.getByText('GitHub').closest('a')).toHaveAttribute('href', 'https://github.com/me/demo')
    expect(screen.queryByText('VS Code')).toBeNull() // Mindeck is the editor

    rerender(<SessionPane session={session({ repoUrl: 'https://gitlab.example.com/g/demo' })} messages={[]} />)
    expect(screen.getByText('GitLab')).toBeInTheDocument()
    rerender(<SessionPane session={session({ repoUrl: 'https://git.example.org/me/demo' })} messages={[]} />)
    expect(screen.getByText('git.example.org')).toBeInTheDocument()
    rerender(<SessionPane session={session()} messages={[]} />)
    expect(screen.queryByText('git.example.org')).toBeNull()
    // A remote with an odd host (from the repo's own config) or no web scheme: no link, no crash.
    for (const repoUrl of ['https://exa mple/a/b', 'javascript:alert(1)']) {
      rerender(<SessionPane session={session({ repoUrl })} messages={[]} />)
      expect(screen.queryByText('exa mple')).toBeNull() // rendering did not throw: no label either
      expect(document.querySelector(`a[href="${repoUrl}"]`)).toBeNull()
    }
  })
})

describe('the composer in the cockpit', () => {
  it('switches model and mode through the core; a failure shows; a removed session leaves no draft', async () => {
    installBridge({
      'agents:configure': (p: { id: string; model?: string }) => (p.model === 'bad' ? fail('Unknown model: bad') : session({ id: p.id, model: p.model })),
      'agents:remove': () => undefined
    })
    useAgents.setState({ sessions: [session()], activeId: 's1' })
    await ag().configure({ model: 'opus' })
    expect(ag().sessions[0].model).toBe('opus')
    await ag().configure({ model: 'bad' })
    expect(ag().error).toBe('Unknown model: bad')
    localStorage.setItem('mindeck.agents.draft.s1', JSON.stringify({ text: 'half', refs: [] }))
    await ag().remove('s1')
    expect(localStorage.getItem('mindeck.agents.draft.s1')).toBeNull()
  })

  it('Claude Code: models and permission modes in the composer; the mode applies from the next start while it runs', () => {
    const configure = vi.fn(async () => {})
    useAgents.setState({ configure })
    const claudeSession = session({ models: CLAUDE_MODELS, modes: CLAUDE_MODES, model: 'sonnet', mode: 'default', images: true, commands: [] })
    const { rerender } = render(<SessionPane session={claudeSession} messages={[]} />)
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Sonnet')
    expect(screen.getByRole('combobox', { name: 'Mode' })).toHaveTextContent('Ask before edits')
    expect(screen.getByLabelText('Attach an image')).toBeInTheDocument()
    choose('Model', 'Default model')
    expect(configure).toHaveBeenLastCalledWith({ model: 'default' })
    fireEvent.click(screen.getByRole('combobox', { name: 'Mode' }))
    expect(screen.getByRole('option', { name: /Plan first/ })).toHaveTextContent('Takes effect when the session starts again')
    fireEvent.click(screen.getByRole('option', { name: /Plan first/ }))
    expect(configure).toHaveBeenLastCalledWith({ mode: 'plan' })
    rerender(<SessionPane session={{ ...claudeSession, live: false, model: undefined, mode: undefined }} messages={[]} />)
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Default model')
    expect(screen.getByRole('combobox', { name: 'Mode' })).toHaveTextContent('Default mode')
  })

  it('ACP agents: the names they give; no pickers when they offer none', () => {
    const acp = session({ kind: 'codex', terminalId: undefined, models: [{ id: 'gpt-5', name: 'GPT-5', description: 'Smart' }], modes: [{ id: 'auto', name: 'Auto', description: 'Runs on its own' }], model: 'gpt-5', mode: 'auto' })
    const { rerender } = render(<SessionPane session={acp} messages={[]} />)
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('GPT-5')
    fireEvent.click(screen.getByRole('combobox', { name: 'Mode' }))
    expect(screen.getByRole('option', { name: /Auto/ })).toHaveTextContent('Runs on its own')
    rerender(<SessionPane session={{ ...acp, models: [], modes: undefined }} messages={[]} />)
    expect(screen.queryByRole('combobox', { name: 'Model' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Mode' })).toBeNull()
  })

  it('the chat shows what a message carried', () => {
    render(
      <SessionPane
        session={session()}
        messages={[{ ...msg('u', 'user', ''), attachments: [{ kind: 'file', label: 'src/a.ts' }, { kind: 'image', label: 'shot.png' }] }]}
      />
    )
    expect(screen.getByRole('list', { name: 'Attached' })).toHaveTextContent('src/a.tsshot.png')
  })

  it('a new Codex chat starts without Claude\'s options', async () => {
    const create = vi.fn(async () => true)
    useAgents.setState({ availability: [claude(), { ...codex, ready: true }], create })
    useProjects.setState({ selectedId: 'p1' })
    render(<NewChatDialog onOpenSettings={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /Codex/ }))
    expect(screen.queryByRole('combobox', { name: 'Model' })).toBeNull()
    fireEvent.click(screen.getByText('Start'))
    await act(settle)
    expect(create).toHaveBeenCalledWith({ kind: 'codex', projectId: 'p1', isolated: false, prompt: undefined })
  })
})

describe('SessionPane for ACP agents', () => {
  it('Codex: no terminal of its own; starting needs nothing from the user; messages go to the agent', () => {
    render(<SessionPane session={session({ kind: 'codex', status: 'starting', terminalId: undefined })} messages={[]} />)
    expect(screen.getByText('Codex is starting.')).toBeInTheDocument()
    expect(screen.getByLabelText('Show terminal')).toBeInTheDocument() // a shell, on request only
    expect(screen.queryByLabelText('Hide terminal')).toBeNull()
    expect(screen.getByText('Codex · Demo')).toBeInTheDocument()
    expect(screen.getByText(/Runs with your own Codex sign-in/)).toBeInTheDocument()
    expect(screen.getByLabelText('Message')).toHaveAttribute('placeholder', 'Message Codex…')
    expect(xt.terms).toHaveLength(0)
  })
})

describe('SessionPane: a shell for agents without a terminal', () => {
  it('opens a shell in the session\'s folder on request, hides it, notes its end; a failure shows nothing', async () => {
    const bridge = installBridge({ 'terminal:attach': () => ({ buffer: '$ ', end: 2 }) })
    const openShell = vi.fn(async () => 'sh1')
    useAgents.setState({ openShell })
    render(<SessionPane session={session({ kind: 'codex', terminalId: undefined })} messages={[]} />)
    fireEvent.click(screen.getByLabelText('Show terminal'))
    await act(settle)
    expect(openShell).toHaveBeenCalledWith('s1')
    expect(xt.terms).toHaveLength(1)
    expect(xt.terms[0].written).toContain('$ ')
    act(() => bridge.emit('terminal:exit', { id: 'sh1', exitCode: 0 }))
    expect(xt.terms[0].written.join('')).toContain('[the shell ended]')
    fireEvent.click(screen.getByLabelText('Hide terminal'))
    await act(settle) // the view is disposed a task later
    expect(xt.terms[0].disposed).toBe(true)

    openShell.mockResolvedValueOnce(undefined as never)
    fireEvent.click(screen.getByLabelText('Show terminal'))
    await act(settle)
    expect(xt.terms).toHaveLength(1)
    expect(screen.getByLabelText('Show terminal')).toBeInTheDocument()
  })
})

describe('SessionSide and diffs', () => {
  it('changes with diffs; own working folder: take over or (after asking) discard', async () => {
    const loadChanges = vi.fn(async () => {})
    const loadBranch = vi.fn(async () => {})
    const showDiff = vi.fn(async () => {})
    const accept = vi.fn(async () => {})
    const discard = vi.fn(async () => {})
    useAgents.setState({
      loadChanges,
      loadBranch,
      showDiff,
      accept,
      discard,
      changes: {
        s1: [
          { path: 'a.ts', status: 'modified', added: 2, removed: 1 },
          { path: 'new.ts', status: 'added', added: 5, removed: 0 },
          { path: 'old.ts', status: 'deleted', added: 0, removed: 3 }
        ]
      }
    })
    const { rerender } = render(<SessionSide onHide={() => {}} session={session({ worktree: '/wt', branch: 'mindeck/x' })} onOpenNote={vi.fn()} />)
    expect(loadChanges).toHaveBeenCalledWith('s1')
    expect(loadBranch).toHaveBeenCalledWith('s1')
    expect(screen.getByText('In its own working folder')).toBeInTheDocument()
    expect(screen.getByText('/wt')).toBeInTheDocument()
    expect(screen.getByText(/not on GitHub/)).toBeInTheDocument()
    act(() => useAgents.setState({ branches: { s1: { pushed: true, merged: false, uncommitted: 0 } } }))
    expect(screen.getByText(/also on GitHub/)).toBeInTheDocument()
    act(() => useAgents.setState({ branches: { s1: { pushed: true, pr: { number: 7, url: 'https://github.com/me/web/pull/7', state: 'open' }, merged: false, uncommitted: 0 } } }))
    expect(screen.getByText('— PR #7 open.').closest('a')).toHaveAttribute('href', 'https://github.com/me/web/pull/7')
    expect(screen.getByText(/commit and push them as usual/)).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Changes 3' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByText(/^[AMD]$/).map((n) => n.textContent)).toEqual(['M', 'A', 'D'])
    fireEvent.click(screen.getByText('a.ts'))
    expect(showDiff).toHaveBeenCalledWith('a.ts')
    fireEvent.click(screen.getByLabelText('Refresh changes'))
    expect(loadChanges).toHaveBeenCalledTimes(2)

    act(() => useAgents.setState({ busy: true }))
    expect(screen.getByText('Take over').closest('button')).toBeDisabled()
    act(() => useAgents.setState({ busy: false }))
    fireEvent.click(screen.getByText('Take over'))
    expect(accept).toHaveBeenCalled()
    fireEvent.click(screen.getByLabelText('Discard changes'))
    fireEvent.click(screen.getByText('Keep'))
    expect(discard).not.toHaveBeenCalled()
    fireEvent.click(screen.getByLabelText('Discard changes'))
    fireEvent.click(screen.getByText('Discard'))
    expect(discard).toHaveBeenCalled()

    rerender(<SessionSide onHide={() => {}} session={session({ status: 'working' })} onOpenNote={vi.fn()} />)
    expect(loadChanges).toHaveBeenCalledTimes(3) // a new step finished
    expect(screen.getByText('Since the session started')).toBeInTheDocument()
    expect(screen.queryByText('Take over')).toBeNull()
  })

  it('a merged pull request: update the project and clean up (asking first when files would be lost); fresh on focus and every minute', async () => {
    const loadChanges = vi.fn(async () => {})
    const loadBranch = vi.fn(async () => {})
    const discard = vi.fn(async () => {})
    let finish: (error?: string) => void = () => {}
    const pull = vi.fn((_id: string) => new Promise<string | undefined>((r) => (finish = r)))
    useProjects.setState({ pull })
    useAgents.setState({
      loadChanges,
      loadBranch,
      discard,
      changes: { s1: [{ path: 'a.ts', status: 'modified', added: 1, removed: 0 }] },
      branches: { s1: { pushed: true, pr: { number: 1, url: 'https://github.com/me/web/pull/1', state: 'merged' }, merged: true, uncommitted: 0 } }
    })
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { rerender, unmount } = render(<SessionSide onHide={() => {}} session={session({ worktree: '/wt', branch: 'mindeck/x' })} onOpenNote={vi.fn()} />)
    expect(screen.getByText('Merged on GitHub')).toBeInTheDocument()
    expect(screen.getByText('— PR #1 merged.').closest('a')).toHaveAttribute('href', 'https://github.com/me/web/pull/1')
    expect(screen.queryByText('Take over')).toBeNull() // the work is in main already

    fireEvent.click(screen.getByText('Update project'))
    expect(pull).toHaveBeenCalledWith('p1')
    expect(screen.getByText('Update project').closest('button')).toBeDisabled()
    await act(async () => finish())
    expect(screen.getByText('The project is up to date.')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Update project'))
    await act(async () => finish('fatal: Not possible to fast-forward'))
    expect(screen.getByText('fatal: Not possible to fast-forward')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Clean up')) // nothing uncommitted: no question
    expect(discard).toHaveBeenCalledTimes(1)
    act(() => useAgents.setState({ branches: { s1: { pushed: true, merged: true, uncommitted: 2 } } }))
    expect(screen.getByText(/2 files here are not committed/)).toBeInTheDocument()
    fireEvent.click(screen.getByText('Clean up'))
    fireEvent.click(screen.getByText('Keep'))
    fireEvent.click(screen.getByText('Clean up'))
    fireEvent.click(screen.getByText('Discard'))
    expect(discard).toHaveBeenCalledTimes(2)

    // Fresh when you come back to the window, and once a minute.
    const before = loadBranch.mock.calls.length
    act(() => void window.dispatchEvent(new Event('focus')))
    act(() => void vi.advanceTimersByTime(60_000))
    expect(loadBranch.mock.calls.length).toBe(before + 2)
    rerender(<SessionSide onHide={() => {}} session={session({ id: 's2', worktree: '/wt2', branch: 'mindeck/y' })} onOpenNote={vi.fn()} />)
    expect(screen.queryByText(/Not possible to fast-forward/)).toBeNull() // that was another session's
    unmount()
    const after = loadBranch.mock.calls.length
    act(() => void vi.advanceTimersByTime(60_000))
    expect(loadBranch.mock.calls.length).toBe(after) // gone with the panel
    vi.useRealTimers()
  })

  it('plan and memory tabs; empty states', () => {
    const onOpenNote = vi.fn()
    useAgents.setState({ loadChanges: vi.fn(async () => {}) })
    const s = session({ plan: [{ id: '1', text: 'find bug', done: true }, { id: '2', text: 'add test', done: false }], notes: ['Projekte/Demo.md'], journal: 'Agents/Demo/j.md' })
    const { rerender } = render(<SessionSide onHide={() => {}} session={s} onOpenNote={onOpenNote} />)
    expect(screen.getByText('No changes yet')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Plan 1' }))
    expect(screen.getByText('find bug')).toHaveClass('line-through')
    expect(screen.getByText('add test')).not.toHaveClass('line-through')
    fireEvent.click(screen.getByRole('tab', { name: 'Memory 1' }))
    fireEvent.click(screen.getByText('Session journal'))
    fireEvent.click(screen.getByText('Projekte/Demo.md'))
    expect(onOpenNote.mock.calls).toEqual([['Agents/Demo/j.md'], ['Projekte/Demo.md']])

    rerender(<SessionSide onHide={() => {}} session={session()} onOpenNote={onOpenNote} />)
    expect(screen.getByText(/Notes the agent reads or writes show up here/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Plan' }))
    expect(screen.getByText(/No plan yet/)).toBeInTheDocument()
  })

  it('the plan says where it stands: proposed, in progress (the step in hand), paused, done', () => {
    useAgents.setState({ loadChanges: vi.fn(async () => {}) })
    const steps = (done: boolean[], active = -1) => ['Tests', 'CI', 'Docs'].map((text, i) => ({ id: `mode-${i}`, text, done: done[i], active: i === active }))
    const phase = () => within(screen.getByTestId('plan-phase'))
    const { rerender } = render(<SessionSide onHide={() => {}} session={session({ plan: steps([false, false, false], 0), planStatus: 'draft', status: 'approval' })} onOpenNote={vi.fn()} />)
    fireEvent.click(screen.getByRole('tab', { name: 'Plan 3' }))
    // proposed: no progress yet, no step in hand
    expect(phase().getByText('Proposed — not approved yet')).toBeInTheDocument()
    expect(phase().getByText('0/3')).toBeInTheDocument()
    expect(screen.getByText('Tests')).not.toHaveClass('font-medium')
    // approved and worked on: the step in hand stands out
    rerender(<SessionSide onHide={() => {}} session={session({ plan: steps([true, false, false], 1), planStatus: 'active', status: 'working' })} onOpenNote={vi.fn()} />)
    expect(phase().getByText('In progress')).toBeInTheDocument()
    expect(phase().getByText('1/3')).toBeInTheDocument()
    expect(screen.getByText('Tests')).toHaveClass('line-through')
    expect(screen.getByText('CI')).toHaveClass('font-medium')
    expect(screen.getByText('Docs')).toHaveClass('text-text-secondary')
    // the agent stopped with steps open
    rerender(<SessionSide onHide={() => {}} session={session({ plan: steps([true, true, false]), planStatus: 'active', status: 'idle' })} onOpenNote={vi.fn()} />)
    expect(phase().getByText('Paused')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Plan 1' })).toBeInTheDocument()
    // every step done
    rerender(<SessionSide onHide={() => {}} session={session({ plan: steps([true, true, true]), planStatus: 'active', status: 'idle' })} onOpenNote={vi.fn()} />)
    expect(phase().getByText('Done')).toHaveClass('text-green')
    expect(phase().getByText('3/3')).toBeInTheDocument()
  })

  it('the diff opens in Monaco\'s diff editor and closes', async () => {
    render(<DiffModal />)
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => useAgents.setState({ diff: { path: 'src/a.ts', original: 'old', modified: 'new' } }))
    expect(screen.getByRole('dialog', { name: 'Changes in src/a.ts' })).toBeInTheDocument()
    await waitFor(() => expect(x.diff.created).toBe(1))
    expect(x.diff.models.map((m) => [m.value, m.path])).toEqual([
      ['old', expect.stringMatching(/before\/src\/a\.ts$/)],
      ['new', expect.stringMatching(/after\/src\/a\.ts$/)]
    ])
    fireEvent.click(screen.getByLabelText('Close diff'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(x.diff.disposed).toBe(1)
    expect(x.diff.models.every((m) => m.disposed)).toBe(true)
    // Esc closes it too.
    act(() => useAgents.setState({ diff: { path: 'src/b.ts', original: '', modified: 'b' } }))
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Changes in src/b.ts' }), { key: 'Escape' })
    expect(useAgents.getState().diff).toBeUndefined()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('AgentsView', () => {
  const view = (props: { onOpenNote?: (p: string) => void; onOpenSettings?: () => void } = {}) =>
    render(<AgentsView onOpenNote={props.onOpenNote ?? vi.fn()} onOpenSettings={props.onOpenSettings ?? vi.fn()} />)

  it('empty: a way to start; "New chat" opens the dialog', async () => {
    installBridge({ 'agents:list': () => [], 'agents:detect': () => [claude()] })
    view()
    await act(settle)
    expect(screen.getByText('Your agents, in one place')).toBeInTheDocument()
    expect(screen.getByText('No chats yet')).toBeInTheDocument()
    expect(screen.getByText('All activity')).toBeInTheDocument()
    fireEvent.click(screen.getAllByText('New chat')[1]) // the one in the middle
    await act(settle)
    expect(screen.getByRole('dialog', { name: 'New chat' })).toBeInTheDocument()
    act(() => ag().closeDialog())
    fireEvent.click(screen.getAllByText('New chat')[0]) // and the one above the list
    expect(ag().dialog).toEqual({ prompt: undefined })
    expect(useProjects.getState().load).toHaveBeenCalled()
  })

  it('one list of sessions and assistant chats: open, delete after asking', async () => {
    installBridge({ 'agents:list': () => ag().sessions })
    const open = vi.fn(async () => {})
    const remove = vi.fn(async () => {})
    const aOpen = vi.fn(async () => {})
    const aRemove = vi.fn(async () => {})
    useAgents.setState({ open, remove, sessions: [session({ status: 'working', worktree: '/wt' }), session({ id: 's2', title: 'Old', status: 'ended', updatedAt: '2026-10-01T00:00:00.000Z' }), session({ id: 's3', kind: 'codex', title: 'Codex', status: 'ended', updatedAt: '2026-08-01T00:00:00.000Z' }), session({ id: 's4', title: 'Claude Code', projectId: '', projectName: '', status: 'ended', updatedAt: '2026-07-01T00:00:00.000Z' })] })
    useAssistant.setState({
      open: aOpen,
      remove: aRemove,
      conversations: [
        { id: 'c1', title: 'Ask', agentId: 'assistant', createdAt: '', updatedAt: '2026-10-02T00:00:00.000Z', running: true },
        { id: 'c2', title: 'Quiet', agentId: 'chat', createdAt: '', updatedAt: '2026-09-01T00:00:00.000Z', running: false }
      ],
      running: { c1: true }
    })
    view()
    await act(settle)
    expect(screen.getAllByText(/^(Fix login|Ask|Old|Quiet)$/).map((n) => n.textContent)).toEqual(['Fix login', 'Ask', 'Old', 'Quiet'])
    expect(screen.getAllByText(/Mindeck Assistant ·/)).toHaveLength(2)
    expect(screen.getAllByText(/^Claude Code · Demo ·/)).toHaveLength(2) // renamed: the agent moves to the second line
    expect(screen.getAllByText(/^Demo ·/)).toHaveLength(1) // still named after its agent
    expect(screen.getAllByText(/^No project ·/)).toHaveLength(1) // a session without one says so
    expect(screen.getByLabelText('Delete Fix login')).toHaveAttribute('title', 'Deletes its working folder too')

    fireEvent.click(screen.getByText('Fix login'))
    expect(open).toHaveBeenCalledWith('s1')
    fireEvent.click(screen.getByText('Ask'))
    expect(aOpen).toHaveBeenCalledWith('c1')
    expect(ag().view).toBe('assistant')

    fireEvent.click(screen.getByLabelText('Delete Old'))
    fireEvent.click(screen.getByText('Delete'))
    expect(remove).toHaveBeenCalledWith('s2')
    fireEvent.click(screen.getByLabelText('Delete Ask'))
    fireEvent.click(screen.getByText('Delete'))
    expect(aRemove).toHaveBeenCalledWith('c1')
  })

  it('shows the open session with its side panel; the assistant view with its activity', async () => {
    installBridge({ 'agents:list': () => ag().sessions, 'agents:changes': () => [] })
    useAgents.setState({ sessions: [session()], activeId: 's1', view: 'session', messages: { s1: [] } })
    useAssistant.setState({
      activeId: 'c1',
      activity: [
        { id: 'e1', type: 'agent.cancelled', ts: '2026-10-02T08:00:00.000Z', actor: { kind: 'agent' }, payload: {}, conversationId: 'c1' },
        { id: 'e2', type: 'app.started', ts: '2026-10-02T08:00:00.000Z', actor: { kind: 'system' }, payload: {} }
      ] as MindeckEvent[]
    })
    const { rerender } = view()
    await act(settle)
    expect(screen.getByRole('tab', { name: 'Changes' })).toBeInTheDocument()
    expect(screen.getByText(/Runs with your own Claude Code sign-in/)).toBeInTheDocument()

    act(() => useAgents.setState({ view: 'assistant' }))
    rerender(<AgentsView onOpenNote={vi.fn()} onOpenSettings={vi.fn()} />)
    expect(screen.getByText('Run activity')).toBeInTheDocument()
    expect(screen.getByText('Run cancelled')).toBeInTheDocument()
    expect(screen.queryByText('Mindeck started')).toBeNull()

    act(() => useAgents.setState({ view: 'session', activeId: 'gone' })) // a session that isn't loaded (yet)
    expect(screen.getByText('Your agents, in one place')).toBeInTheDocument()
    expect(screen.getByText('Mindeck started')).toBeInTheDocument()
  })

  it('the column beside the chat folds away — in every view — and stays so', async () => {
    installBridge({ 'agents:list': () => ag().sessions, 'agents:changes': () => [] })
    localStorage.removeItem('mindeck.agents.side')
    useAgents.setState({ sessions: [session()], activeId: 's1', view: 'session', messages: { s1: [] } })
    const { unmount } = view()
    await act(settle)
    fireEvent.click(screen.getByRole('button', { name: 'Hide side panel' }))
    expect(screen.queryByRole('tab', { name: 'Changes' })).toBeNull()
    expect(localStorage.getItem('mindeck.agents.side')).toBe('0')
    act(() => useAgents.setState({ view: 'empty' }))
    expect(screen.queryByText('All activity')).toBeNull() // folded in the overview too
    unmount()

    view() // remembered
    await act(settle)
    expect(screen.queryByText('All activity')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show side panel' }))
    expect(screen.getByText('All activity')).toBeInTheDocument()
    expect(localStorage.getItem('mindeck.agents.side')).toBe('1')
    fireEvent.click(screen.getByRole('button', { name: 'Hide side panel' }))
    expect(screen.getByRole('button', { name: 'Show side panel' })).toBeInTheDocument()
    localStorage.removeItem('mindeck.agents.side')
  })

  it('the list of chats folds away to a strip that still starts one — and stays so', async () => {
    installBridge({ 'agents:list': () => ag().sessions, 'agents:changes': () => [] })
    localStorage.removeItem('mindeck.agents.list')
    useAgents.setState({ sessions: [session()], activeId: 's1', view: 'session', messages: { s1: [] } })
    const { unmount } = view()
    await act(settle)
    expect(screen.getByLabelText('Delete Fix login')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Hide chat list' }))
    expect(screen.queryByLabelText('Delete Fix login')).toBeNull()
    expect(screen.getByRole('tab', { name: 'Changes' })).toBeInTheDocument() // the column on the right stays
    expect(localStorage.getItem('mindeck.agents.list')).toBe('0')
    fireEvent.click(screen.getByRole('button', { name: 'New chat' })) // the strip's +
    expect(ag().dialog).toEqual({ prompt: undefined })
    act(() => ag().closeDialog())
    unmount()

    view() // remembered
    await act(settle)
    expect(screen.queryByLabelText('Delete Fix login')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show chat list' }))
    expect(screen.getByLabelText('Delete Fix login')).toBeInTheDocument()
    expect(localStorage.getItem('mindeck.agents.list')).toBe('1')
    localStorage.removeItem('mindeck.agents.list')
  })

  it('without storage (private window, blocked site data) the column shows and folds all the same', async () => {
    installBridge({ 'agents:list': () => ag().sessions, 'agents:changes': () => [] })
    const blocked = () => {
      throw new DOMException('denied', 'SecurityError')
    }
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked)
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked)
    useAgents.setState({ sessions: [session()], activeId: 's1', view: 'session', messages: { s1: [] } })
    view()
    await act(settle)
    expect(screen.getByRole('tab', { name: 'Changes' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Hide side panel' }))
    expect(screen.getByRole('button', { name: 'Show side panel' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Hide chat list' }))
    expect(screen.getByRole('button', { name: 'Show chat list' })).toBeInTheDocument()
    get.mockRestore()
    set.mockRestore()
  })
})

describe('AssistantPane', () => {
  it('new chat: personas, a Settings link without a key; the open chat: messages, approvals, stop, project', async () => {
    const onOpenSettings = vi.fn()
    const a = {
      newChat: vi.fn(),
      cancel: vi.fn(async () => {}),
      respond: vi.fn(async () => {}),
      setProject: vi.fn(),
      clearError: vi.fn()
    }
    useAssistant.setState({
      ...a,
      status: { configured: false, model: 'claude-opus-5-5', cloud: null, source: null, settings: { model: 'claude-opus-5-5', effort: 'high', inline: false, inlineModel: 'claude-opus-5-5', cloudModel: 'claude-haiku-5-5' } },
      agents: [
        { id: 'assistant', name: 'Assistant', description: 'Personal', tools: [], web: false },
        { id: 'research', name: 'Research', description: 'Web', tools: [], web: true },
        { id: 'odd', name: 'Odd', description: 'Unknown icon', tools: [], web: false }
      ],
      error: 'key missing'
    })
    const { rerender } = render(<AssistantPane onOpenSettings={onOpenSettings} />)
    expect(screen.getByText('New chat · Assistant')).toBeInTheDocument()
    expect(screen.getByText('Mindeck Assistant · claude-opus-5-5 · high')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Research' }))
    expect(a.newChat).toHaveBeenCalledWith('research')
    fireEvent.click(screen.getByText(/Sign in to your Mindeck account to use the Assistant/))
    expect(onOpenSettings).toHaveBeenCalled()
    fireEvent.click(screen.getByLabelText('Dismiss'))
    expect(a.clearError).toHaveBeenCalled()
    expect(screen.getByLabelText('Message')).toBeDisabled()

    act(() =>
      useAssistant.setState({
        status: { configured: true, model: 'claude-opus-5-5', cloud: null, source: 'stored', settings: { model: 'm', effort: 'low', inline: false, inlineModel: 'claude-opus-5-5', cloudModel: 'claude-haiku-5-5' } },
        error: undefined,
        conversations: [{ id: 'c1', title: 'Chat one', agentId: 'odd', createdAt: '', updatedAt: '', running: true }],
        activeId: 'c1',
        running: { c1: true },
        messages: {
          c1: [
            msg('u', 'user', 'Question'),
            { id: 'a', role: 'assistant', createdAt: '', status: 'streaming', parts: [{ type: 'tool', id: 't', name: 'memory_create_note', title: 'Create note', risk: 'write', input: {}, status: 'awaiting-approval', requestId: 'r1' }] }
          ]
        },
        pending: [{ id: 'r1', conversationId: 'c1', toolTitle: 'Create note', risk: 'write', summary: 'Create the note', allowAlways: true } as PermissionRequest]
      })
    )
    rerender(<AssistantPane onOpenSettings={onOpenSettings} />)
    expect(screen.getByText('Chat one')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Deny'))
    expect(a.respond).toHaveBeenCalledWith('r1', 'deny')
    expect(screen.getByText('Question')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Stop'))
    expect(a.cancel).toHaveBeenCalled()
    choose('Project context', 'Demo')
    expect(a.setProject).toHaveBeenCalledWith('p1')

    act(() => useAssistant.setState({ status: undefined, agents: [], agentId: 'ghost', activeId: undefined, messages: {} }))
    expect(screen.getByText('New chat · Assistant')).toBeInTheDocument()
    expect(screen.getByLabelText('Message')).toHaveAttribute('placeholder', 'Message the assistant…')
  })
})
