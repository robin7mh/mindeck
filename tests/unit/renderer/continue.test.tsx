import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fail, installBridge, installRemote, settle } from './bridge'
import type { AgentSession } from '@shared/types/agents'
import type { PermissionRequest } from '@shared/types/ai'
import type { Project } from '@shared/types/project'
import type { TerminalInfo } from '@shared/types/terminal'
import { resumeList, type ResumeSources } from '@shared/types/resume'
import { Continue } from '@/features/dashboard/components/Continue'
import { useAgents } from '@/features/agents/sessions'
import { useAssistant } from '@/features/agents/store'
import { useEditor } from '@/features/editor/store'
import { useMemory } from '@/features/memory/store'
import { useProjects } from '@/features/projects/store'
import { useTerminals } from '@/features/terminal/store'
import { useMail } from '@/features/mail/store'
import { en } from '@/lib/i18n/en'
import type { MailProjectItem } from '@shared/types/mail'
import { env } from './mailFixtures'

const r = en.dashboard.resume
const NOW = Date.parse('2026-12-21T12:00:00Z')
const ago = (min: number, from = NOW) => new Date(from - min * 60_000).toISOString()

const session = (id: string, over: Partial<AgentSession> = {}): AgentSession => ({
  id, kind: 'claude-code', projectId: '', projectName: '', title: `Session ${id}`, cwd: '/x', isolated: false, status: 'idle', live: true, plan: [], notes: [], createdAt: ago(500), updatedAt: ago(10), ...over
})
const approval = (id: string, conversationId: string, over: Partial<PermissionRequest> = {}) =>
  ({ id, conversationId, agentName: 'Mindeck Assistant', summary: `Save ${id}`, createdAt: ago(1), ...over }) as PermissionRequest
const shell = (id: string, over: Partial<TerminalInfo> = {}): TerminalInfo => ({ id, title: `dir-${id}`, cwd: '/x', cwdLabel: '~/x', shell: 'zsh', createdAt: ago(60), ...over })
const project = (id: string, min?: number, git: Project['git'] = { isRepo: true, branch: 'main', dirty: false }): Project => ({
  id, name: `Project ${id}`, path: `/p/${id}`, addedAt: '', lastSeenAt: '', git: min === undefined ? git : { ...git!, lastCommit: { hash: 'h', subject: 's', author: 'a', date: ago(min) } }
})
const list = (s: Partial<ResumeSources>, limit = 3) => {
  const { items, more } = resumeList({ sessions: [], approvals: [], terminals: [], projects: [], ...s }, limit, NOW)
  return { rows: items.map((x) => (x.type === 'project' ? x.key : `${x.key} ${x.state}`)), more, items }
}

describe('resumeList', () => {
  it("the user's turn first, then what runs, then finished agents and projects by when they were last worked on", () => {
    const s = {
      sessions: [
        session('done', { updatedAt: ago(30) }),
        session('work', { status: 'working', updatedAt: ago(1) }),
        session('ask', { status: 'waiting', updatedAt: ago(5) }),
        session('new', { status: 'starting', updatedAt: ago(2) }),
        session('allow', { status: 'approval', updatedAt: ago(40) }),
        session('broken', { status: 'error', live: false, updatedAt: ago(3) }),
        session('old', { status: 'error', live: false, updatedAt: ago(60 * 25) }),
        session('over', { status: 'ended', live: false })
      ],
      terminals: [shell('t', { running: 'node' }), shell('free'), shell('agent', { running: 'claude', kind: 'agent' })],
      projects: [project('late', 90), project('soon', 20), project('never')]
    }
    expect(list(s, 20)).toMatchObject({
      rows: ['session:allow approval', 'session:broken error', 'session:ask waiting', 'session:work working', 'session:new working', 'terminal:t working', 'project:soon', 'session:done done', 'project:late', 'project:never'],
      more: 0
    })
  })

  it('an approval makes a session the user’s turn whatever its status says; an assistant chat gets a row of its own, once', () => {
    const l = list({ sessions: [session('s', { status: 'working' })], approvals: [approval('1', 's'), approval('2', 'chat'), approval('3', 'chat')] })
    expect(l.rows).toEqual(['chat:chat approval', 'session:s approval'])
    expect(l.items[0]).toMatchObject({ approval: { id: '2' } })
  })

  it('keeps the last row for a project — unless the user’s turn needs them all — and counts what found no room', () => {
    const running = ['a', 'b', 'c', 'd'].map((id, i) => session(id, { status: 'working', updatedAt: ago(i) }))
    expect(list({ sessions: running, projects: [project('p', 5)] })).toMatchObject({ rows: ['session:a working', 'session:b working', 'project:p'], more: 2 })
    expect(list({ sessions: running })).toMatchObject({ rows: ['session:a working', 'session:b working', 'session:c working'], more: 1 })
    const waiting = running.map((s) => ({ ...s, status: 'waiting' as const }))
    expect(list({ sessions: waiting, projects: [project('p', 5)] })).toMatchObject({ rows: ['session:a waiting', 'session:b waiting', 'session:c waiting'], more: 1 })
  })

  it('a project with an agent or a shell listed has no second row; its own date is the newest of commit and agent', () => {
    const s = {
      sessions: [session('w', { status: 'working', projectId: 'a' }), session('gone', { status: 'ended', live: false, projectId: 'c', updatedAt: ago(4) })],
      terminals: [shell('t', { running: '2.1.50', projectId: 'b' })],
      projects: [project('a', 1), project('b', 2), project('c', 900), project('d', 3)]
    }
    const l = list(s, 5)
    expect(l.rows).toEqual(['session:w working', 'terminal:t working', 'project:d', 'project:c'])
    expect(l.items[1]).toMatchObject({ program: 'claude' }) // Claude Code's process is named after its version
    expect(l.items[3]).toMatchObject({ at: ago(4) })
  })
})

