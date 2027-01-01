import { useEffect, useMemo, useState, type ComponentProps } from 'react'
import { AlertTriangle, ArrowLeftRight, BrainCircuit, CalendarDays, ChevronDown, FileText, FolderOpen, Network, PanelLeftClose, PanelLeftOpen, Plus, Sparkles, X } from 'lucide-react'
import { isDesktop, onEvent } from '@shared/ipc/client'
import { useShallow } from 'zustand/react/shallow'
import { DEFAULT_GRAPH_STYLE, TEMPLATES_FOLDER, type NoteMeta } from '@shared/types/memory'
import { Panel } from '@/components/ui/Panel'
import { cn } from '@/lib/cn'
import { useFold } from '@/hooks/useFold'
import { useT } from '@/lib/i18n'
import type { ModuleId } from '@/types'
import { useAgents } from '@/features/agents/sessions'
import { folderColors } from '@shared/memory/colors'
import { useMemory } from '../store'
import { GraphView } from './GraphView'
import { GraphStyleControl } from './GraphStyleControl'
import { NoteList } from './NoteList'
import { NoteEditor } from './NoteEditor'
import { FolderPicker } from '@/components/ui/FolderPicker'
import { usePaneFocused } from '@/features/workspace/pane'
import { DailySettings } from './DailySettings'
import { Segmented, iconButton, menuItem, popover, primaryButton, quietButton } from './parts'

/**
 * The Memory module: an Obsidian-compatible vault with a note list, a
 * read/edit view with backlinks, and the force-directed graph. Files on disk
 * are the source of truth — this view follows them live via `memory:changed`.
 * `onNavigate` lets a note go to an agent ("Ask an agent").
 */
