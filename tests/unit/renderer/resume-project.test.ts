import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fail, installBridge, installRemote, settle } from './bridge'
import { state, tab } from './browserFixtures'
import type { TerminalInfo } from '@shared/types/terminal'
import type { ModuleId } from '@/types'
import { useBrowser } from '@/features/browser/store'
import { useEditor } from '@/features/editor/store'
import { useTerminals } from '@/features/terminal/store'
import { makeLayout, singleLayout, type Layout } from '@/features/workspace/layout'
import { followProjects, forgetProject, resumeProject } from '@/features/workspace/resume'
import { useWorkspace } from '@/features/workspace/store'

const KEY = 'mindeck.projects.state'
const initial = { browser: useBrowser.getState(), editor: useEditor.getState(), terminals: useTerminals.getState() }
const A = 'https://a.dev/'
const B = 'https://b.dev/'
const split = makeLayout('columns', ['editor', 'terminal'])

type Kept = { layout?: Layout; shells: { cwd: string; profileId?: string }[]; shell?: number; grid?: string; pages: string[]; page?: string }
const kept = (id = 'p') => (JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Kept>)[id]
const modules = () => useWorkspace.getState().layout.panes.map((p) => p.module)
const screen = (layout: Layout) => useWorkspace.setState({ layout })
const project = (projectId?: string) => useEditor.setState({ projectId })
const shell = (id: string, over: Partial<TerminalInfo> = {}): TerminalInfo => ({ id, title: 'P', cwd: '/p', cwdLabel: '/p', shell: 'zsh', projectId: 'p', createdAt: '2026-12-21T10:00:00Z', ...over })
const go = vi.fn((module: ModuleId) => useWorkspace.getState().show(module))

let off = () => {}
/** A start of Mindeck: nothing open, only what this device remembers. */
function start(stored?: Record<string, unknown> | string) {
  off()
  if (stored !== undefined) localStorage.setItem(KEY, typeof stored === 'string' ? stored : JSON.stringify(stored))
  useBrowser.setState(initial.browser, true)
  useEditor.setState(initial.editor, true)
  useTerminals.setState({ ...initial.terminals, init: vi.fn(async () => {}) }, true)
  screen(singleLayout('core'))
  off = followProjects()
}

/** The desktop's shells and browser: what is opened, activated, closed. */
function core(tabs = [tab('blank', '')]) {
  let n = 0
  let now = state(tabs)
  const push = (next: typeof now) => useBrowser.setState({ state: (now = next) })
  const bridge = installBridge({
    'files:list': () => [],
    'terminal:create': ({ projectId, cwd, profileId }: { projectId: string; cwd: string; profileId?: string }) => {
      if (cwd === '/gone') fail('no such folder')
      return shell(`new${++n}`, { projectId, cwd, ...(profileId ? { profileId } : {}) })
    },
    'browser:open': ({ url }: { url: string }) => {
      if (url.includes('fails')) fail('no')
      const t = tab(`tab${++n}`, url)
      push({ ...now, tabs: [...now.tabs, t] })
      return t
    },
    'browser:activate': ({ id }: { id: string }) => push({ ...now, activeId: id }),
    'browser:close': ({ id }: { id: string }) => push({ ...now, tabs: now.tabs.filter((t) => t.id !== id) })
  })
  push(now)
  return { push, calls: (channel: string) => bridge.invoke.mock.calls.filter(([c]) => c === channel).map(([, payload]) => payload) }
}

beforeEach(() => {
  go.mockClear()
  start({})
})
afterEach(() => {
  off()
  off = () => {}
})

