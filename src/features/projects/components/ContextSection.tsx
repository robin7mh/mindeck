import { useEffect, useState } from 'react'
import { ListTodo, Loader2, RefreshCw, ScanSearch } from 'lucide-react'
import { ipc, isDesktop } from '@shared/ipc/client'
import { relativeTime } from '@/features/agents/format'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'
import { useContextStore, useProjectContextEntry } from '@/features/context/store'
import { Field, Section, Stat, chip, quietButton } from './parts'

/** How many runtime dependencies show before "+n". */
const DEPS = 10

/**
 * Project context (P3): the deterministic structural scan — files, config,
 * dependencies, README outline and TODO markers. The same data feeds the
 * assistant's context engine and its project_context tool.
 */
export function ContextSection({ projectId, className }: { projectId: string; className?: string }) {
  const t = useT()
  const entry = useProjectContextEntry(projectId)
  const { load, reindex } = useContextStore.getState()
  const [showAllTodos, setShowAllTodos] = useState(false)
  const c = entry.context
  const desktop = isDesktop()

  useEffect(() => {
    void useContextStore.getState().load(projectId)
  }, [projectId])

  const todos = c ? (showAllTodos ? c.todos : c.todos.slice(0, 8)) : []
  const runtime = c?.dependencies.filter((d) => !d.dev) ?? []
  const dev = c?.dependencies.filter((d) => d.dev) ?? []
  const readme = c?.readme && (c.readme.title || c.readme.sections.length > 0) ? c.readme : undefined

  return (
    <Section
      icon={ScanSearch}
      title={t.projects.context}
      className={className}
      aside={
        <>
          {c && <span className="font-sans text-[12px] text-text-muted">{t.projects.indexed(relativeTime(c.indexedAt))}</span>}
          <button type="button" onClick={() => void reindex(projectId)} disabled={entry.indexing} className={cn(quietButton, 'ml-auto -mr-2')}>
            {entry.indexing ? <Loader2 size={12} className="animate-spin" /> : c ? <RefreshCw size={12} /> : <ScanSearch size={12} />}
            {entry.indexing ? t.projects.scanning(entry.progress?.filesScanned) : c ? t.projects.reindex : t.projects.analyze}
          </button>
        </>
      }
    >
      {entry.error && (
        <p className="font-mono text-[11.5px] text-danger">
          {entry.error}{' '}
          <button type="button" className="underline" onClick={() => void load(projectId)}>
            {t.projects.retry}
          </button>
        </p>
      )}
      {!c && !entry.indexing && !entry.error && (
        <p className="font-sans text-[13px] leading-relaxed text-text-secondary">{entry.loading ? t.common.loading : t.projects.notAnalyzed}</p>
      )}

      {c && (
        <div className="space-y-4">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-2">
            <Stat label={t.projects.files} value={c.fileCount} />
            <Stat label={t.projects.folders} value={c.dirCount} />
            {c.dependencies.length > 0 && <Stat label={t.projects.dependencies} value={c.dependencies.length} hint={t.projects.depCounts(runtime.length, dev.length)} />}
          </div>
          {c.truncated && <p className="font-sans text-[12px] text-amber">{t.projects.truncated}</p>}

          {(readme || c.configFiles.length > 0 || runtime.length > 0) && (
            <dl>
              {readme && (
                <Field label={t.projects.readme}>
                  {readme.title && <span className="text-text-primary">{readme.title}</span>}
                  {readme.sections.length > 0 && (
                    <span className="mt-0.5 block text-[12.5px] leading-relaxed text-text-muted">{readme.sections.slice(0, 6).join(' · ')}</span>
                  )}
                </Field>
              )}
              {c.configFiles.length > 0 && (
                <Field label={t.projects.configFiles}>
                  <span className="flex flex-wrap gap-1.5">
                    {c.configFiles.map((f) => (
                      <span key={f.name} className={chip} title={f.kind}>
                        {f.name}
                      </span>
                    ))}
                  </span>
                </Field>
              )}
              {runtime.length > 0 && (
                <Field label={t.projects.dependencies}>
                  <span className="flex flex-wrap gap-1.5">
                    {runtime.slice(0, DEPS).map((d) => (
                      <span key={d.name} className={chip} title={d.version}>
                        {d.name}
                      </span>
                    ))}
                    {runtime.length > DEPS && <span className={cn(chip, 'text-text-muted')}>+{runtime.length - DEPS}</span>}
                  </span>
                </Field>
              )}
            </dl>
          )}

          {c.todos.length > 0 && (
            <div>
              <p className="mb-2 flex items-center gap-1.5 font-sans text-[12.5px] font-medium text-text-secondary">
                <ListTodo size={13} className="text-text-muted" /> {t.projects.markers(c.todos.length)}
              </p>
              <ul className="divide-y divide-hud/35 overflow-hidden rounded-md border border-hud/40">
                {todos.map((todo) => (
                  <li key={`${todo.file}:${todo.line}`} className="flex items-baseline gap-3 px-3 py-1.5 font-mono text-[12px]">
                    <span
                      className={cn(
                        'w-11 shrink-0 text-[10.5px] font-semibold',
                        todo.kind === 'FIXME' || todo.kind === 'HACK' ? 'text-amber' : 'text-cyan'
                      )}
                    >
                      {todo.kind}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-text-secondary">{todo.text}</span>
                    {desktop ? (
                      <button
                        type="button"
                        title={t.projects.openInEditor}
                        onClick={() => void ipc('projects:openFile', { id: projectId, file: todo.file, line: todo.line }).catch(() => {})}
                        className="max-w-[45%] shrink-0 truncate text-[11.5px] text-text-muted transition-colors hover:text-cyan"
                      >
                        {todo.file}:{todo.line}
                      </button>
                    ) : (
                      <span className="max-w-[45%] shrink-0 truncate text-[11.5px] text-text-muted">
                        {todo.file}:{todo.line}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              {c.todos.length > 8 && (
                <button type="button" onClick={() => setShowAllTodos(!showAllTodos)} className="mt-2 font-sans text-[12px] font-medium text-cyan hover:underline">
                  {showAllTodos ? t.projects.showFewer : t.projects.showAll(c.todos.length)}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </Section>
  )
}