export function MemoryView({ onNavigate }: { onNavigate?: (module: ModuleId) => void } = {}) {
  const t = useT()
  // Everything but the draft, which changes on every keystroke: only the note's editor follows that.
  const m = useMemory(useShallow(({ draft: _draft, ...rest }) => rest))
  const style = m.status?.graphStyle ?? DEFAULT_GRAPH_STYLE
  const folderSlots = useMemo(() => folderColors(m.notes), [m.notes])
  // "Collapse all" has something to do while a folder that is there is open.
  const anyOpen = useMemo(() => {
    const dirs = new Set([...m.folders, ...m.notes.map((n) => (n.path.includes('/') ? n.path.slice(0, n.path.lastIndexOf('/')) : ''))])
    return m.openFolders.some((d) => dirs.has(d))
  }, [m.folders, m.notes, m.openFolders])
  const templates = useMemo(() => m.notes.filter((n) => n.path.startsWith(`${TEMPLATES_FOLDER}/`)), [m.notes])
  const [browsing, setBrowsing] = useState(false)
  const desktop = isDesktop()
  const [sideOpen, toggleSide] = useFold('mindeck.memory.side')
  // Naming a new note or folder happens in the list: bring it back for that.
  useEffect(() => {
    if (m.creating && !sideOpen) toggleSide()
    // Only a new name being asked for opens it, not the folding itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m.creating])
  // Desktop: native dialog. Browser: browse folders on the core's machine.
  const pick = () => (desktop ? void m.pickVault() : setBrowsing(true))

  useEffect(() => {
    void useMemory.getState().init()
    return onEvent('memory:changed', (change) => void useMemory.getState().onChanged(change))
  }, [])

  // Flush pending edits when leaving the module.
  useEffect(() => () => void useMemory.getState().save(), [])

  // ⌘⇧D: today's daily note — while Memory's pane has the focus.
  const focused = usePaneFocused()
  useEffect(() => {
    if (!focused) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault()
        void useMemory.getState().openDaily()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [focused])

  // The agent dialog with the note's file in the prompt — the agent reads it from there.
  const askAgent =
    onNavigate &&
    ((title: string, path: string) => {
      useAgents.getState().openDialog(t.memory.agentPrompt(title, `${m.status!.root}/${path}`))
      onNavigate('agents')
    })

  // Labels give way to icons as the pane narrows; the names stay for screen readers and tooltips.
  const header = m.status?.exists ? (
    <div className="flex items-center gap-2">
      <Segmented
        label={t.memory.viewLabel}
        value={m.view}
        labelClassName="hidden pane-md:inline"
        options={[
          { id: 'graph', label: t.memory.graph, icon: Network },
          { id: 'note', label: t.memory.note, icon: FileText }
        ]}
        onChange={m.setView}
      />
      <button type="button" title={t.memory.todayTitle} aria-label={t.memory.today} onClick={() => void m.openDaily()} className={quietButton}>
        <CalendarDays size={14} strokeWidth={1.8} className="text-text-secondary" />
        <span className="hidden pane-lg:inline">{t.memory.today}</span>
      </button>
      <div className="flex">
        <button
          type="button"
          aria-label={t.memory.newNote}
          onClick={() => m.startCreate('note', '')}
          className={cn(primaryButton, templates.length ? 'rounded-l-md' : 'rounded-md')}
        >
          <Plus size={15} strokeWidth={2} />
          <span className="hidden pane-sm:inline">{t.memory.newNote}</span>
        </button>
        {templates.length > 0 && <NewFromTemplate templates={templates} onPick={(path) => m.startCreate('note', '', path)} />}
      </div>
    </div>
  ) : undefined

  return (
    <Panel title={t.memory.title} corners flush className="min-h-0 flex-1" headerRight={header} bodyClassName="flex min-h-0 flex-col">
      {m.error && (
        <div role="alert" className="flex items-start gap-2 border-b border-danger/30 bg-danger/6 px-4 py-2">
          <AlertTriangle size={14} className="mt-px shrink-0 text-danger" />
          <span className="min-w-0 flex-1 break-words font-sans text-[12.5px] text-text-secondary">{m.error}</span>
          <button type="button" aria-label={t.common.dismiss} onClick={m.clearError} className="text-text-muted hover:text-text-primary">
            <X size={13} />
          </button>
        </div>
      )}

      {!m.status ? (
        <div className="flex flex-1 items-center justify-center">
          <p className="font-sans text-[13px] text-text-muted">{m.loading ? t.memory.loading : ''}</p>
        </div>
      ) : !m.status.exists ? (
        <VaultSetup
          missing={m.status.isDefault ? undefined : m.status.root}
          defaultRoot={m.status.defaultRoot}
          onCreate={() => void m.createVault()}
          onPick={pick}
        />
      ) : (
        <div className="flex min-h-0 flex-1">
          {!sideOpen && (
            <div className="flex shrink-0 flex-col items-center border-r border-hud/45 px-1.5 pt-3">
              <button type="button" onClick={toggleSide} title={t.common.showSidebar} aria-label={t.common.showSidebar} className={iconButton}>
                <PanelLeftOpen size={15} strokeWidth={1.8} />
              </button>
            </div>
          )}
          <aside hidden={!sideOpen} className="flex w-56 shrink-0 flex-col border-r border-hud/45 pane-xl:w-64">
            <div className="flex items-center gap-2.5 px-3 pb-2 pt-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-cyan/14 text-cyan">
                <BrainCircuit size={16} strokeWidth={1.8} />
              </span>
              <span className="min-w-0 flex-1" title={m.status.root}>
                <span className="block truncate font-sans text-[13px] font-semibold text-text-primary">{m.status.name}</span>
                <span className="block truncate font-sans text-[11.5px] text-text-muted">{t.memory.notes(m.notes.length)}</span>
              </span>
              <DailySettings
                daily={m.status.dailyNotes}
                folders={m.folders}
                templates={templates}
                onChange={(daily) => void m.setDailyNotes(daily)}
              />
              <button type="button" onClick={pick} title={t.memory.openAnother} aria-label={t.memory.openAnotherLabel} className={iconButton}>
                <ArrowLeftRight size={14} strokeWidth={1.8} />
              </button>
              <button type="button" onClick={toggleSide} title={t.common.hideSidebar} aria-label={t.common.hideSidebar} className={iconButton}>
                <PanelLeftClose size={14} strokeWidth={1.8} />
              </button>
            </div>
            <NoteList
              notes={m.notes}
              folders={m.folders}
              hits={m.hits}
              query={m.query}
              activePath={m.note?.path}
              folderSlots={folderSlots}
              style={style}
              creating={m.creating}
              openFolders={m.openFolders}
              onToggleFolder={m.toggleFolder}
              onShowInFinder={desktop ? () => void m.reveal() : undefined}
              onCollapseAll={m.collapseAll}
              canCollapse={anyOpen}
              onSearch={m.search}
              onOpen={(p) => void m.open(p)}
              onStartCreate={m.startCreate}
              onCancelCreate={m.cancelCreate}
              onSubmitCreate={(name) => void m.submitCreate(name)}
              onMoveNote={(path, folder) => void m.moveNote(path, folder)}
              onMoveFolder={(folder, into) => void m.moveFolder(folder, into)}
            />
          </aside>

          <div className="min-w-0 flex-1">
            {m.view === 'graph' && m.graph ? (
              <GraphView
                graph={m.graph}
                style={style}
                folderSlots={folderSlots}
                activeId={m.note?.path}
                onOpen={(p) => void m.open(p)}
                onOpenGhost={(title) => void m.openOrCreate(title)}
                controls={<GraphStyleControl style={style} labelClassName="hidden pane-md:inline" onChange={(s) => void m.setGraphStyle(s)} />}
              />
            ) : m.note ? (
              <OpenNote
                note={m.note}
                notes={m.notes}
                templates={templates}
                mode={m.mode}
                source={m.source}
                saving={m.saving}
                conflict={m.conflict}
                saveFailed={m.saveFailed}
                onDiscard={m.discardDraft}
                onLoadDisk={() => void m.loadDisk()}
                onKeepMine={() => void m.save({ force: true })}
                onDraft={m.setDraft}
                onMode={m.setMode}
                onSource={m.setSource}
                onInsertTemplate={m.renderTemplate}
                onAttach={m.attach}
                loadImage={m.loadImage}
                onSave={() => void m.save()}
                onRename={(title) => void m.rename(title)}
                onOpen={(p) => void m.open(p)}
                onOpenOrCreate={(t) => void m.openOrCreate(t)}
                onLink={(to) => void m.link(to)}
                onUnlink={(from, to) => void m.unlink(from, to)}
                onTrash={() => void m.trash(m.note!.path)}
                onAskAgent={askAgent && (() => askAgent(m.note!.title, m.note!.path))}
              />
            ) : (
              <div className="flex h-full items-center justify-center p-6">
                <div className="flex max-w-xs flex-col items-center gap-3 text-center">
                  <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-elevated text-text-muted">
                    <FileText size={20} strokeWidth={1.7} />
                  </span>
                  <div>
                    <p className="font-sans text-[14px] font-medium text-text-primary">{t.memory.selectNote}</p>
                    <p className="mt-1 font-sans text-[12.5px] leading-relaxed text-text-muted">{t.memory.selectNoteHint}</p>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {browsing && (
        <FolderPicker
          title={t.settings.chooseVault}
          confirmLabel={t.settings.useAsVault}
          onClose={() => setBrowsing(false)}
          onPick={(path) => {
            setBrowsing(false)
            void m.setVault(path)
          }}
        />
      )}
    </Panel>
  )
}

/** The note with its draft. */
function OpenNote(props: Omit<ComponentProps<typeof NoteEditor>, 'draft'>) {
  const draft = useMemory((s) => s.draft)
  return <NoteEditor {...props} draft={draft} />
}

/** The arrow next to "New note": start one from a template. */
function NewFromTemplate({ templates, onPick }: { templates: NoteMeta[]; onPick: (path: string) => void }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [open])
  return (
    <div className="relative">
      <button
        type="button"
        title={t.memory.fromTemplate}
        aria-label={t.memory.fromTemplate}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex h-8 items-center rounded-r-md border-l border-void/25 bg-cyan px-1.5 text-void transition-[filter] hover:brightness-110"
      >
        <ChevronDown size={14} />
      </button>
      {open && (
        <div role="menu" aria-label={t.memory.fromTemplate} className={cn(popover, 'absolute right-0 top-full mt-1.5 w-56 py-1')}>
          {templates.map((n) => (
            <button
              key={n.path}
              type="button"
              role="menuitem"
              // Picks before the window's mousedown closes the menu.
              onMouseDown={(e) => {
                e.stopPropagation()
                setOpen(false)
                onPick(n.path)
              }}
              className={menuItem}
            >
              <span className="truncate">{n.title}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function VaultSetup({
  missing,
  defaultRoot,
  onCreate,
  onPick
}: {
  /** A configured vault folder that no longer exists (moved, unmounted drive). */
  missing?: string
  defaultRoot: string
  onCreate: () => void
  onPick: () => void
}) {
  const t = useT()
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="flex max-w-md flex-col items-center gap-4 text-center">
        <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-cyan/12 text-cyan">
          <BrainCircuit size={26} strokeWidth={1.6} />
        </span>
        <div>
          <h2 className="font-sans text-lg font-semibold text-text-primary">{t.memory.setupTitle}</h2>
          <p className="mt-2 font-sans text-[13px] leading-relaxed text-text-muted">
            {t.memory.setupBefore} <code className="font-mono text-cyan">[[wikilinks]]</code>
            {t.memory.setupAfter}
          </p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <button
            type="button"
            onClick={onCreate}
            className="inline-flex h-9 items-center gap-2 rounded-md bg-cyan px-3.5 font-sans text-[13px] font-semibold text-void transition-[filter] hover:brightness-110"
          >
            <Sparkles size={14} />
            {t.memory.createVault}
          </button>
          <button
            type="button"
            onClick={onPick}
            className="inline-flex h-9 items-center gap-2 rounded-md border border-hud/60 bg-panel px-3.5 font-sans text-[13px] font-medium text-text-primary transition-colors hover:bg-elevated"
          >
            <FolderOpen size={14} />
            {t.memory.openExisting}
          </button>
        </div>
        {missing && (
          <p className="flex items-start gap-1.5 font-sans text-[12px] text-amber">
            <AlertTriangle size={13} className="mt-px shrink-0" />
            <span className="break-all">{t.memory.notFound(missing)}</span>
          </p>
        )}
        <p className="break-all font-sans text-[12px] text-text-muted">{t.memory.newVaultAt(defaultRoot)}</p>
      </div>
    </div>
  )
}
