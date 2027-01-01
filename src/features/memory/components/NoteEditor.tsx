import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownLeft, ArrowUpRight, BookOpen, Check, ChevronDown, Code2, FileStack, Loader2, PencilLine, Plus, Search, Sparkles, Trash2, X } from 'lucide-react'
import type { Note, NoteMeta } from '@shared/types/memory'
import { cn } from '@/lib/cn'
import { intlLocale, useT } from '@/lib/i18n'
import { openExternal } from '@/lib/links'
import { renderMarkdown } from '../markdown'
import { usePaneFocused } from '@/features/workspace/pane'
import { MarkdownEditor, type MarkdownEditorHandle } from './MarkdownEditor'
import { Segmented, menuItem, popover, primaryButton, quietButton, squareButton } from './parts'

interface Props {
  note: Note
  notes: NoteMeta[]
  /** Notes in the templates folder. */
  templates: NoteMeta[]
  draft: string
  mode: 'edit' | 'preview'
  /** Editing shows plain Markdown instead of Live Preview. */
  source: boolean
  saving: boolean
  /** The file moved on under the draft. */
  conflict: boolean
  /** The draft could not be written. */
  saveFailed: boolean
  onDiscard: () => void
  onLoadDisk: () => void
  onKeepMine: () => void
  onDraft: (body: string) => void
  onMode: (mode: 'edit' | 'preview') => void
  onSource: (source: boolean) => void
  onInsertTemplate: (path: string) => Promise<string | null>
  onAttach: (file: File) => Promise<string | null>
  loadImage: (target: string) => Promise<string | null>
  onSave: () => void
  onRename: (title: string) => void
  onOpen: (path: string) => void
  onOpenOrCreate: (title: string) => void
  onLink: (to: string) => void
  onUnlink: (from: string, to: string) => void
  onTrash: () => void
  /** Hand the note to an agent (the agent dialog, prompt filled in). */
  onAskAgent?: () => void
}

function safeDecode(s: string): string {
  try {
    return decodeURI(s)
  } catch {
    return s
  }
}

/** Shown elsewhere in the header (type badge, tag chips) or internal (id). */
const HIDDEN_PROPS = new Set(['id', 'type', 'tags', 'tag'])
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/
const DAY = /^\d{4}-\d{2}-\d{2}$/

function formatValue(v: unknown): string {
  if (v instanceof Date) return v.toLocaleString(intlLocale())
  if (typeof v === 'string' && ISO_DATE.test(v) && !Number.isNaN(Date.parse(v))) {
    return new Date(v).toLocaleString(intlLocale())
  }
  // A day ("start: 2026-09-01") reads like one, in the user's own format.
  if (typeof v === 'string' && DAY.test(v) && !Number.isNaN(Date.parse(v))) {
    return new Date(`${v}T00:00:00`).toLocaleDateString(intlLocale(), { dateStyle: 'medium' })
  }
  if (Array.isArray(v)) return v.join(', ')
  if (v && typeof v === 'object') return JSON.stringify(v)
  return String(v ?? '')
}

/**
 * One note: Live Preview, source or read (the text only — the frontmatter
 * stays hidden and untouched), an editable title (renaming keeps links
 * intact), and the connections in both directions with link / unlink
 * controls.
 */
