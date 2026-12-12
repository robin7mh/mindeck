import { useEffect, useState, type ReactNode } from 'react'
import { AlertTriangle, FolderGit2, FolderPlus, Plus, Search, X } from 'lucide-react'
import { Panel } from '@/components/ui/Panel'
import { useProjects, useSelectedProject } from '../store'
import { ProjectListItem } from './ProjectList'
import { ProjectDetailPanel } from './ProjectDetailPanel'
import { FolderPicker } from '@/components/ui/FolderPicker'
import { isDesktop } from '@shared/ipc/client'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'
import type { ModuleId } from '@/types'
import { RemoteMenu } from '@/features/remote/components/RemoteMenu'

/** From this many projects on, the list gets a filter field. */
const FILTER_FROM = 6

/** The middle of an empty area: an icon, what is (not) here and what to do. */
function Empty({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-6 py-10 text-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-elevated text-text-muted">
        <FolderGit2 size={22} strokeWidth={1.7} />
      </span>
      <div>
        <p className="font-sans text-[15px] font-semibold text-text-primary">{title}</p>
        {hint && <p className="mt-1 max-w-xs font-sans text-[13px] leading-relaxed text-text-secondary">{hint}</p>}
      </div>
      {children}
    </div>
  )
}

/**
 * Projects: the list on the left, the chosen project beside it. In a narrow
 * pane (next to another module) only one of them shows — choosing a project
 * opens it, "All projects" goes back to the list.
 */
export function ProjectsView({ onNavigate }: { onNavigate: (module: ModuleId) => void }) {
  const t = useT()
  const { projects, selectedId, loading, error, load, addViaPicker, addPath, select } = useProjects()
  const selected = useSelectedProject()
  const [browsing, setBrowsing] = useState(false)
  const [query, setQuery] = useState('')
  const [opened, setOpened] = useState(false)

  // A project just added opens (in a narrow pane too); a cancelled pick or a failed add leaves the list as it was.
  const opening = async (adding: () => Promise<void>) => {
    const before = useProjects.getState().selectedId
    await adding()
    if (useProjects.getState().selectedId !== before) setOpened(true)
  }
  // Desktop: native dialog. Browser: browse folders on the core's machine.
  const add = () => (isDesktop() ? void opening(addViaPicker) : setBrowsing(true))

  useEffect(() => {
    void load()
  }, [load])

  const q = query.trim().toLowerCase()
  const shown = q ? projects.filter((p) => [p.name, p.path, p.git?.branch ?? ''].some((s) => s.toLowerCase().includes(q))) : projects
  const detailOpen = opened && !!selected

  return (
    <Panel
      title={t.projects.title}
      flush
      className="min-h-0 flex-1"
      headerRight={
        <>
          {projects.length > 0 && (
            <span className="hidden whitespace-nowrap font-sans text-[12px] text-text-muted pane-md:inline">{t.projects.registered(projects.length)}</span>
          )}
          {isDesktop() && <RemoteMenu project={selected} />}
          {/* Without projects the empty page has the big button. */}
          {(loading || projects.length > 0) && (
            <button
              type="button"
              onClick={add}
              aria-label={t.projects.add}
              className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md bg-cyan px-2 font-sans text-[12.5px] font-semibold text-void transition-[filter] hover:brightness-110 pane-sm:px-2.5"
            >
              <Plus size={14} strokeWidth={2.2} />
              <span className="hidden pane-sm:inline">{t.projects.add}</span>
            </button>
          )}
        </>
      }
      bodyClassName="flex min-h-0 flex-col"
    >
      {error && (
        <div role="alert" className="flex shrink-0 items-start gap-2 border-b border-danger/30 bg-danger/6 px-4 py-2">
          <AlertTriangle size={14} className="mt-0.5 shrink-0 text-danger" />
          <span className="min-w-0 flex-1 font-mono text-[11.5px] text-text-secondary">{error}</span>
        </div>
      )}

      {projects.length === 0 ? (
        loading ? (
          <p className="px-4 py-6 font-sans text-[13px] text-text-muted">{t.common.loading}</p>
        ) : (
          <Empty title={t.projects.none} hint={t.projects.addFolder}>
            <button
              type="button"
              onClick={add}
              className="inline-flex h-9 items-center gap-2 rounded-md bg-cyan px-3.5 font-sans text-[13px] font-semibold text-void transition-[filter] hover:brightness-110"
            >
              <FolderPlus size={15} strokeWidth={2} />
              {t.projects.add}
            </button>
          </Empty>
        )
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* left: list */}
          <div
            className={cn(
              'min-h-0 flex-col bg-panel pane-md:flex pane-md:w-60 pane-md:shrink-0 pane-md:border-r pane-md:border-hud/45 pane-lg:w-72',
              detailOpen ? 'hidden' : 'flex w-full'
            )}
          >
            {projects.length >= FILTER_FROM && (
              <div className="shrink-0 px-2.5 pt-2.5">
                <label className="flex h-8 items-center gap-2 rounded-md border border-hud/55 bg-surface px-2.5 transition-colors focus-within:border-cyan/60">
                  <Search size={13} className="shrink-0 text-text-muted" />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
                    placeholder={t.projects.filter}
                    aria-label={t.projects.filter}
                    spellCheck={false}
                    className="min-w-0 flex-1 bg-transparent font-sans text-[12.5px] text-text-primary outline-hidden placeholder:text-text-muted"
                  />
                  {query && (
                    <button type="button" aria-label={t.common.close} onClick={() => setQuery('')} className="text-text-muted hover:text-text-primary">
                      <X size={13} />
                    </button>
                  )}
                </label>
              </div>
            )}
            <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overflow-x-hidden p-2.5">
              {shown.map((p) => (
                <ProjectListItem
                  key={p.id}
                  project={p}
                  active={p.id === selectedId}
                  onSelect={() => {
                    select(p.id)
                    setOpened(true)
                  }}
                />
              ))}
              {shown.length === 0 && <p className="px-2 py-6 text-center font-sans text-[12.5px] text-text-muted">{t.projects.noMatch}</p>}
            </div>
          </div>

          {/* right: detail */}
          <div className={cn('min-w-0 flex-1 bg-surface pane-md:block', detailOpen ? 'block' : 'hidden')}>
            {selected ? (
              <ProjectDetailPanel project={selected} onNavigate={onNavigate} onBack={() => setOpened(false)} />
            ) : (
              <Empty title={t.projects.select} />
            )}
          </div>
        </div>
      )}

      {browsing && (
        <FolderPicker
          title={t.projects.addFolderTitle}
          confirmLabel={t.projects.add}
          onClose={() => setBrowsing(false)}
          onPick={(path) => {
            setBrowsing(false)
            void opening(() => addPath(path))
          }}
        />
      )}
    </Panel>
  )
}
