import { useEffect, useState } from 'react'
import {
  AppWindow,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  Copy,
  FileText,
  Folder,
  FolderGit2,
  FolderSearch,
  GitBranch,
  Layers,
  Package,
  RefreshCw,
  SquareTerminal,
  Trash2,
  X
} from 'lucide-react'
import type { Project } from '@shared/types/project'
import type { ModuleId } from '@/types'
import { StatusDot } from '@/components/ui/StatusDot'
import { relativeTime } from '@/features/agents/format'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'
import { isMac } from '@/lib/platform'
import { repoLink } from '@/lib/repo'
import { useSession } from '@/features/session/store'
import { useEditor } from '@/features/editor/store'
import { useProjects } from '../store'
import { ipc, isDesktop } from '@shared/ipc/client'
import { ActionButton } from './ActionButton'
import { ContextSection } from './ContextSection'
import { ProjectMail } from './ProjectMail'
import { ProjectTerminalMenu } from './ProjectTerminalMenu'
import { Field, Section, chip } from './parts'

/** How many scripts show before "+n". */
const SCRIPTS = 8

const pill = 'inline-flex h-6 max-w-full items-center gap-1.5 rounded-full border px-2.5 font-sans text-[12px]'
const pathButton = 'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-elevated hover:text-text-primary'

/**
 * One project: its name, path and state with the actions beside them, then
 * cards for git, the stack, the package scripts and the scanned context.
 * `onBack` returns to the list where the pane is too narrow for both.
 */
