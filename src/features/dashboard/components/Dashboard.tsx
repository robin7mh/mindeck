import { useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, BrainCircuit, Cpu, FolderGit2, GitBranch } from 'lucide-react'
import { ipc } from '@shared/ipc/client'
import type { Project } from '@shared/types/project'
import type { NoteMeta } from '@shared/types/memory'
import type { ModuleId } from '@/types'
import { Panel } from '@/components/ui/Panel'
import { StatusDot } from '@/components/ui/StatusDot'
import { useClock } from '@/hooks/useClock'
import { useProjects } from '@/features/projects/store'
import { useSystemMetrics } from '@/features/system/useSystemMetrics'
import { folderColors } from '@/features/memory/store'
import { slotColor } from '@/features/memory/components/GraphView'
import { useT } from '@/lib/i18n'
import { greeting, isoWeek, longDate } from '../i18n'
import { MusicPanel } from '@/features/music/components/MusicPanel'
import { Continue } from './Continue'
import { HudClock } from './HudClock'

/** The user's first name, once known: the greeting has it from its first frame on. */
let knownName: string | undefined

/**
 * Core: the personal HUD. Greeting, date and a calm clock, what to go on with
 * (Continue), plus three tiles with real data only — projects (live git state),
 * the memory (vault), and a one-line system verdict. Everything links into its module. It stays mounted
 * off screen (`active` false): the clock and the system stream rest, and the
 * tiles bring themselves up to date in place when it is back — nothing loads
 * or moves again.
 *
 * In a low pane (`pane-short`, `pane-flat`: two stacked, or four) it is drawn
 * compact instead of cut off: greeting and clock beside Continue, the tiles as
 * one line each.
 */
export function Dashboard({ onNavigate, active = true }: { onNavigate: (id: ModuleId) => void; active?: boolean }) {
  const t = useT()
  const now = useClock(active)
  const [firstName, setFirstName] = useState(knownName)
  const projects = useLiveProjects(active)

  useEffect(() => {
    ipc('system:user')
      .then((u) => setFirstName((knownName = u.firstName)))
      .catch(() => {})
  }, [])

  return (
    <Panel
      title={t.dashboard.panel}
      // A low pane has its own head already: the title row gives its room to the content.
      className="min-h-0 flex-1 pane-short:[&>header]:hidden pane-flat:[&>header]:hidden"
      bodyClassName="flex min-h-0 flex-col overflow-y-auto pane-short:p-0"
    >
      {/* One block in the middle of the pane, at its own size: spare room goes around Core, not between its parts.
          `shrink-0`: squeezed to the pane's height, a taller block would run out over its top, where nothing scrolls to. */}
      <div className="flex min-h-full shrink-0 flex-col items-center justify-center px-6 py-3 pane-short:px-3 pane-short:py-1.5 pane-flat:px-5">
        <div className="flex w-full max-w-5xl flex-col items-center gap-6 pane-short:grid pane-short:grid-cols-[minmax(0,1fr)_auto] pane-short:gap-x-4 pane-short:gap-y-2 pane-flat:grid pane-flat:grid-cols-[auto_minmax(0,1fr)] pane-flat:gap-x-6 pane-flat:gap-y-2.5">
          <header className="text-center pane-short:min-w-0 pane-short:text-left pane-flat:max-w-[260px] pane-flat:self-end pane-flat:text-center">
            <h1 className="font-sans text-[34px] font-semibold leading-[1.15] tracking-[-0.025em] text-text-primary pane-short:truncate pane-short:text-[17px] pane-flat:text-[22px]">
              {greeting(now, t)}
              {firstName && <span className="text-cyan">, {firstName}</span>}
            </h1>
            <p className="mt-2 font-sans text-[14px] text-text-secondary pane-short:mt-0 pane-short:truncate pane-short:text-[12px] pane-flat:mt-1 pane-flat:text-[12px]">
              {longDate(now)}
              <span className="mx-2 text-text-muted">·</span>
              <span className="text-text-muted">
                {t.dashboard.week} {isoWeek(now)}
              </span>
            </p>
          </header>

          <div className="pane-flat:col-start-1 pane-flat:row-start-2 pane-flat:self-start">
            <HudClock now={now} />
          </div>

          {/* In a wide, short pane under the clock, in one row with the tiles: it takes no height of its own. */}
          <div className="peer w-full min-w-0 empty:hidden pane-short:col-span-2 pane-flat:col-span-2 pane-flat:row-start-3 pane-strip:col-span-1 pane-strip:col-start-1 pane-strip:w-0 pane-strip:min-w-full pane-strip:self-stretch">
            <MusicPanel />
          </div>

          <div className="w-full min-w-0 pane-short:col-span-2 pane-flat:col-span-1 pane-flat:col-start-2 pane-flat:row-span-2 pane-flat:row-start-1">
            <Continue projects={projects} onNavigate={onNavigate} active={active} />
          </div>

          <div className="grid w-full grid-cols-1 gap-4 pane-md:grid-cols-3 pane-short:col-span-2 pane-short:grid-cols-3 pane-short:gap-2 pane-flat:col-span-2 pane-flat:row-start-4 pane-strip:row-start-3 pane-strip:self-stretch pane-strip:peer-not-empty:col-span-1 pane-strip:peer-not-empty:col-start-2">
            <ProjectsTile projects={projects} onNavigate={onNavigate} />
            <MemoryTile onNavigate={onNavigate} active={active} />
            <SystemTile onNavigate={onNavigate} active={active} />
          </div>
        </div>
      </div>
    </Panel>
  )
}

