// "Continue" on Core, the same list on the desktop and the phone: what waits for the user, what is
// running, and the projects last worked on. Built from what every client already has.
// Pure module (no DOM/Node/Electron) so it compiles under every tsconfig.

import type { AgentSession } from './agents'
import type { PermissionRequest } from './ai'
import type { MailProjectItem } from './mail'
import type { Project } from './project'
import type { TerminalInfo } from './terminal'

/** approval, waiting, error: the user's turn · working: under way · done: the agent waits for the next message. */
export type ResumeState = 'approval' | 'waiting' | 'error' | 'working' | 'done'

export type ResumeItem =
  | { type: 'session'; key: string; state: ResumeState; at: string; session: AgentSession }
  /** An assistant chat that waits for an approval. */
  | { type: 'chat'; key: string; state: 'approval'; at: string; approval: PermissionRequest }
  /** A shell with a program in the foreground. */
  | { type: 'terminal'; key: string; state: 'working'; at: string; terminal: TerminalInfo; program: string }
  /** A mail of a project's people nobody answered yet. */
  | { type: 'mail'; key: string; state: 'waiting'; at: string; item: MailProjectItem }
  /** `at`: its last commit or agent message, whichever is newer. */
  | { type: 'project'; key: string; at?: string; project: Project }

export interface ResumeSources {
  sessions: AgentSession[]
  approvals: PermissionRequest[]
  terminals: TerminalInfo[]
  projects: Project[]
  /** The projects' mail (`mail:projects`), where there is any. */
  mail?: MailProjectItem[]
}

/** How many rows Core shows. */
export const RESUME_ROWS = 3
/** An agent that failed is the user's turn this long; later it is history. */
const ERROR_MS = 24 * 60 * 60 * 1000
/** A mail waits for an answer this long; later nobody expects one. */
const MAIL_MS = 14 * 24 * 60 * 60 * 1000

const time = (iso?: string) => (iso && Date.parse(iso)) || 0
const newest = (a: { at?: string }, b: { at?: string }) => time(b.at) - time(a.at)

function stateOf(s: AgentSession, asked: Set<string>, now: number): ResumeState | undefined {
  if (asked.has(s.id) || s.status === 'approval') return 'approval'
  if (s.status === 'error') return now - time(s.updatedAt) < ERROR_MS ? 'error' : undefined
  if (!s.live) return undefined
  if (s.status === 'waiting') return 'waiting'
  return s.status === 'idle' ? 'done' : 'working'
}

/** Claude Code names its process after its version ("2.1.50"). */
const programName = (running: string) => (/^\d+\.\d+\.\d+/.test(running) ? 'claude' : running)

/**
 * The rows, most urgent first: the user's turn, then what is under way, then finished agents and
 * projects by when they were last worked on. The last row goes to a project while the user's turn
 * leaves room for it — there is always a way back into the work itself. A project whose agent or
 * shell is listed has no row of its own. `more`: agents and shells that found no room.
 */
export function resumeList({ sessions, approvals, terminals, projects, mail = [] }: ResumeSources, limit = RESUME_ROWS, now = Date.now()): { items: ResumeItem[]; more: number } {
  const asked = new Set(approvals.map((a) => a.conversationId))
  const agents = sessions.flatMap((session): ResumeItem[] => {
    const state = stateOf(session, asked, now)
    return state ? [{ type: 'session', key: `session:${session.id}`, state, at: session.updatedAt, session }] : []
  })
  const chats = [...asked]
    .filter((id) => !sessions.some((s) => s.id === id))
    .map((id): ResumeItem => {
      const approval = approvals.find((a) => a.conversationId === id)!
      return { type: 'chat', key: `chat:${id}`, state: 'approval', at: approval.createdAt, approval }
    })
  const shells = terminals.flatMap((terminal): ResumeItem[] =>
    terminal.running && terminal.kind !== 'agent'
      ? [{ type: 'terminal', key: `terminal:${terminal.id}`, state: 'working', at: terminal.createdAt, terminal, program: programName(terminal.running) }]
      : []
  )

  const all = [...agents, ...chats, ...shells]
  // Beside the work itself: the newest one, so mail never fills the list.
  const letters = mail
    .filter((m) => m.open && now - m.mail.date < MAIL_MS && projects.some((p) => p.id === m.projectId))
    .sort((a, b) => b.mail.date - a.mail.date)
    .slice(0, 1)
    .map((item): ResumeItem => ({ type: 'mail', key: `mail:${item.mail.id}`, state: 'waiting', at: new Date(item.mail.date).toISOString(), item }))
  const inState = (...states: ResumeState[]) => all.filter((x) => x.type !== 'project' && states.includes(x.state)).sort(newest)
  const turn = [...inState('approval'), ...inState('waiting', 'error')]
  const running = inState('working')
  const done = inState('done')

  const worked = projects
    .map((project): ResumeItem => {
      const dates = [project.git?.lastCommit?.date, ...sessions.filter((s) => s.projectId === project.id).map((s) => s.updatedAt)]
      return { type: 'project', key: `project:${project.id}`, at: dates.sort((a, b) => time(b) - time(a))[0], project }
    })
    .sort(newest)

  const projectOf = (x: ResumeItem) => (x.type === 'session' ? x.session.projectId : x.type === 'terminal' ? x.terminal.projectId : undefined)
  const free = (rows: ResumeItem[]) => worked.filter((w) => w.type === 'project' && !rows.some((r) => projectOf(r) === w.project.id))

  let items = [...turn, ...running].slice(0, limit)
  items = [...items, ...letters, ...[...done, ...free([...items, ...done])].sort(newest)].slice(0, limit)
  const spare = free(items)[0]
  if (spare && turn.length < limit && items.length === limit && !items.some((x) => x.type === 'project')) items = [...items.slice(0, -1), spare]
  return { items, more: all.length - items.filter((x) => x.type !== 'project' && x.type !== 'mail').length }
}
