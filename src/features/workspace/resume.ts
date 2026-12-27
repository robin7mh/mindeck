import { isDesktop } from '@shared/ipc/client'
import { ipc } from '@shared/ipc/client'
import type { BrowserTab } from '@shared/types/browser'
import type { ModuleId } from '@/types'
import { useBrowser } from '@/features/browser/store'
import { useEditor } from '@/features/editor/store'
import { LAYOUT_GRID, useTerminals, type TerminalLayout } from '@/features/terminal/store'
import { parseLayout, type Layout } from './layout'
import { useWorkspace } from './store'

/** A shell of a project, as it is opened again: its folder and profile. What ran in it is not started again. */
export interface SavedShell {
  cwd: string
  profileId?: string
}

/** How a project was left on this device (its files are the editor's own: `loadSession`). */
interface ProjectState {
  /** The panes it was last worked in. */
  layout?: Layout
  shells: SavedShell[]
  /** The shell last in front (its place in `shells`). */
  shell?: number
  /** How the Terminal showed them, while they had it to themselves. */
  grid?: TerminalLayout
  /** The pages open in the browser while the project was worked on. */
  pages: string[]
  /** The page last in front. */
  page?: string
}

/** What is still to be opened again. */
type Waiting = Pick<ProjectState, 'shells' | 'pages'>

const KEY = 'mindeck.projects.state'
const MAX_SHELLS = 8
const MAX_PAGES = 20

/** Modules a project is worked in. With another one in a split (Core, Settings, …) the user is just passing through. */
const WORK: ModuleId[] = ['editor', 'terminal', 'browser', 'files', 'agents', 'memory']

/** The project being worked on: the one in the editor. */
const current = () => useEditor.getState().projectId

let states: Record<string, ProjectState> = {}
/** Remembered, but not opened in this run yet: stays remembered until it is. */
let waiting = new Map<string, Waiting>()
/** Projects whose split was on screen in this run (see `recordLayout`). */
let arranged = new Set<string>()
let shellsSeen = new Set<string>()
let pagesSeen = new Set<string>()
/** The project each browser tab belongs to (tab id → project id). */
let owners = new Map<string, string>()
/** While a project comes back: the screen in between is nobody's. */
let paused = false

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const isPage = (url: unknown): url is string => typeof url === 'string' && /^(https?|file):/i.test(url)

/** What this device remembers — as far as it is valid (storage outlives versions). */
function load(): Record<string, ProjectState> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown
    return Object.fromEntries(
      Object.entries(isRecord(raw) ? raw : {}).flatMap(([id, s]): [string, ProjectState][] => {
        if (!isRecord(s)) return []
        const layout = parseLayout(s.layout)
        const shells = list(s.shells).flatMap((x): SavedShell[] =>
          isRecord(x) && typeof x.cwd === 'string' && x.cwd ? [{ cwd: x.cwd, ...(typeof x.profileId === 'string' ? { profileId: x.profileId } : {}) }] : []
        )
        return [
          [
            id,
            {
              ...(layout ? { layout } : {}),
              shells: shells.slice(0, MAX_SHELLS),
              ...(typeof s.shell === 'number' ? { shell: s.shell } : {}),
              ...(typeof s.grid === 'string' && s.grid in LAYOUT_GRID ? { grid: s.grid as TerminalLayout } : {}),
              pages: list(s.pages).filter(isPage).slice(0, MAX_PAGES),
              ...(isPage(s.page) ? { page: s.page } : {})
            }
          ]
        ]
      })
    )
  } catch {
    return {}
  }
}

function save(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(states))
  } catch {
    /* storage unavailable: remembered until reload */
  }
}

/** Notes how a project stands now; written only when that changed (the stores report a lot more). */
function update(id: string, patch: Partial<ProjectState>): void {
  const before = states[id] ?? { shells: [], pages: [] }
  const next = { ...before, ...patch }
  if (JSON.stringify(next) === JSON.stringify(before)) return
  states = { ...states, [id]: next }
  save()
}

function waitingOf(id: string): Waiting {
  let w = waiting.get(id)
  if (!w) waiting.set(id, (w = { shells: [...(states[id]?.shells ?? [])], pages: [...(states[id]?.pages ?? [])] }))
  return w
}

/** Takes the first match out of what is still to come. */
function take<T>(items: T[], match: (item: T) => boolean): void {
  const i = items.findIndex(match)
  if (i >= 0) items.splice(i, 1)
}

/** The panes the current project is worked in. */
function recordLayout(): void {
  const id = current()
  if (paused || !id) return
  const { layout } = useWorkspace.getState()
  const modules = layout.panes.map((p) => p.module)
  if (modules.length > 1) {
    if (!modules.every((m) => WORK.includes(m))) return
    arranged.add(id)
  } else {
    // On its own only what a project is worked in for sure: a look into the Browser or the Agents is not where it was left.
    if (modules[0] !== 'editor' && modules[0] !== 'terminal') return
    // Every start opens with one pane: a look into the Editor doesn't undo the split of last time — closing that split does.
    if ((states[id]?.layout?.panes.length ?? 0) > 1 && !arranged.has(id)) return
  }
  update(id, { layout: { ...layout, maximized: undefined } })
}

