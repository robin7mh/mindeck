import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { ArrowRight, Bot, FolderPlus, GitBranch, History, NotebookPen, SquareTerminal, type LucideIcon } from 'lucide-react'
import { ipc, isDesktop, onEvent } from '@shared/ipc/client'
import type { MailProjectItem } from '@shared/types/mail'
import type { Project } from '@shared/types/project'
import type { TerminalInfo } from '@shared/types/terminal'
import { RESUME_ROWS, resumeList, type ResumeItem } from '@shared/types/resume'
import type { ModuleId } from '@/types'
import { StatusDot } from '@/components/ui/StatusDot'
import { AGENT_NAMES, relativeTime } from '@/features/agents/format'
import { useAgents } from '@/features/agents/sessions'
import { useAssistant } from '@/features/agents/store'
import { useMail } from '@/features/mail/store'
import { useMemory } from '@/features/memory/store'
import { useProjects } from '@/features/projects/store'
import { useTerminals } from '@/features/terminal/store'
import { resumeProject } from '@/features/workspace/resume'
import { useT, type Dict } from '@/lib/i18n'
import { cn } from '@/lib/cn'

/** The shells are asked again this often while Core is on screen: a program that ends or starts in one is no event. */
const SHELLS_MS = 10_000

type Tone = Parameters<typeof StatusDot>[0]['tone']
type Go = (id: ModuleId) => void

