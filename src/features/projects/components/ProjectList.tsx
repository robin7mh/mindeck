import { GitBranch, FolderGit2, Folder } from 'lucide-react'
import type { Project } from '@shared/types/project'
import { StatusDot } from '@/components/ui/StatusDot'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/cn'

/** A row of the project list: its name, its branch and whether it has changes. The full path is in the tooltip. */
export function ProjectListItem({
  project,
  active,
  onSelect
}: {
  project: Project
  active: boolean
  onSelect: () => void
}) {
  const t = useT()
  const g = project.git
  const Icon = g?.isRepo ? FolderGit2 : Folder
  return (
    <button
      type="button"
      onClick={onSelect}
      title={project.path}
      aria-current={active ? 'true' : undefined}
      className={cn(
        'group flex w-full min-w-0 items-center gap-3 rounded-md px-2 py-2 text-left transition-colors',
        active ? 'bg-elevated' : 'hover:bg-elevated/55'
      )}
    >
      <span
        className={cn(
          'flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors',
          active ? 'bg-cyan/14 text-cyan' : 'bg-elevated text-text-muted group-hover:text-text-secondary'
        )}
      >
        <Icon size={16} strokeWidth={1.8} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-sans text-[13.5px] font-medium text-text-primary">{project.name}</span>
        <span className="mt-0.5 flex min-w-0 items-center gap-1 font-mono text-[11.5px] text-text-muted">
          {g?.isRepo ? (
            <>
              <GitBranch size={11} className="shrink-0" />
              <span className="truncate">{g.branch ?? t.projects.detached}</span>
            </>
          ) : (
            <span className="truncate">{t.projects.noRepo}</span>
          )}
        </span>
      </span>
      {g?.isRepo && (
        <span title={g.dirty ? t.projects.dirty : t.projects.clean} className="flex shrink-0 items-center">
          <StatusDot tone={g.dirty ? 'warn' : 'ok'} pulse={false} />
          <span className="sr-only">{g.dirty ? t.projects.dirty : t.projects.clean}</span>
        </span>
      )}
    </button>
  )
}