describe('what is remembered of a project', () => {
  it('the panes it is worked in — not a look into Settings or Core, nor a single module beside the point', () => {
    screen(split)
    expect(kept()).toBeUndefined() // no project yet
    project('p') // picked in the editor: this is its screen
    expect(kept().layout?.panes.map((x) => x.module)).toEqual(['editor', 'terminal'])
    for (const other of [makeLayout('columns', ['core', 'terminal']), makeLayout('columns', ['editor', 'settings']), singleLayout('browser'), singleLayout('core')]) screen(other)
    expect(kept().layout?.preset).toBe('columns')
    screen({ ...makeLayout('columns', ['agents', 'browser']), maximized: 'p1' })
    expect(kept().layout).toMatchObject({ panes: [{ module: 'agents' }, { module: 'browser' }] })
    expect(kept().layout?.maximized).toBeUndefined()
    screen(singleLayout('terminal')) // the split was closed
    expect(kept().layout?.preset).toBe('single')
  })

  it("after a start, a look into the Editor doesn't undo last time's split", () => {
    start({ p: { layout: split, shells: [], pages: [] } })
    screen(singleLayout('editor'))
    project('p')
    expect(kept().layout?.preset).toBe('columns')
  })

  it('its shells: opened, in another folder, closed; which was in front and how they were arranged', () => {
    useTerminals.setState({ tabs: [shell('1'), shell('2', { cwd: '/p/api', profileId: 'fish' })], activeId: '2', layout: 'cols' })
    expect(kept()).toEqual({ shells: [{ cwd: '/p' }, { cwd: '/p/api', profileId: 'fish' }], shell: 1, grid: 'cols', pages: [] })
    // One of no project among them: the arrangement is no longer the project's own.
    useTerminals.setState({ tabs: [shell('1', { cwd: '/p/web' }), shell('home', { projectId: undefined })], activeId: 'home', layout: 'grid' })
    expect(kept()).toMatchObject({ shells: [{ cwd: '/p/web' }], shell: 1, grid: 'cols' })
    useTerminals.setState({ tabs: [], activeId: undefined })
    expect(kept().shells).toEqual([])
  })

  it('the pages opened while it is worked on: followed as they load others, gone when closed; nothing private, nothing of an agent', () => {
    const { push } = core([tab('early', B)])
    project('p')
    push(state([tab('early', B), tab('1', A), tab('x', 'https://x.dev/', { profile: 'private' }), tab('y', 'https://y.dev/', { openedBy: 'Codex' }), tab('z', '')], { activeId: '1' }))
    expect(kept()).toMatchObject({ pages: [A], page: A }) // `early` was there before
    push(state([tab('early', B), tab('1', `${A}docs`)], { activeId: 'early' }))
    expect(kept()).toMatchObject({ pages: [`${A}docs`], page: A })
    push(state([tab('early', B)], { available: false })) // the window closes: not the user closing tabs
    expect(kept().pages).toEqual([`${A}docs`])
    push(state([tab('early', B)]))
    expect(kept().pages).toEqual([])
  })

  it('what has not been opened again yet stays remembered; what has is not counted twice', () => {
    start({ p: { shells: [{ cwd: '/p' }, { cwd: '/p/api' }], pages: [A, B] } })
    const { push } = core()
    push(state([tab('1', B)])) // open from before (a reload of the window), its project not chosen yet
    useTerminals.setState({ tabs: [shell('1', { cwd: '/p/api' })] })
    expect(kept().shells).toEqual([{ cwd: '/p/api' }, { cwd: '/p' }])
    project('p')
    expect(kept().pages).toEqual([B, A])
    push(state([tab('2', 'https://c.dev/')]))
    expect(kept().pages).toEqual(['https://c.dev/', A])
  })

  it('unreadable or edited storage: what is valid of it', async () => {
    for (const broken of ['{', '[]', 'null']) {
      start(broken)
      core()
      await resumeProject('p', go)
      expect(go).toHaveBeenLastCalledWith('editor')
    }
    start({ q: 1, r: { shells: 'x', pages: 3 }, p: { layout: { preset: 'x' }, shells: [{ cwd: '' }, 3, { cwd: '/p', profileId: 7 }], shell: 'x', grid: 'x', pages: ['javascript:1', A, 4], page: 'about:x' } })
    const c = core()
    await resumeProject('p', go)
    expect(c.calls('terminal:create')).toEqual([{ projectId: 'p', cwd: '/p', profileId: undefined }])
    expect(c.calls('browser:open')).toEqual([{ url: A, background: true }])
  })

  it('without storage it lasts for the run', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full')
    })
    screen(split)
    expect(() => project('p')).not.toThrow()
    set.mockRestore()
  })
})