const letter = (id: string, min: number, over: Partial<MailProjectItem> = {}): MailProjectItem => ({ projectId: 'p', open: true, mail: env({ id, date: NOW - min * 60_000, from: { name: 'Lena', address: 'lena@kunde.example' }, subject: `Mail ${id}` }), ...over })
describe('resumeList with mail', () => {
  it('names the newest unanswered mail of a project’s people — one, after what waits and runs, and not for ever', () => {
    const projects = [project('p', 5), project('q', 9)]
    const mail = [letter('old', 60 * 24 * 15), letter('b', 50), letter('a', 20), letter('answered', 1, { open: false }), letter('gone', 1, { projectId: 'x' })]
    expect(list({ projects, mail })).toMatchObject({ rows: ['mail:a waiting', 'project:p', 'project:q'], more: 0 })
    expect(list({ projects, mail, sessions: [session('w', { status: 'working' })] }).rows).toEqual(['session:w working', 'mail:a waiting', 'project:p'])
    expect(list({ projects, mail: [letter('old', 60 * 24 * 15)] }).rows).toEqual(['project:p', 'project:q'])
  })
})

const initial = { agents: useAgents.getState(), assistant: useAssistant.getState(), editor: useEditor.getState(), projects: useProjects.getState(), terminals: useTerminals.getState(), memory: useMemory.getState() }
beforeEach(() => {
  useAgents.setState(initial.agents, true)
  useAssistant.setState(initial.assistant, true)
  useEditor.setState(initial.editor, true)
  useProjects.setState(initial.projects, true)
  useTerminals.setState(initial.terminals, true)
  useMemory.setState(initial.memory, true)
})

const card = () => within(screen.getByRole('region', { name: r.title }))
const rows = () => card().queryAllByRole('listitem').map((li) => li.textContent)
const show = async (projects: Project[] | undefined, onNavigate = vi.fn(), active = true) => {
  const view = render(<Continue projects={projects} onNavigate={onNavigate} active={active} />)
  await act(settle)
  return { ...view, onNavigate }
}