export function ProjectDetailPanel({
  project,
  onNavigate,
  onBack
}: {
  project: Project
  onNavigate: (module: ModuleId) => void
  onBack?: () => void
}) {
  const t = useT()
  const { refresh, remove, openInGitHubDesktop, githubDesktop, busyId } = useProjects()
  const busy = busyId === project.id
  const g = project.git
  const s = project.stack
  const desktop = isDesktop()
  // A paired browser gets shells only when the core allows remote shells.
  const shells = useSession((st) => desktop || st.info?.remoteTerminal === true)
  const repo = g?.webUrl ? repoLink(g.webUrl) : undefined
  // Removing a project closes its files: unsaved edits are lost, so it asks first.
  const unsaved = useEditor((st) => st.tabs.filter((x) => x.projectId === project.id && x.dirty).length)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [copied, setCopied] = useState(false)

  // Git changes outside Mindeck (commits, pushes, a new remote): re-detect whenever a project is shown.
  useEffect(() => {
    void useProjects.getState().refresh(project.id)
    setConfirmRemove(false)
    setCopied(false)
  }, [project.id])

  useEffect(() => {
    if (!copied) return
    const id = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(id)
  }, [copied])

  const copyPath = () => void navigator.clipboard?.writeText(project.path).then(() => setCopied(true), () => {})

  const tone = g?.isRepo ? (g.dirty ? 'warn' : 'ok') : 'muted'
  const status = g?.isRepo ? (g.dirty ? t.projects.dirty : t.projects.clean) : t.projects.noRepo
  const upstream = g?.isRepo && (g.ahead != null || g.behind != null)
  const commit = g?.isRepo ? g.lastCommit : undefined
  const committed = commit?.date && !Number.isNaN(Date.parse(commit.date)) ? relativeTime(commit.date) : undefined
  const gitCard = !!commit || upstream
  const scripts = s?.packageJson?.scripts ?? []

  return (
    // In a low pane the header scrolls along: it would take all the room.
    <div className="flex h-full min-h-0 flex-col pane-short:block pane-short:overflow-y-auto">
      {/* header */}
      <header className="shrink-0 border-b border-hud/45 bg-panel px-5 py-4 pane-lg:px-6 pane-short:py-3">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="-ml-1.5 mb-3 inline-flex h-7 items-center gap-1 rounded-md pl-1 pr-2 font-sans text-[12.5px] font-medium text-text-secondary transition-colors hover:bg-elevated hover:text-text-primary pane-md:hidden"
          >
            <ChevronLeft size={15} />
            {t.projects.back}
          </button>
        )}
        <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-cyan/25 bg-cyan/10 text-cyan">
            {g?.isRepo ? <FolderGit2 size={20} strokeWidth={1.8} /> : <Folder size={20} strokeWidth={1.8} />}
          </span>
          <div className="min-w-[16rem] flex-1">
            <h2 className="truncate font-sans text-[19px] font-semibold leading-tight tracking-[-0.015em] text-text-primary">{project.name}</h2>
            <div className="mt-0.5 flex min-w-0 items-center gap-0.5">
              <p className="mr-1 min-w-0 truncate font-mono text-[12px] text-text-muted" title={project.path}>
                {project.path}
              </p>
              <button type="button" aria-label={copied ? t.files.copied : t.files.copyPath} title={copied ? t.files.copied : t.files.copyPath} onClick={copyPath} className={pathButton}>
                {copied ? <Check size={13} className="text-green" /> : <Copy size={13} />}
              </button>
              {desktop && (
                <button
                  type="button"
                  aria-label={t.files.reveal(isMac)}
                  title={t.files.reveal(isMac)}
                  onClick={() => void ipc('finder:reveal', { path: project.path }).catch(() => {})}
                  className={pathButton}
                >
                  <FolderSearch size={13} />
                </button>
              )}
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <span
                className={cn(
                  pill,
                  tone === 'ok' && 'border-green/25 bg-green/8 text-green',
                  tone === 'warn' && 'border-amber/30 bg-amber/8 text-amber',
                  tone === 'muted' && 'border-hud/50 text-text-secondary'
                )}
              >
                <StatusDot tone={tone} pulse={false} />
                {status}
              </span>
              {g?.isRepo && (
                <span className={cn(pill, 'border-hud/50 font-mono text-[11.5px] text-text-primary')} title={t.projects.branch}>
                  <GitBranch size={12} className="shrink-0 text-cyan" />
                  <span className="truncate">{g.branch ?? t.projects.detached}</span>
                </span>
              )}
            </div>
          </div>

          {/* actions — the terminal last, so its menu opens under it within the pane */}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <ActionButton icon={RefreshCw} label={busy ? t.projects.refreshing : t.projects.refresh} onClick={() => refresh(project.id)} disabled={busy} spin={busy} iconOnly />
            <ActionButton icon={Trash2} label={t.projects.remove} onClick={() => (unsaved ? setConfirmRemove(true) : remove(project.id))} disabled={busy} danger iconOnly />
            {desktop && githubDesktop && g?.isRepo && (
              <ActionButton icon={AppWindow} label={githubDesktop} title={t.projects.openIn(githubDesktop)} onClick={() => openInGitHubDesktop(project.id)} />
            )}
            {repo && <ActionButton icon={repo.Icon} label={repo.label} title={t.projects.openRepo(g!.webUrl!)} href={g!.webUrl} />}
            {shells && <ProjectTerminalMenu projectId={project.id} onShow={() => onNavigate('terminal')} />}
          </div>
        </div>
      </header>

      {confirmRemove && (
        <div role="alertdialog" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-danger/30 bg-danger/6 px-5 py-2.5 pane-lg:px-6">
          <p className="mr-auto font-sans text-[12.5px] text-text-primary">{t.projects.removeUnsaved(unsaved)}</p>
          <ActionButton icon={Trash2} label={t.projects.removeAnyway} onClick={() => remove(project.id)} disabled={busy} danger />
          <ActionButton icon={X} label={t.common.cancel} onClick={() => setConfirmRemove(false)} />
        </div>
      )}

      {/* body */}
      <div className="@container min-h-0 flex-1 overflow-y-auto pane-short:overflow-visible">
        <div className="grid max-w-[1120px] gap-4 px-5 py-5 pane-lg:px-6 @3xl:grid-cols-2">
          {gitCard && (
            <Section icon={GitBranch} title={t.projects.git}>
              <dl>
                {commit && (
                  <Field label={t.projects.lastCommit}>
                    <span className="line-clamp-2 break-words text-text-primary">{commit.subject}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-1.5 font-mono text-[11.5px] text-text-muted">
                      <span>
                        {commit.hash.slice(0, 7)} · {commit.author}
                      </span>
                      {committed && <span>· {committed}</span>}
                    </span>
                  </Field>
                )}
                {upstream && (
                  <Field label={t.projects.upstream}>
                    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[12.5px]">
                      <span className="inline-flex items-center gap-1" title={t.projects.toPush(g.ahead ?? 0)}>
                        <ArrowUp size={12} className="text-text-muted" />
                        <span>{g.ahead ?? 0}</span>
                      </span>
                      <span className="inline-flex items-center gap-1" title={t.projects.toPull(g.behind ?? 0)}>
                        <ArrowDown size={12} className="text-text-muted" />
                        <span>{g.behind ?? 0}</span>
                      </span>
                      {!g.ahead && !g.behind && <span className="font-sans text-[12.5px] text-green">{t.projects.inSync}</span>}
                    </span>
                  </Field>
                )}
              </dl>
            </Section>
          )}

          <Section icon={Layers} title={t.projects.stack} className={cn(!gitCard && '@3xl:col-span-2')}>
            <dl>
              <Field label={t.projects.languages}>{s?.languages.length ? s.languages.join(', ') : <span className="text-text-muted">—</span>}</Field>
              {s?.frameworks.length ? (
                <Field label={t.projects.frameworks}>
                  <span className="flex flex-wrap gap-1.5">
                    {s.frameworks.map((f) => (
                      <span key={f} className={chip}>
                        {f}
                      </span>
                    ))}
                  </span>
                </Field>
              ) : null}
              {s?.packageManager && (
                <Field label={t.projects.pkgManager}>
                  <span className="font-mono text-[12.5px]">{s.packageManager}</span>
                </Field>
              )}
              <Field label={t.projects.readme}>
                <span className={cn('inline-flex items-center gap-1.5', !s?.hasReadme && 'text-text-muted')}>
                  <FileText size={13} className="text-text-muted" />
                  {s?.hasReadme ? t.projects.present : t.projects.none_}
                </span>
              </Field>
            </dl>
          </Section>

          {scripts.length > 0 && (
            <Section icon={SquareTerminal} title={t.projects.scripts} className="@3xl:col-span-2">
              <div className="flex flex-wrap gap-1.5">
                {scripts.slice(0, SCRIPTS).map((sc) => (
                  <span key={sc} className={chip}>
                    <Package size={11} className="text-text-muted" />
                    {sc}
                  </span>
                ))}
                {scripts.length > SCRIPTS && (
                  <span className={cn(chip, 'text-text-muted')} title={scripts.slice(SCRIPTS).join(', ')}>
                    +{scripts.length - SCRIPTS}
                  </span>
                )}
              </div>
            </Section>
          )}

          <ProjectMail projectId={project.id} onNavigate={onNavigate} />
          <ContextSection projectId={project.id} className="@3xl:col-span-2" />
        </div>
      </div>
    </div>
  )
}