export function NoteEditor(p: Props) {
  const t = useT()
  const { note } = p
  const [confirmTrash, setConfirmTrash] = useState(false)
  const [showLinks, setShowLinks] = useState(true)
  const editor = useRef<MarkdownEditorHandle>(null)
  const preview = useRef<HTMLDivElement>(null)
  const { mode, onMode, onSave } = p
  const dirty = p.draft !== note.body
  const html = useMemo(() => renderMarkdown(note.body, note.links), [note.body, note.links])
  const props = Object.entries(note.frontmatter).filter(([k]) => !HIDDEN_PROPS.has(k))
  const byPath = useMemo(() => new Map(p.notes.map((n) => [n.path, n])), [p.notes])

  const outgoing = useMemo(
    () =>
      [...new Set(Object.values(note.links).filter((x): x is string => !!x && x !== note.path))]
        .map((path) => byPath.get(path))
        .filter((n): n is NoteMeta => !!n)
        .sort((a, b) => a.title.localeCompare(b.title)),
    [note.links, note.path, byPath]
  )

  // Backlinks the note links back to already show once, as outgoing.
  const incoming = useMemo(() => note.backlinks.filter((b) => !outgoing.some((o) => o.path === b.path)), [note.backlinks, outgoing])
  const linkCount = outgoing.length + incoming.length

  // Not on every keystroke: a big vault is a lot of notes.
  const connectable = useMemo(() => {
    const linked = new Set(outgoing.map((o) => o.path))
    return p.notes.filter((n) => n.path !== note.path && !linked.has(n.path))
  }, [p.notes, note.path, outgoing])

  useEffect(() => setConfirmTrash(false), [note.path])

  // Read mode: pictures and recordings come from the vault, never from where the note says.
  const { loadImage } = p
  useEffect(() => {
    if (mode !== 'preview') return
    let alive = true
    preview.current?.querySelectorAll<HTMLImageElement | HTMLAudioElement>('img[data-embed], audio[data-embed]').forEach((el) => {
      void loadImage(el.dataset.embed!).then((url) => {
        if (!alive) return
        if (url) el.src = url
        else el.classList.add('missing')
      })
    })
    return () => {
      alive = false
    }
  }, [html, mode, loadImage])

  // Obsidian shortcuts: ⌘/Ctrl+E toggles read/edit, ⌘/Ctrl+S saves now.
  // Only while Memory's pane has the focus — next to the editor, ⌘S is the editor's.
  const focused = usePaneFocused()
  useEffect(() => {
    if (!focused) return
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return
      const key = e.key.toLowerCase()
      if (key === 'e') {
        e.preventDefault()
        onMode(mode === 'edit' ? 'preview' : 'edit')
      } else if (key === 's') {
        e.preventDefault()
        onSave()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mode, onMode, onSave, focused])

  /** A Markdown link: web addresses leave the app (main routes them to a browser), `.md` paths open notes. */
  const followHref = (href: string) => {
    if (openExternal(href)) return
    const target = safeDecode(href.split('#')[0])
    const path = note.links[target]
    if (path) p.onOpen(path)
    else if (/\.md$/i.test(target)) p.onOpenOrCreate(target)
  }

  const onPreviewClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a')
    if (!a) return
    e.preventDefault()
    if (a.classList.contains('wikilink')) {
      const target = a.dataset.target ?? ''
      const path = note.links[target]
      if (path) p.onOpen(path)
      else p.onOpenOrCreate(target)
      return
    }
    followHref(a.getAttribute('href') ?? '')
  }

  const view = mode === 'preview' ? 'read' : p.source ? 'source' : 'live'

  return (
    <div className="@container flex h-full min-h-0 flex-col">
      {/* note header: the title keeps its room — the tools wrap below it in a narrow pane */}
      <div className="flex shrink-0 flex-wrap items-start gap-x-4 gap-y-2 border-b border-hud/45 px-5 py-3">
        <div className="min-w-[12rem] flex-1">
          {note.folder && (
            <p className="mb-0.5 truncate font-sans text-[12px] text-text-muted">
              {note.path.slice(0, note.path.lastIndexOf('/')).replace(/\//g, ' / ')}
            </p>
          )}
          <TitleInput key={note.path} title={note.title} onRename={p.onRename} />
          {(note.type || note.tags.length > 0) && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {note.type && (
                <span className="rounded-full bg-cyan/12 px-2 py-0.5 font-sans text-[11.5px] font-medium text-cyan">{note.type}</span>
              )}
              {note.tags.map((tag) => (
                <span key={tag} className="rounded-full bg-purple/12 px-2 py-0.5 font-sans text-[11.5px] text-purple">
                  #{tag}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <span className="mr-1 flex items-center gap-1 font-sans text-[12px] text-text-muted">
            {p.saving ? (
              <>
                <Loader2 size={12} className="animate-spin" /> {t.memory.saving}
              </>
            ) : dirty ? (
              t.memory.unsaved
            ) : (
              <>
                <Check size={12} /> {t.memory.saved}
              </>
            )}
          </span>
          {p.onAskAgent && (
            <button type="button" onClick={p.onAskAgent} title={t.memory.askAgentTitle} aria-label={t.memory.askAgent} className={quietButton}>
              <Sparkles size={14} strokeWidth={1.8} className="text-cyan" />
              <span className="hidden @4xl:inline">{t.memory.askAgent}</span>
            </button>
          )}
          {mode === 'edit' && p.templates.length > 0 && (
            <TemplatePicker templates={p.templates} onPick={(path) => void p.onInsertTemplate(path).then((text) => text && editor.current?.insert(text))} />
          )}
          <Segmented
            label={t.memory.noteMode}
            value={view}
            labelClassName="hidden @2xl:inline"
            options={[
              { id: 'live', label: t.memory.live, title: t.memory.liveTitle, icon: PencilLine },
              { id: 'source', label: t.memory.source, title: t.memory.sourceTitle, icon: Code2 },
              { id: 'read', label: t.memory.read, title: t.memory.readTitle, icon: BookOpen }
            ]}
            onChange={(v) => (v === 'read' ? onMode('preview') : p.onSource(v === 'source'))}
          />
          {confirmTrash ? (
            <button
              type="button"
              onClick={p.onTrash}
              onBlur={() => setConfirmTrash(false)}
              autoFocus
              className="inline-flex h-8 items-center rounded-md border border-danger/50 bg-danger/10 px-2.5 font-sans text-[12px] font-medium text-danger"
            >
              {t.memory.trashConfirm}
            </button>
          ) : (
            <button
              type="button"
              title={t.memory.trash}
              aria-label={t.memory.trash}
              onClick={() => setConfirmTrash(true)}
              className={cn(squareButton, 'hover:border-danger/50 hover:bg-danger/6 hover:text-danger')}
            >
              <Trash2 size={14} strokeWidth={1.8} />
            </button>
          )}
        </div>
      </div>

      {dirty && (p.conflict || p.saveFailed) && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-amber/30 bg-amber/[0.07] px-5 py-2 font-sans text-[12.5px] text-text-primary">
          <span className="mr-auto">{p.conflict ? t.editor.changedOnDisk(note.title) : t.memory.notSaved(note.title)}</span>
          {p.conflict ? (
            <>
              <button type="button" onClick={p.onLoadDisk} className={quietButton}>
                {t.editor.loadDisk}
              </button>
              <button type="button" onClick={p.onKeepMine} className={cn(primaryButton, 'rounded-md')}>
                {t.editor.keepMine}
              </button>
            </>
          ) : (
            <button type="button" onClick={p.onDiscard} className={quietButton}>
              {t.memory.discardDraft}
            </button>
          )}
        </div>
      )}

      {/* body — long text, so nearly solid in Glass (`data-solid`) */}
      <div className="min-h-0 flex-1 overflow-y-auto" data-solid>
        {mode === 'edit' ? (
          <MarkdownEditor
            key={note.path}
            ref={editor}
            value={p.draft}
            live={!p.source}
            notes={p.notes}
            placeholder={t.memory.writeHint}
            onChange={p.onDraft}
            onOpenNote={p.onOpenOrCreate}
            onOpenUrl={followHref}
            onAttach={p.onAttach}
            loadImage={p.loadImage}
          />
        ) : (
          <div className="mx-auto max-w-3xl px-6 py-5">
            {props.length > 0 && (
              <dl className="mb-5 divide-y divide-hud/35 rounded-lg border border-hud/45 bg-panel/60">
                {props.map(([k, v]) => (
                  <div key={k} className="flex gap-4 px-3.5 py-2">
                    <dt className="w-28 shrink-0 truncate font-sans text-[12px] text-text-muted">{k}</dt>
                    <dd className="min-w-0 flex-1 break-words font-sans text-[13px] text-text-secondary">{formatValue(v)}</dd>
                  </div>
                ))}
              </dl>
            )}
            {note.body.trim() ? (
              <div ref={preview} className="md-prose" onClick={onPreviewClick} dangerouslySetInnerHTML={{ __html: html }} />
            ) : (
              <button type="button" onClick={() => onMode('edit')} className="font-sans text-[13px] text-text-muted hover:text-text-primary">
                {t.memory.emptyNote}
              </button>
            )}
          </div>
        )}
      </div>

      {/* connections, both directions — only the chips scroll, so the
          "Connect" menu (opening upward) is never clipped */}
      <div className="shrink-0 border-t border-hud/45 px-5 py-1.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-expanded={showLinks}
            onClick={() => setShowLinks((o) => !o)}
            className="-ml-1.5 flex h-7 items-center gap-1.5 rounded-md px-1.5 font-sans text-[12.5px] font-medium text-text-secondary transition-colors hover:bg-elevated hover:text-text-primary"
          >
            <ChevronDown size={13} className={cn('text-text-muted transition-transform', !showLinks && '-rotate-90')} />
            {t.memory.connections}
            <span className="font-normal tabular-nums text-text-muted">{linkCount}</span>
          </button>
          <ConnectPicker notes={connectable} onPick={p.onLink} />
        </div>
        {showLinks &&
          (linkCount === 0 ? (
            <p className="pb-1.5 font-sans text-[12px] text-text-muted">{t.memory.notConnected}</p>
          ) : (
            <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto pb-1.5 pt-0.5">
              {outgoing.map((n) => (
                <ConnectionChip
                  key={`out-${n.path}`}
                  title={n.title}
                  direction="out"
                  onOpen={() => p.onOpen(n.path)}
                  onRemove={() => p.onUnlink(note.path, n.path)}
                />
              ))}
              {incoming.map((b) => (
                <ConnectionChip
                  key={`in-${b.path}`}
                  title={b.title}
                  direction="in"
                  onOpen={() => p.onOpen(b.path)}
                  onRemove={() => p.onUnlink(b.path, note.path)}
                />
              ))}
            </div>
          ))}
      </div>
    </div>
  )
}

/** The note title as an input: Enter or leaving the field renames the file. */
function TitleInput({ title, onRename }: { title: string; onRename: (title: string) => void }) {
  const t = useT()
  const [value, setValue] = useState(title)
  const commit = () => (value.trim() && value.trim() !== title ? onRename(value) : setValue(title))
  return (
    <input
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          setValue(title)
          e.currentTarget.blur()
        }
      }}
      title={t.memory.renameHint}
      spellCheck={false}
      className="-mx-1 w-full truncate rounded-md bg-transparent px-1 font-sans text-[19px] font-semibold tracking-[-0.01em] text-text-primary outline-hidden transition-colors hover:bg-elevated/40 focus:bg-elevated/60 focus:ring-1 focus:ring-cyan/40"
    />
  )
}

function ConnectionChip({
  title,
  direction,
  onOpen,
  onRemove
}: {
  title: string
  direction: 'out' | 'in'
  onOpen: () => void
  onRemove: () => void
}) {
  const t = useT()
  const Icon = direction === 'out' ? ArrowUpRight : ArrowDownLeft
  return (
    <span className="group inline-flex h-7 items-center rounded-full border border-hud/50 bg-surface text-text-secondary transition-colors hover:border-hud-strong/70">
      <button
        type="button"
        onClick={onOpen}
        title={direction === 'out' ? t.memory.linksTo : t.memory.linkedFrom}
        className="flex items-center gap-1 pl-2.5 pr-1 font-sans text-[12px] hover:text-text-primary"
      >
        <Icon size={12} className="text-text-muted" />
        {title}
      </button>
      <button
        type="button"
        onClick={onRemove}
        title={t.memory.disconnectHint}
        aria-label={t.memory.disconnect(title)}
        className="mr-1 rounded-full p-0.5 text-text-muted opacity-0 transition-opacity hover:bg-elevated hover:text-danger focus-visible:opacity-100 group-hover:opacity-100"
      >
        <X size={11} />
      </button>
    </span>
  )
}

/** "+ Connect": search any note and link to it. */
function ConnectPicker({ notes, onPick }: { notes: NoteMeta[]; onPick: (path: string) => void }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  // Exact title first, then "starts with", then "contains" — so Enter picks
  // "Mindeck" over "Ideen für Mindeck".
  const needle = q.trim().toLowerCase()
  const rank = (title: string) => {
    const lower = title.toLowerCase()
    return lower === needle ? 0 : lower.startsWith(needle) ? 1 : 2
  }
  const matches = notes
    .filter((n) => n.title.toLowerCase().includes(needle))
    .sort((a, b) => rank(a.title) - rank(b.title) || a.title.localeCompare(b.title))
    .slice(0, 30)

  return (
    <div ref={ref} className="relative ml-auto">
      <button
        type="button"
        onClick={() => {
          setOpen((o) => !o)
          setQ('')
        }}
        aria-expanded={open}
        className="inline-flex h-7 items-center gap-1 rounded-md px-2 font-sans text-[12px] font-medium text-text-secondary transition-colors hover:bg-elevated hover:text-text-primary"
      >
        <Plus size={13} className="text-cyan" /> {t.memory.connect}
      </button>
      {open && (
        <div className={cn(popover, 'absolute bottom-full right-0 mb-1.5 w-72 overflow-hidden')}>
          <label className="flex items-center gap-2 border-b border-hud/50 px-3 py-2">
            <Search size={12} className="text-text-muted" />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setOpen(false)
                if (e.key === 'Enter' && matches[0]) {
                  onPick(matches[0].path)
                  setOpen(false)
                }
              }}
              placeholder={t.memory.connectTo}
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent font-sans text-[12px] text-text-primary outline-hidden placeholder:text-text-muted/70"
            />
          </label>
          <div className="max-h-56 overflow-y-auto py-1">
            {matches.length === 0 && <p className="px-3 py-2 font-sans text-[12px] text-text-muted">{t.memory.noMatch}</p>}
            {matches.map((n) => (
              <button
                key={n.path}
                type="button"
                onClick={() => {
                  onPick(n.path)
                  setOpen(false)
                }}
                className={menuItem}
              >
                <span className="min-w-0 flex-1 truncate">{n.title}</span>
                {n.folder && <span className="shrink-0 text-[11.5px] text-text-muted">{n.folder}</span>}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/** "Insert template": a note from the templates folder, filled in at the cursor. */
function TemplatePicker({ templates, onPick }: { templates: NoteMeta[]; onPick: (path: string) => void }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        title={t.memory.insertTemplate}
        aria-label={t.memory.insertTemplate}
        aria-expanded={open}
        // Keep the editor's cursor where it is.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen((o) => !o)}
        className={squareButton}
      >
        <FileStack size={14} strokeWidth={1.8} />
      </button>
      {open && (
        <div role="menu" aria-label={t.memory.insertTemplate} className={cn(popover, 'absolute right-0 top-full mt-1.5 w-60 py-1')}>
          {templates.map((n) => (
            <button
              key={n.path}
              type="button"
              role="menuitem"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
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