describe('Continue', () => {
  it('says how each project stands and opens it in the editor', async () => {
    installBridge()
    const selectProject = vi.fn(async () => {})
    useEditor.setState({ selectProject })
    const git = (over: Partial<NonNullable<Project['git']>>) => ({ isRepo: true, branch: 'main', ...over })
    const view = await show([project('a', undefined, git({ dirty: true, changes: 5 })), project('b', undefined, git({ dirty: true, changes: 1 })), project('c', undefined, git({ dirty: true }))])
    expect(rows()).toEqual([`Project amain${r.changes(5)}${r.go}`, `Project bmain1 change${r.go}`, `Project cmain${r.changed}${r.go}`])
    view.rerender(<Continue projects={[project('d', undefined, git({ ahead: 1 })), project('e', undefined, git({ ahead: 2 })), project('f', undefined, git({}))]} onNavigate={view.onNavigate} active />)
    expect(rows()).toEqual([`Project dmain1 commit not pushed${r.go}`, `Project emain${r.ahead(2)}${r.go}`, `Project fmain${r.clean}${r.go}`])
    view.rerender(<Continue projects={[project('g', undefined, { isRepo: false })]} onNavigate={view.onNavigate} active />)
    expect(rows()).toEqual([`Project g${r.go}`])

    fireEvent.click(card().getByText('Project g'))
    expect(view.onNavigate).toHaveBeenCalledWith('editor')
    expect(selectProject).toHaveBeenCalledWith('g')
    expect(useProjects.getState().selectedId).toBe('g')
  })

  it('agents: what each is doing, a click opens its chat; those without room are counted', async () => {
    installBridge()
    const now = Date.now()
    const open = vi.fn(async () => {})
    useAgents.setState({
      open,
      sessions: [
        session('1', { title: 'Fix login', status: 'approval', projectName: 'web', updatedAt: ago(5, now) }),
        session('2', { title: 'Crashed', kind: 'codex', status: 'error', live: false, updatedAt: ago(6, now) }),
        session('3', { title: 'Tests', status: 'working', updatedAt: ago(0, now) }),
        session('4', { title: 'Docs', updatedAt: ago(0, now) })
      ]
    })
    const { onNavigate } = await show([])
    expect(rows()).toEqual([`Fix loginClaude Code · web${r.approval}5 min ago${r.look}`, `CrashedCodex${r.error}6 min ago${r.look}`, `TestsClaude Code${r.working}just now${r.go}`])
    fireEvent.click(card().getByText('Fix login'))
    expect(onNavigate).toHaveBeenLastCalledWith('agents')
    expect(open).toHaveBeenCalledWith('1')
    onNavigate.mockClear()
    fireEvent.click(card().getByText(r.more(1)))
    expect(onNavigate).toHaveBeenCalledWith('agents')
  })

  it('an assistant chat that waits for an approval opens in the assistant', async () => {
    installBridge()
    const open = vi.fn(async () => {})
    useAssistant.setState({ open, pending: [approval('note', 'chat-1')] })
    const { onNavigate } = await show([])
    fireEvent.click(card().getByText('Save note'))
    expect(onNavigate).toHaveBeenCalledWith('agents')
    expect(useAgents.getState().view).toBe('assistant')
    expect(open).toHaveBeenCalledWith('chat-1')
  })

  it('shells with a program running: asked again while on screen, a click shows that shell', async () => {
    vi.useFakeTimers()
    try {
      let shells: TerminalInfo[] = [shell('a', { running: 'node' })]
      const bridge = installBridge({ 'terminal:list': () => shells })
      const asked = () => bridge.invoke.mock.calls.filter(([c]) => c === 'terminal:list').length
      const init = vi.fn(async () => {})
      const setActive = vi.fn()
      useTerminals.setState({ init, setActive })
      const onNavigate = vi.fn()
      const view = render(<Continue projects={[]} onNavigate={onNavigate} active />)
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(rows()).toEqual([`node${r.terminal} · dir-a${r.running}${r.go}`])
      fireEvent.click(card().getByText('node'))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(onNavigate).toHaveBeenCalledWith('terminal')
      expect(init).toHaveBeenCalled()
      expect(setActive).toHaveBeenCalledWith('a')

      shells = [shell('a')] // it ended
      await act(() => vi.advanceTimersByTimeAsync(10_000))
      expect(rows()).toEqual([r.empty])
      const before = asked()
      view.rerender(<Continue projects={[]} onNavigate={onNavigate} active={false} />)
      await act(() => vi.advanceTimersByTimeAsync(30_000))
      expect(asked()).toBe(before) // off screen: at rest
    } finally {
      vi.useRealTimers()
    }
  })

  it('a core that keeps its shells to itself: none listed; answers after it is gone change nothing', async () => {
    installBridge({ 'terminal:list': () => fail('remote-terminal-disabled') })
    const { unmount } = await show([])
    expect(rows()).toEqual([r.empty])
    unmount()
    const late: (() => void)[] = []
    for (const answer of [() => [shell('x', { running: 'node' })], () => fail('x')]) {
      installBridge({ 'terminal:list': () => new Promise<void>((go) => late.push(go)).then(answer) })
      render(<Continue projects={[]} onNavigate={vi.fn()} active />).unmount()
    }
    await settle()
    late.forEach((go) => go())
    await settle()
  })

  it('projects still loading: neither rows nor "nothing open"', async () => {
    installBridge()
    await show(undefined)
    expect(rows()).toEqual([])
  })

  it('something new: a terminal, an agent, a note, a project', async () => {
    installBridge()
    const openDialog = vi.fn()
    const init = vi.fn(async () => {})
    const open = vi.fn(async () => {})
    const startCreate = vi.fn()
    const addViaPicker = vi.fn(async () => {})
    useAgents.setState({ openDialog })
    useTerminals.setState({ init, open })
    useMemory.setState({ startCreate })
    useProjects.setState({ addViaPicker })
    const { onNavigate } = await show([])
    const quick = (name: string) => within(card().getByRole('group', { name: r.quick.title })).getByRole('button', { name })
    fireEvent.click(quick(r.quick.terminal))
    await act(settle)
    expect(onNavigate).toHaveBeenLastCalledWith('terminal')
    expect(init).toHaveBeenCalled()
    expect(open).toHaveBeenCalledWith()
    fireEvent.click(quick(r.quick.agent))
    expect(onNavigate).toHaveBeenLastCalledWith('agents')
    expect(openDialog).toHaveBeenCalledWith()
    fireEvent.click(quick(r.quick.note))
    expect(onNavigate).toHaveBeenLastCalledWith('memory')
    expect(startCreate).toHaveBeenCalledWith('note')
    fireEvent.click(quick(r.quick.project))
    expect(onNavigate).toHaveBeenLastCalledWith('projects')
    expect(addViaPicker).toHaveBeenCalledTimes(1)
  })

  it('in a browser, a new project: the Projects module asks for the folder', async () => {
    installRemote()
    const addViaPicker = vi.fn(async () => {})
    useProjects.setState({ addViaPicker })
    const { onNavigate } = await show([])
    fireEvent.click(card().getByRole('button', { name: r.quick.project }))
    expect(onNavigate).toHaveBeenCalledWith('projects')
    expect(addViaPicker).not.toHaveBeenCalled()
  })
})