/** The shells of every project: opened, closed, in another folder. */
function recordShells(): void {
  const { tabs, activeId, layout } = useTerminals.getState()
  const ids = new Set(tabs.flatMap((t) => (t.projectId ? [t.projectId] : [])))
  // The last shell of a project closed: that counts, too.
  for (const [id, s] of Object.entries(states)) if (s.shells.length > waitingOf(id).shells.length) ids.add(id)
  for (const id of ids) {
    const open = tabs.filter((t) => t.projectId === id)
    const { shells } = waitingOf(id)
    for (const t of open) {
      if (shellsSeen.has(t.id)) continue
      shellsSeen.add(t.id)
      take(shells, (s) => s.cwd === t.cwd && s.profileId === t.profileId)
    }
    const front = open.findIndex((t) => t.id === activeId)
    update(id, {
      shells: [...open.map((t) => ({ cwd: t.cwd, ...(t.profileId ? { profileId: t.profileId } : {}) })), ...shells].slice(0, MAX_SHELLS),
      ...(front >= 0 ? { shell: front } : {}),
      ...(open.length && open.length === tabs.length ? { grid: layout } : {})
    })
  }
}

/** The user's own web pages: no private tab, none an agent opened. */
const own = (t: BrowserTab) => isPage(t.url) && !t.profile && !t.openedBy

/** The browser's pages: a new one belongs to the project being worked on. */
function recordPages(): void {
  const { state } = useBrowser.getState()
  if (!state.available) return
  const id = current()
  for (const t of state.tabs.filter(own)) {
    const known = pagesSeen.has(t.id)
    pagesSeen.add(t.id)
    // Open from before (a reload of the window): the project's, if it remembers the page.
    if (!id || owners.has(t.id) || (known && !waitingOf(id).pages.includes(t.url))) continue
    owners.set(t.id, id)
    take(waitingOf(id).pages, (url) => url === t.url)
  }
  for (const project of new Set(owners.values())) {
    const open = state.tabs.filter((t) => owners.get(t.id) === project && own(t))
    const front = open.find((t) => t.id === state.activeId)
    update(project, { pages: [...new Set([...open.map((t) => t.url), ...waitingOf(project).pages])].slice(0, MAX_PAGES), ...(front ? { page: front.url } : {}) })
  }
  const there = new Set(state.tabs.map((t) => t.id))
  for (const tab of owners.keys()) if (!there.has(tab)) owners.delete(tab)
}

/** From the start on: each project is remembered as it is left. */
export function followProjects(): () => void {
  states = load()
  waiting = new Map()
  arranged = new Set()
  shellsSeen = new Set()
  pagesSeen = new Set()
  owners = new Map()
  recordShells()
  recordPages()
  const offs = [
    useWorkspace.subscribe(recordLayout),
    useTerminals.subscribe(recordShells),
    useBrowser.subscribe((s, before) => {
      if (s.state !== before.state) recordPages()
    }),
    useEditor.subscribe((s, before) => {
      if (s.projectId === before.projectId) return
      recordLayout()
      recordPages()
    })
  ]
  return () => offs.forEach((off) => off())
}

/** Opens the project's shells that aren't running any more and shows the one last in front. */
async function bringShells(id: string, saved: ProjectState): Promise<void> {
  if (!saved.shells.length) return
  await useTerminals.getState().init()
  const { tabs, bring, setLayout, setActive } = useTerminals.getState()
  // Taken at once: a second click opens none twice.
  await bring(id, waitingOf(id).shells.splice(0))
  if (!tabs.length && saved.grid) setLayout(saved.grid)
  const mine = useTerminals.getState().tabs.filter((t) => t.projectId === id)
  const front = mine[saved.shell ?? 0] ?? mine[0]
  if (front) setActive(front.id)
}

/** Opens the project's pages that aren't open any more, behind the tabs there are, and shows the one last in front. */
async function bringPages(id: string, saved: ProjectState): Promise<void> {
  const { state, run } = useBrowser.getState()
  if (!isDesktop() || !state.available || !saved.pages.length) return
  const open = new Map(state.tabs.filter(own).map((t) => [t.url, t.id]))
  const { pages } = waitingOf(id)
  const missing = pages.filter((url) => !open.has(url))
  // Taken at once (see above); a page another project has open stays remembered.
  pages.splice(0, pages.length, ...pages.filter((url) => open.has(url)))
  let last: string | undefined
  for (const url of missing) {
    const tab = await run('browser:open', { url, background: true })
    if (!tab) continue
    last = tab.id
    pagesSeen.add(tab.id)
    owners.set(tab.id, id)
    open.set(url, tab.id)
  }
  const front = open.get(saved.page ?? '') ?? last
  if (front) await run('browser:activate', { id: front })
  // The empty tab every start begins with has done its duty.
  const [first] = state.tabs
  if (last && state.tabs.length === 1 && !first.url && !first.profile) await run('browser:close', { id: first.id })
}

/**
 * "Continue" on a project: the panes it was left in, its files, its shells (in
 * their folders) and its pages. Only what is missing opens; nothing on screen
 * is closed, and no command is started again.
 */
export async function resumeProject(id: string, go: (module: ModuleId) => void): Promise<void> {
  const saved = states[id] ?? { shells: [], pages: [] }
  paused = true
  const files = useEditor.getState().selectProject(id)
  // The project's soundtrack, if it has one (docs/MUSIC_PLAN.md).
  void ipc('music:startSoundtrack', { projectId: id }).catch(() => {})
  const { layout, shells } = saved
  if (layout && layout.panes.length > 1) useWorkspace.getState().restore(layout)
  else go(shells.length && layout?.panes[0].module !== 'editor' ? 'terminal' : 'editor')
  paused = false
  arranged.add(id)
  recordLayout()
  await Promise.all([files, bringShells(id, saved), bringPages(id, saved)])
}

/** The project left Mindeck: nothing of it is remembered. */
export function forgetProject(id: string): void {
  for (const [tab, project] of owners) if (project === id) owners.delete(tab)
  waiting.delete(id)
  if (!states[id]) return
  const { [id]: _gone, ...others } = states
  states = others
  save()
}