describe('resumeProject', () => {
  const left = { layout: split, shells: [{ cwd: '/p' }, { cwd: '/gone' }, { cwd: '/p/api', profileId: 'fish' }], shell: 1, grid: 'cols', pages: [A, 'https://fails.dev/', B], page: A }

  it('after a restart: the panes, the shells in their folders, the pages — once, however often it is clicked', async () => {
    start({ p: left })
    const c = core()
    await Promise.all([resumeProject('p', go), resumeProject('p', go)])
    expect(modules()).toEqual(['editor', 'terminal'])
    expect(go).not.toHaveBeenCalled()
    expect(useEditor.getState().projectId).toBe('p')
    const terminals = useTerminals.getState()
    expect(terminals.tabs.map((t) => t.cwd)).toEqual(['/p', '/p/api'])
    expect(terminals).toMatchObject({ layout: 'cols', activeId: terminals.tabs[1].id })
    const { tabs, activeId } = useBrowser.getState().state
    expect(tabs.map((t) => t.url)).toEqual([A, B]) // the empty tab of the start is gone
    expect(tabs.find((t) => t.id === activeId)?.url).toBe(A)
    expect(kept()).toMatchObject({ shells: [{ cwd: '/p' }, { cwd: '/p/api', profileId: 'fish' }], pages: [A, B], page: A })

    // Again, all of it running: only shown.
    screen(singleLayout('core'))
    useTerminals.setState({ activeId: terminals.tabs[0].id })
    await resumeProject('p', go)
    expect(modules()).toEqual(['editor', 'terminal'])
    expect(c.calls('terminal:create')).toHaveLength(3)
    expect(c.calls('browser:open')).toHaveLength(3)
  })

  it('beside another project: its shells and pages stay as they are, a page both had is opened once', async () => {
    start({ p: { ...left, shells: [{ cwd: '/p' }], shell: undefined, page: undefined } })
    const c = core([tab('1', '')])
    project('q')
    useTerminals.setState({ tabs: [shell('q1', { projectId: 'q', cwd: '/q' })], activeId: 'q1', layout: 'single' })
    c.push(state([tab('1', A), tab('2', 'https://q.dev/')]))
    await resumeProject('p', go)
    const { tabs, layout, activeId } = useTerminals.getState()
    expect(tabs.map((t) => t.cwd)).toEqual(['/q', '/p'])
    expect(layout).toBe('single')
    expect(activeId).toBe(tabs[1].id)
    const browser = useBrowser.getState().state
    expect(browser.tabs.map((t) => t.url)).toEqual([A, 'https://q.dev/', B])
    expect(browser.tabs.find((t) => t.id === browser.activeId)?.url).toBe(B)
    expect(kept('q')).toMatchObject({ shells: [{ cwd: '/q' }], pages: [A, 'https://q.dev/'] })
    expect(kept().pages).toEqual([B, A]) // still remembered
  })

  it('left in one pane: that module, in the focused pane; the Terminal only with shells to show', async () => {
    const land = async (stored: Record<string, unknown>) => {
      start({ p: { shells: [], pages: [], ...stored } })
      core()
      await resumeProject('p', go)
      return go.mock.lastCall![0]
    }
    expect(await land({})).toBe('editor')
    expect(await land({ layout: singleLayout('terminal') })).toBe('editor')
    expect(await land({ layout: singleLayout('terminal'), shells: [{ cwd: '/p' }] })).toBe('terminal')
    expect(await land({ shells: [{ cwd: '/p' }] })).toBe('terminal') // never opened in the editor
    expect(await land({ layout: singleLayout('editor'), shells: [{ cwd: '/p' }] })).toBe('editor')
  })

  it('nothing could be opened again: the folder is gone, the browser refuses; a private tab stays', async () => {
    start({ p: { shells: [{ cwd: '/gone' }], pages: ['https://fails.dev/'] } })
    const c = core()
    await resumeProject('p', go)
    expect(useTerminals.getState().tabs).toEqual([])
    expect([c.calls('browser:activate'), c.calls('browser:close')]).toEqual([[], []])

    start({ p: { shells: [], pages: [A] } })
    const other = core([tab('private', '', { profile: 'private' })])
    await resumeProject('p', go)
    expect(other.calls('browser:close')).toEqual([])
  })

  it('in a browser there are no pages to open; a shell its own event announced first is not listed twice', async () => {
    start({ p: { shells: [{ cwd: '/p' }], pages: [A] } })
    const web = installRemote({
      'files:list': () => [],
      'terminal:create': () => {
        const info = shell('1')
        useTerminals.setState({ tabs: [info] })
        return info
      }
    })
    useBrowser.setState({ state: state([]) })
    await resumeProject('p', go)
    expect(useTerminals.getState().tabs).toHaveLength(1)
    expect(web.invoke.mock.calls.some(([c]) => c === 'browser:open')).toBe(false)
  })

  it('a project removed from Mindeck is forgotten', async () => {
    const { push } = core()
    project('q')
    push(state([tab('q', B)]))
    project('p')
    push(state([tab('q', B), tab('1', A)]))
    project(undefined)
    forgetProject('p')
    forgetProject('p')
    push(state([tab('q', B), tab('1', `${A}docs`)]))
    await settle()
    expect(kept()).toBeUndefined()
    expect(kept('q').pages).toEqual([B])
  })
})