/** The core's shells and what runs in them; none where it keeps them to itself (a browser without remote shells). */
function useShells(active: boolean): TerminalInfo[] {
  const [shells, setShells] = useState<TerminalInfo[]>([])
  useEffect(() => {
    if (!active) return
    let alive = true
    const load = () =>
      ipc('terminal:list').then(
        (list) => alive && setShells(list ?? []),
        () => alive && setShells([])
      )
    void load()
    const timer = setInterval(() => void load(), SHELLS_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [active])
  return shells
}

/** The projects' latest conversations by mail (none where this device gets no mail). */
function useProjectMail(active: boolean): MailProjectItem[] {
  const [mail, setMail] = useState<MailProjectItem[]>([])
  useEffect(() => {
    if (!active) return
    let alive = true
    let timer: number | undefined
    const load = () =>
      void ipc('mail:projects', {}).then(
        (list) => alive && setMail(list ?? []),
        () => alive && setMail([])
      )
    load()
    const off = onEvent('mail:changed', () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(load, 500)
    })
    return () => {
      alive = false
      window.clearTimeout(timer)
      off()
    }
  }, [active])
  return mail
}

const TONES: Record<Exclude<ResumeItem, { type: 'project' }>['state'], Tone> = { approval: 'warn', waiting: 'warn', error: 'error', working: 'cyan', done: 'ok' }
const TEXT: Partial<Record<NonNullable<Tone>, string>> = { warn: 'text-amber', error: 'text-danger' }

interface Row {
  title: string
  detail: string
  branch?: string
  state: string
  tone: Tone
  /** The user's turn: the row says "View", the others "Continue". */
  turn?: boolean
}

/** Not loaded yet. */
const NO_PROJECTS: Project[] = []

/** What a row says. */
function describe(item: ResumeItem, t: Dict, projects: Project[]): Row {
  const r = t.dashboard.resume
  if (item.type === 'project') {
    const { name, git } = item.project
    const state = !git?.isRepo ? '' : git.dirty ? (git.changes ? r.changes(git.changes) : r.changed) : git.ahead ? r.ahead(git.ahead) : r.clean
    return { title: name, detail: '', branch: git?.branch, state, tone: !git?.isRepo ? 'muted' : git.dirty ? 'warn' : 'ok' }
  }
  const tone = TONES[item.state]
  if (item.type === 'terminal') return { title: item.program, detail: `${r.terminal} · ${item.terminal.title}`, state: r.running, tone }
  if (item.type === 'mail') {
    const { mail, projectId } = item.item
    const project = projects.find((p) => p.id === projectId)!.name
    return { title: mail.subject || t.mail.noSubject, detail: `${mail.from!.name || mail.from!.address} · ${project}`, state: r.unanswered, tone, turn: true }
  }
  const turn = item.state === 'approval' || item.state === 'waiting' || item.state === 'error'
  if (item.type === 'chat') return { title: item.approval.summary, detail: item.approval.agentName, state: r.approval, tone, turn }
  const { title, kind, projectName } = item.session
  return { title, detail: [AGENT_NAMES[kind], projectName].filter(Boolean).join(' · '), state: r[item.state], tone, turn }
}

/** Takes the user back: the agent's chat, the shell, or the project as it was left (panes, files, shells, pages). */
async function openItem(item: ResumeItem, go: Go): Promise<void> {
  if (item.type === 'project') {
    useProjects.getState().select(item.project.id)
    return resumeProject(item.project.id, go)
  }
  if (item.type === 'terminal') {
    go('terminal')
    await useTerminals.getState().init()
    return useTerminals.getState().setActive(item.terminal.id)
  }
  if (item.type === 'mail') {
    useMail.getState().select(item.item.mail.id)
    return go('mail')
  }
  go('agents')
  if (item.type === 'session') return useAgents.getState().open(item.session.id)
  useAgents.getState().showAssistant()
  return useAssistant.getState().open(item.approval.conversationId)
}

/** Something new, one click away. */
const QUICK: { id: 'terminal' | 'agent' | 'note' | 'project'; icon: LucideIcon; run: (go: Go) => unknown }[] = [
  {
    id: 'terminal',
    icon: SquareTerminal,
    run: async (go) => {
      go('terminal')
      await useTerminals.getState().init()
      await useTerminals.getState().open()
    }
  },
  {
    id: 'agent',
    icon: Bot,
    run: (go) => {
      go('agents')
      useAgents.getState().openDialog()
    }
  },
  {
    id: 'note',
    icon: NotebookPen,
    run: (go) => {
      go('memory')
      useMemory.getState().startCreate('note')
    }
  },
  {
    id: 'project',
    icon: FolderPlus,
    run: (go) => {
      go('projects')
      // A browser has no folder dialog of its own: there the Projects module asks for the folder.
      if (isDesktop()) return useProjects.getState().addViaPicker()
    }
  }
]

/**
 * "Continue": what waits for the user, what is running and the projects last worked on
 * (`resumeList`, the phone shows the same), each a click away — and beside its title, something new.
 */
export function Continue({ projects, onNavigate, active }: { projects?: Project[]; onNavigate: Go; active: boolean }) {
  const t = useT()
  const r = t.dashboard.resume
  const sessions = useAgents((s) => s.sessions)
  const approvals = useAssistant((s) => s.pending)
  const terminals = useShells(active)
  const mail = useProjectMail(active)
  const known = projects ?? NO_PROJECTS
  const { items, more } = useMemo(() => resumeList({ sessions, approvals, terminals, projects: known, mail }), [sessions, approvals, terminals, known, mail])

  return (
    <section aria-label={r.title} className="@container rounded-lg border border-hud/45 bg-surface px-5 pb-2.5 pt-4 pane-short:px-3.5 pane-short:pb-1 pane-short:pt-1.5">
      <header className="mb-2.5 flex flex-wrap items-center gap-2 @[330px]:gap-2.5 pane-short:mb-1">
        <span className="hidden h-7 w-7 items-center justify-center rounded-md bg-elevated text-text-secondary @[330px]:flex">
          <History size={15} strokeWidth={1.75} />
        </span>
        <h2 className="font-sans text-[14px] font-semibold text-text-primary">{r.title}</h2>
        {more > 0 && (
          <button type="button" onClick={() => onNavigate('agents')} className="font-sans text-[12.5px] text-text-muted transition-colors hover:text-text-primary">
            {r.more(more)}
          </button>
        )}
        <div role="group" aria-label={r.quick.title} className="ml-auto flex flex-wrap gap-1 @[330px]:gap-1.5">
          {QUICK.map(({ id, icon: Icon, run }) => (
            <button
              key={id}
              type="button"
              aria-label={r.quick[id]}
              title={`${r.quick.title}: ${r.quick[id]}`}
              onClick={() => void run(onNavigate)}
              className="flex h-[30px] items-center gap-1.5 rounded-md border border-hud/45 px-1 @[330px]:px-1.5 @[500px]:px-2.5 font-sans text-[12.5px] text-text-secondary transition-colors hover:border-hud-strong/70 hover:bg-elevated/60 hover:text-text-primary"
            >
              <Icon size={14} strokeWidth={1.75} className="text-cyan" />
              {/* No room beside the title: the icons alone. */}
              <span className="hidden @[500px]:inline">{r.quick[id]}</span>
            </button>
          ))}
        </div>
      </header>
      {/* As tall as its rows from the start: the clock above doesn't move when they come. */}
      <ul style={{ '--rows': RESUME_ROWS } as CSSProperties} className="min-h-[calc(var(--rows)*39px)] pane-short:min-h-[calc(var(--rows)*33px)]">
        {items.map((item) => (
          <li key={item.key} className="border-t border-hud/35">
            <ResumeRow row={describe(item, t, known)} at={item.type === 'terminal' ? undefined : item.at} action={(turn) => (turn ? r.look : r.go)} onOpen={() => void openItem(item, onNavigate)} />
          </li>
        ))}
        {projects && !items.length && <li className="border-t border-hud/35 py-3 font-sans text-[13px] text-text-secondary">{r.empty}</li>}
      </ul>
    </section>
  )
}

function ResumeRow({ row, at, action, onOpen }: { row: Row; at?: string; action: (turn?: boolean) => string; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="group/row -mx-2 flex h-[38px] pane-short:h-8 w-[calc(100%+16px)] items-center gap-3 rounded-sm px-2 text-left font-sans transition-colors hover:bg-elevated/60">
      <StatusDot tone={row.tone} pulse={row.tone === 'cyan'} className="shrink-0" />
      {/* the title keeps its full width, what stands beside it gives way */}
      <span className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden">
        <span className="max-w-full shrink-0 truncate text-[13.5px] font-medium text-text-primary">{row.title}</span>
        {row.detail && <span className="hidden min-w-0 truncate text-[12.5px] text-text-muted pane-sm:block">{row.detail}</span>}
        {row.branch && (
          <span className="hidden min-w-0 items-center gap-1 font-mono text-[11.5px] text-text-muted pane-sm:flex">
            <GitBranch size={12} strokeWidth={1.75} className="shrink-0" />
            <span className="truncate">{row.branch}</span>
          </span>
        )}
      </span>
      <span className={cn('shrink-0 text-[12.5px]', (row.turn && TEXT[row.tone!]) || 'text-text-secondary')}>{row.state}</span>
      {at && <span className="hidden w-[86px] shrink-0 text-right text-[12px] text-text-muted tabular-nums @[600px]:block">{relativeTime(at)}</span>}
      <span className={cn('flex w-[74px] shrink-0 items-center pane-max-sm:w-auto justify-end gap-1 text-[12.5px] font-medium', row.turn ? 'text-amber' : 'text-text-muted group-hover/row:text-cyan')}>
        <span className="pane-max-sm:sr-only">{action(row.turn)}</span>
        <ArrowRight size={13} strokeWidth={2} />
      </span>
    </button>
  )
}