function Tile({
  icon: Icon,
  title,
  onOpen,
  children
}: {
  icon: typeof Cpu
  title: string
  onOpen?: () => void
  children: React.ReactNode
}) {
  const t = useT()
  return (
    // As tall as a tile with its data (three projects) while it loads: the row doesn't grow when the data comes.
    <section className="group @container flex min-h-[243px] flex-col rounded-lg border border-hud/45 bg-surface p-5 pane-short:relative pane-short:min-h-0 pane-short:min-w-0 pane-short:flex-row pane-short:items-center pane-short:gap-2 pane-short:px-2 pane-short:py-1">
      <header className="mb-4 flex items-center gap-2.5 pane-short:mb-0 pane-short:shrink-0">
        <span className="flex h-7 w-7 items-center justify-center rounded-md bg-elevated text-text-secondary">
          <Icon size={15} strokeWidth={1.75} />
        </span>
        <h2 className="font-sans text-[14px] font-semibold text-text-primary pane-short:hidden pane-short:text-[13px] pane-short:@[120px]:block">{title}</h2>
        {onOpen && (
          <button
            type="button"
            onClick={onOpen}
            aria-label={t.dashboard.open(title)}
            // One line (short): the whole tile is the button, without its arrow.
            className="ml-auto flex h-7 w-7 items-center justify-center rounded-sm text-text-muted transition-colors hover:bg-elevated hover:text-text-primary pane-short:absolute pane-short:inset-0 pane-short:h-full pane-short:w-full pane-short:rounded-lg pane-short:hover:bg-hud/20"
          >
            <ArrowUpRight size={15} strokeWidth={1.75} className="pane-short:hidden" />
          </button>
        )}
      </header>
      {children}
    </section>
  )
}

function BigNumber({ value, label }: { value: number | string; label: string }) {
  return (
    <div className="flex items-baseline gap-2 pane-short:min-w-0 pane-short:flex-1 pane-short:gap-1.5">
      <span className="font-sans text-[28px] font-semibold leading-none tracking-[-0.02em] text-text-primary tabular-nums pane-short:text-[15px]">{value}</span>
      <span className="font-sans text-[13px] text-text-secondary pane-short:hidden pane-short:truncate pane-short:text-[12px] pane-short:@[190px]:inline">{label}</span>
    </div>
  )
}