describe('Continue with mail', () => {
  it('shows a customer’s unanswered mail and opens it; follows new mail', async () => {
    const now = Date.now()
    const fresh = (over: Partial<MailProjectItem['mail']>): MailProjectItem => ({ projectId: 'p', open: true, mail: env({ id: 'm', date: now - 1000, from: { name: 'Lena', address: 'lena@kunde.example' }, subject: 'Frage', ...over }) })
    let mail: unknown = [fresh({})]
    const route = vi.fn(() => mail)
    const bridge = installBridge({ 'terminal:list': () => [], 'mail:projects': route })
    const projects = [project('p', 5)]
    useProjects.setState({ projects })
    const go = vi.fn()
    const view = render(<Continue projects={projects} onNavigate={go} active />)
    await settle()
    expect(card().getByText('Lena · Project p')).toBeInTheDocument()
    expect(card().getByText('waits for an answer')).toBeInTheDocument()
    fireEvent.click(card().getByText('Frage'))
    await settle()
    expect(useMail.getState().selected).toBe('m')
    expect(go).toHaveBeenCalledWith('mail')
    mail = [fresh({ subject: '', from: { address: 'chef@kunde.example' } })]
    act(() => bridge.emit('mail:changed', { accountId: 'a' }))
    await vi.waitFor(() => expect(card().getByText('(no subject)')).toBeInTheDocument(), 2000)
    expect(card().getByText('chef@kunde.example · Project p')).toBeInTheDocument()
    mail = undefined
    act(() => bridge.emit('mail:changed', { accountId: 'a' }))
    await vi.waitFor(() => expect(card().queryByText('(no subject)')).toBeNull(), 2000)
    view.unmount()
    // Gone before the answer: nothing changes.
    render(<Continue projects={projects} onNavigate={go} active />).unmount()
    route.mockImplementation(() => fail('forbidden'))
    render(<Continue projects={projects} onNavigate={go} active />).unmount()
    // A device without mail: the rest of the list as ever.
    render(<Continue projects={projects} onNavigate={go} active />)
    await settle()
    expect(card().getByText('Project p')).toBeInTheDocument()
  })
})