/** The projects: the cached list first, then a live git refresh (git state is never trusted from cache) — again each time Core is back. */
function useLiveProjects(active: boolean): Project[] | undefined {
  const [projects, setProjects] = useState<Project[]>()
  useEffect(() => {
    if (!active) return
    let alive = true
    ipc('projects:list')
      .then(async (list) => {
        if (!alive) return
        setProjects(list)
        const fresh = await Promise.all(list.map((p) => ipc('projects:refresh', { id: p.id }).catch(() => p)))
        if (alive) setProjects(fresh)
      })
      .catch(() => alive && setProjects([]))
    return () => {
      alive = false
    }
  }, [active])
  return projects
}

function ProjectsTile({ projects, onNavigate }: { projects?: Project[]; onNavigate: (id: ModuleId) => void }) {
  const t = useT()
  const open = (id?: string) => {
    if (id) useProjects.getState().select(id)
    onNavigate('projects')
  }

  const dirty = projects?.filter((p) => p.git?.dirty).length ?? 0

  return (
    <Tile icon={FolderGit2} title={t.dashboard.projects} onOpen={() => open()}>
      {!projects ? (
        <p className="font-sans text-[13px] text-text-muted pane-short:truncate">{t.dashboard.loading}</p>
      ) : projects.length === 0 ? (
        <button type="button" onClick={() => open()} className="text-left font-sans text-[13px] text-text-secondary hover:text-text-primary pane-short:min-w-0 pane-short:truncate">
          {t.dashboard.noProjects} — {t.dashboard.addProject} →
        </button>
      ) : (
        <>
          <BigNumber value={projects.length} label={dirty ? `${dirty} ${t.dashboard.changed}` : t.dashboard.allClean} />
          <ul className="mt-4 flex flex-col pane-short:hidden">
            {projects.slice(0, 3).map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => open(p.id)}
                  className="-mx-2 flex w-[calc(100%+16px)] items-center gap-2.5 rounded-sm border-t border-hud/35 px-2 py-2 text-left transition-colors hover:bg-elevated/60"
                >
                  <StatusDot tone={!p.git?.isRepo ? 'muted' : p.git.dirty ? 'warn' : 'ok'} pulse={false} />
                  <span className="min-w-0 flex-1 truncate font-sans text-[13.5px] font-medium text-text-primary">{p.name}</span>
                  {p.git?.branch && (
                    <span className="flex items-center gap-1 font-mono text-[11.5px] text-text-muted">
                      <GitBranch size={12} strokeWidth={1.75} />
                      {p.git.branch}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </Tile>
  )
}

function MemoryTile({ onNavigate, active }: { onNavigate: (id: ModuleId) => void; active: boolean }) {
  const t = useT()
  const [state, setState] = useState<{ exists: boolean; notes: NoteMeta[]; links: number }>()

  // Again each time Core is back (notes written meanwhile).
  useEffect(() => {
    if (!active) return
    let alive = true
    Promise.all([ipc('memory:status'), ipc('memory:list'), ipc('memory:graph')])
      .then(([status, notes, graph]) => {
        if (alive) setState({ exists: status.exists, notes, links: graph.edges.length })
      })
      .catch(() => alive && setState({ exists: false, notes: [], links: 0 }))
    return () => {
      alive = false
    }
  }, [active])

  const slots = useMemo(() => folderColors(state?.notes ?? []), [state])
  const folders = useMemo(() => {
    const counts = new Map<string, number>()
    for (const n of state?.notes ?? []) if (n.folder) counts.set(n.folder, (counts.get(n.folder) ?? 0) + 1)
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4)
  }, [state])

  return (
    <Tile icon={BrainCircuit} title={t.dashboard.memory} onOpen={() => onNavigate('memory')}>
      {!state ? (
        <p className="font-sans text-[13px] text-text-muted pane-short:truncate">{t.dashboard.loading}</p>
      ) : !state.exists ? (
        <button type="button" onClick={() => onNavigate('memory')} className="text-left font-sans text-[13px] text-text-secondary hover:text-text-primary pane-short:min-w-0 pane-short:truncate">
          {t.dashboard.noVault} — {t.dashboard.setUp} →
        </button>
      ) : (
        <>
          <BigNumber value={state.notes.length} label={`${t.dashboard.notes} · ${state.links} ${t.dashboard.links}`} />
          {/* The biggest folders as equal tiles: a strip in the folder's color, its name and count. */}
          <div className="mt-auto grid grid-cols-2 gap-2 pt-4 pane-short:hidden">
            {folders.map(([folder, count]) => (
              <button
                key={folder}
                type="button"
                title={folder}
                onClick={() => onNavigate('memory')}
                className="group/folder relative flex min-w-0 items-center justify-between gap-2 overflow-hidden rounded-md border border-hud/35 bg-elevated/25 py-[11px] pl-3.5 pr-3 text-left transition-colors hover:border-hud/70 hover:bg-elevated/60"
              >
                <span className="absolute inset-y-2.5 left-0 w-[3px] rounded-r-full" style={{ background: slotColor(slots.get(folder)!) }} />
                <span className="truncate font-sans text-[12.5px] leading-5 text-text-secondary transition-colors group-hover/folder:text-text-primary">
                  {folder}
                </span>
                <span className="font-sans text-[15px] font-semibold leading-5 tracking-[-0.01em] text-text-primary tabular-nums">{count}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </Tile>
  )
}

function SystemTile({ onNavigate, active }: { onNavigate: (id: ModuleId) => void; active: boolean }) {
  const t = useT()
  const { metrics: m, battery, live } = useSystemMetrics(active)

  const warnings = [
    m.cpu.value > 85 && t.dashboard.cpuHigh,
    m.ram.value > 90 && t.dashboard.ramHigh,
    m.disk.value > 90 && t.dashboard.diskHigh,
    battery.hasBattery && !battery.charging && m.battery.value < 20 && t.dashboard.batteryLow
  ].filter(Boolean) as string[]

  const stats: [string, number][] = [
    ['CPU', m.cpu.value],
    ['RAM', m.ram.value],
    [t.dashboard.disk, m.disk.value],
    ...(battery.hasBattery ? [[t.dashboard.battery, m.battery.value] as [string, number]] : [])
  ]

  return (
    <Tile icon={Cpu} title={t.dashboard.system} onOpen={() => onNavigate('system')}>
      {!live ? (
        <p className="font-sans text-[13px] text-text-muted pane-short:truncate">{t.dashboard.loading}</p>
      ) : (
        <>
          <div className="flex items-center gap-2 pane-short:min-w-0">
            <StatusDot tone="cyan" pulse={warnings.length > 0} />
            <span className="font-sans text-[14px] font-medium text-text-primary pane-short:truncate pane-short:text-[12px]">{warnings[0] ?? t.dashboard.allGood}</span>
          </div>
          {warnings.length > 1 && (
            <p className="mt-1 font-sans text-[12px] text-cyan pane-short:hidden">{warnings.slice(1).join(' · ')}</p>
          )}
          <div className="mt-auto grid grid-cols-2 gap-x-6 gap-y-4 pt-5 pane-short:hidden">
            {stats.map(([label, value]) => {
              const isBattery = label === t.dashboard.battery
              return (
                <div key={label} className="min-w-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-sans text-[12.5px] text-text-secondary">
                      {label}
                      {isBattery && battery.charging ? ' ⚡' : ''}
                    </span>
                    <span className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-text-primary tabular-nums">
                      {Math.round(value)}
                      <span className="ml-0.5 text-[11.5px] font-normal text-text-muted">%</span>
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-elevated">
                    <div
                      className="h-full rounded-full bg-cyan transition-[width] duration-500"
                      style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        </>
      )}
    </Tile>
  )
}
