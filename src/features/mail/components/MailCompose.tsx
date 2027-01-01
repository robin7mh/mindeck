import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { ChevronDown, ChevronRight, Loader2, Paperclip, Send, Trash2, X } from 'lucide-react'
import { ipc } from '@shared/ipc/client'
import { MAIL_CHUNK, type MailAddress, type MailDraft, type MailDraftAttachment, type MailDraftUpdate, type MailQuote } from '@shared/types/mail'
import { randomId } from '@/lib/id'
import { cn } from '@/lib/cn'
import { intlLocale, useT } from '@/lib/i18n'
import { DRAG_FILES } from '@/features/files/components/Sidebar'
import { TAB_MIME, draggedTab } from '@/features/editor/components/EditorTabs'
import { useEditor } from '@/features/editor/store'
import { useProjects } from '@/features/projects/store'
import { mailError, useMail } from '../store'
import { field, primary, quiet } from './AccountSetup'

const tool =
  'flex h-7 w-7 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-elevated/60 hover:text-text-primary disabled:opacity-40 disabled:hover:bg-transparent'

/** The core's check, here too: an address the server would take. */
const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** What a mail's attachments may come to (the core checks the whole mail again). */
export const MAX_ATTACHMENTS = 25 * 1024 * 1024
/** Edits are saved this long after the last one. */
const SAVE_MS = 800

/** A recipient as typed: one the core would refuse is `bad` (shown red, never sent). */
export interface Chip extends MailAddress {
  bad?: boolean
}

type Field = 'to' | 'cc' | 'bcc'
const FIELDS: Field[] = ['to', 'cc', 'bcc']

/** Typed or pasted recipients: `a@x.de, "Berger, Lena" <lena@x.de>; …` — commas inside quotes stay in the name. */
export function parseAddresses(text: string): Chip[] {
  const parts: string[] = []
  let part = ''
  let quoted = false
  for (const ch of text) {
    if (ch === '"') quoted = !quoted
    if (!quoted && /[,;\n]/.test(ch)) {
      parts.push(part)
      part = ''
    } else part += ch
  }
  parts.push(part)
  return parts
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const angled = /^(.*?)\s*<([^<>]*)>$/.exec(p)
      const name = angled?.[1].replace(/^"|"$/g, '').trim()
      const address = (angled ? angled[2] : p).trim()
      return { ...(name ? { name } : {}), address, ...(ADDRESS.test(address) ? {} : { bad: true }) }
    })
}

/** The recipients the core gets: the good ones, as addresses. */
const good = (chips: Chip[]): MailAddress[] => chips.filter((c) => !c.bad).map((c) => (c.name ? { name: c.name, address: c.address } : { address: c.address }))

export function fileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toLocaleString(intlLocale(), { maximumFractionDigits: 1 })} MB`
}

/** A file's bytes as base64 (no data: prefix). */
export function readBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const url = String(reader.result)
      resolve(url.slice(url.indexOf(',') + 1))
    }
    reader.onerror = () => reject(Object.assign(new Error('The file could not be read'), { code: 'mail-file' }))
    reader.readAsDataURL(file)
  })
}

/** Recipients as chips, with suggestions from the people written to and heard from (`mail:contacts`). */
function AddressField({
  label,
  chips,
  text,
  onChips,
  onText,
  autoFocus
}: {
  label: string
  chips: Chip[]
  text: string
  onChips: (chips: Chip[]) => void
  onText: (text: string) => void
  autoFocus?: boolean
}) {
  const c = useT().mail.compose
  const [hits, setHits] = useState<MailAddress[]>([])
  const [at, setAt] = useState(-1)

  useEffect(() => {
    const query = text.trim()
    if (!query) return setHits([])
    let live = true
    const timer = window.setTimeout(() => {
      ipc('mail:contacts', { query, limit: 8 }).then(
        (list) => {
          if (!live) return
          const taken = new Set(chips.map((x) => x.address.toLowerCase()))
          setHits(list.filter((a) => !taken.has(a.address.toLowerCase())))
          setAt(-1)
        },
        () => live && setHits([])
      )
    }, 200)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [text, chips])

  const commit = (added: Chip[]) => {
    if (added.length) onChips([...chips, ...added])
    onText('')
    setHits([])
    setAt(-1)
  }

  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    const n = hits.length
    // The one highlighted, if the suggestions shown still have it.
    const picked = hits[at] as MailAddress | undefined
    if (n && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      setAt((i) => (e.key === 'ArrowDown' ? (i + 1) % n : (i <= 0 ? n : i) - 1))
    } else if (n && e.key === 'Escape') {
      // The suggestions close first; the composer only with the next Esc.
      e.preventDefault()
      e.stopPropagation()
      setHits([])
    } else if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || e.key === ',' || e.key === ';' || (e.key === 'Tab' && text.trim())) {
      if (!text.trim() && !picked) return
      e.preventDefault()
      commit(picked ? [picked] : parseAddresses(text))
    } else if (e.key === 'Backspace' && !text && chips.length) onChips(chips.slice(0, -1))
  }

  return (
    <div className="relative flex items-start gap-2 border-b border-hud/30 py-1.5">
      <span className="w-20 shrink-0 pt-1 font-sans text-[12px] text-text-muted">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        {chips.map((chip, i) => (
          <span
            key={`${chip.address}-${i}`}
            title={chip.address}
            data-bad={chip.bad || undefined}
            className={cn(
              'flex max-w-full items-center gap-1 rounded-full border py-0.5 pl-2 pr-1 font-sans text-[12px]',
              chip.bad ? 'border-danger/60 bg-danger/5 text-danger' : 'border-hud/60 bg-elevated/40 text-text-primary'
            )}
          >
            <span className="truncate">{chip.name || chip.address}</span>
            <button
              type="button"
              aria-label={`${c.removeAddress}: ${chip.address}`}
              onClick={() => onChips(chips.filter((_, j) => j !== i))}
              className="rounded-full p-0.5 text-text-muted hover:text-text-primary"
            >
              <X size={10} />
            </button>
          </span>
        ))}
        <input
          role="combobox"
          aria-label={label}
          aria-autocomplete="list"
          aria-expanded={hits.length > 0}
          autoFocus={autoFocus}
          value={text}
          onChange={(e) => {
            const value = e.target.value
            // Pasted with separators: every address a chip at once.
            if (/[,;\n]/.test(value)) commit(parseAddresses(value))
            else onText(value)
          }}
          onKeyDown={keys}
          onBlur={() => text.trim() && commit(parseAddresses(text))}
          className="min-w-[120px] flex-1 bg-transparent py-0.5 font-sans text-[12.5px] text-text-primary outline-hidden"
        />
      </div>
      {hits.length > 0 && (
        <ul role="listbox" aria-label={c.suggestions} className="absolute left-20 top-full z-30 mt-1 w-80 overflow-hidden rounded-md border border-hud/60 bg-elevated shadow-lg">
          {hits.map((hit, i) => (
            <li
              key={hit.address}
              role="option"
              aria-selected={i === at}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => commit([hit])}
              className={cn('flex cursor-pointer flex-col px-3 py-1.5 font-sans', i === at ? 'bg-cyan/10' : 'hover:bg-surface/60')}
            >
              <span className="truncate text-[12.5px] text-text-primary">{hit.name || hit.address}</span>
              {hit.name && <span className="truncate text-[11px] text-text-muted">{hit.address}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * Writing a mail: recipients (with suggestions), subject, the text (Markdown), the quote of what it
 * answers, attachments (picked, or dropped from Finder, Files and the editor). Saved as it is
 * written — here at once, in Drafts a moment later; sent with ⌘⏎ (undo for a few seconds after).
 */
export function MailCompose({ draft }: { draft: MailDraft }) {
  const m = useT().mail
  const c = m.compose
  const accounts = useMail((s) => s.accounts)
  const [accountId, setAccountId] = useState(draft.accountId)
  const [chips, setChips] = useState<Record<Field, Chip[]>>({ to: draft.to, cc: draft.cc, bcc: draft.bcc })
  const [typed, setTyped] = useState<Record<Field, string>>({ to: '', cc: '', bcc: '' })
  const [showCc, setShowCc] = useState(draft.cc.length > 0 || draft.bcc.length > 0)
  const [subject, setSubject] = useState(draft.subject)
  const [text, setText] = useState(draft.text)
  const [quote, setQuote] = useState<MailQuote | undefined>(draft.quote)
  const [quoteOpen, setQuoteOpen] = useState(false)
  const [attachments, setAttachments] = useState<MailDraftAttachment[]>(draft.attachments)
  const [saving, setSaving] = useState<'saving' | 'saved'>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [attaching, setAttaching] = useState(0)
  const [over, setOver] = useState(false)
  const changes = useRef<Omit<MailDraftUpdate, 'id'>>({})
  const timer = useRef<number>(undefined)
  /** Closed, discarded or sent by the user: nothing to save when it goes. */
  const done = useRef(false)
  const body = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  /** The draft as it is now: put back in the store if the composer goes while still open (another module). */
  const snapshot = useRef(draft)
  snapshot.current = { ...draft, accountId, to: good(chips.to), cc: good(chips.cc), bcc: good(chips.bcc), subject, text, quote, attachments }

  const save = async (extra: { close?: true } = {}): Promise<void> => {
    window.clearTimeout(timer.current)
    const update = changes.current
    changes.current = {}
    setSaving('saving')
    try {
      await ipc('mail:saveDraft', { id: draft.id, ...update, ...extra })
      setSaving('saved')
    } catch (err) {
      // Kept for the next save (newer edits win).
      changes.current = { ...update, ...changes.current }
      setSaving(undefined)
      setError(mailError(err))
    }
  }

  const change = (update: Omit<MailDraftUpdate, 'id'>) => {
    Object.assign(changes.current, update)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void save(), SAVE_MS)
  }

  useEffect(
    () => () => {
      window.clearTimeout(timer.current)
      if (done.current) return
      // Gone while still open (Mail left, say): it comes back as it was — and the Drafts folder gets it now.
      if (useMail.getState().compose?.id === draft.id) useMail.setState({ compose: snapshot.current })
      void save({ close: true })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it goes
    []
  )

  useLayoutEffect(() => {
    const el = body.current!
    el.style.height = 'auto'
    el.style.height = `${Math.max(160, el.scrollHeight)}px`
  }, [text])

  const setField = (key: Field, list: Chip[]) => {
    setChips((s) => ({ ...s, [key]: list }))
    change({ [key]: good(list) })
  }

  const close = async () => {
    done.current = true
    useMail.setState({ compose: undefined })
    await save({ close: true })
  }

  const discard = async () => {
    done.current = true
    window.clearTimeout(timer.current)
    changes.current = {}
    useMail.setState({ compose: undefined })
    try {
      await ipc('mail:discardDraft', { id: draft.id })
    } catch (err) {
      useMail.setState({ error: mailError(err) })
    }
  }

  const send = async () => {
    if (busy || attaching) return
    // What is typed and not yet a chip counts.
    const all = { ...chips }
    for (const key of FIELDS) if (typed[key].trim()) all[key] = [...all[key], ...parseAddresses(typed[key])]
    setChips(all)
    setTyped({ to: '', cc: '', bcc: '' })
    if (FIELDS.some((key) => all[key].some((chip) => chip.bad))) return setError(c.badAddresses)
    setBusy(true)
    setError(undefined)
    window.clearTimeout(timer.current)
    const update = { ...changes.current, to: good(all.to), cc: good(all.cc), bcc: good(all.bcc) }
    changes.current = {}
    try {
      const out = await ipc('mail:send', { id: draft.id, ...update })
      done.current = true
      useMail.getState().track(out)
      useMail.setState({ compose: undefined })
    } catch (err) {
      changes.current = { ...update, ...changes.current }
      setError(mailError(err))
      setBusy(false)
    }
  }

  const attach = async (run: () => Promise<MailDraftAttachment>) => {
    setAttaching((n) => n + 1)
    setError(undefined)
    try {
      const added = await run()
      setAttachments((list) => [...list, added])
    } catch (err) {
      setError(mailError(err))
    }
    setAttaching((n) => n - 1)
  }

  const attachPath = (path: string) => attach(() => ipc('mail:attachFile', { draftId: draft.id, path }))

  const addFiles = async (files: File[]) => {
    let total = attachments.reduce((n, a) => n + a.size, 0)
    for (const file of files) {
      const path = window.mindeck?.pathForFile?.(file)
      if (path) {
        await attachPath(path)
        continue
      }
      // Too large anyway: not read and sent over first.
      if (total + file.size > MAX_ATTACHMENTS) {
        setError(m.errors['mail-too-large'])
        continue
      }
      total += file.size
      await attach(async () => {
        // A piece at a time: the core takes 8 MB in one request.
        const upload = file.size > MAIL_CHUNK ? randomId() : undefined
        let offset = 0
        for (; upload && file.size - offset > MAIL_CHUNK; offset += MAIL_CHUNK)
          await ipc('mail:attachPiece', { draftId: draft.id, upload, offset, data: await readBase64(file.slice(offset, offset + MAIL_CHUNK)) })
        return ipc('mail:attach', { draftId: draft.id, filename: file.name, ...(file.type ? { contentType: file.type } : {}), data: await readBase64(file.slice(offset)), ...(upload ? { upload } : {}) })
      })
    }
  }

  const removeAttachment = (id: string) => {
    const kept = attachments.filter((a) => a.id !== id)
    setAttachments(kept)
    change({ attachments: kept.map((a) => a.id) })
  }

  const accepts = (e: DragEvent) => Array.from(e.dataTransfer.types).some((t) => t === 'Files' || t === DRAG_FILES || t === TAB_MIME)

  const drop = (e: DragEvent) => {
    e.preventDefault()
    setOver(false)
    const own = e.dataTransfer.getData(DRAG_FILES)
    if (own) {
      let paths: unknown = []
      try {
        paths = JSON.parse(own)
      } catch {
        // not ours after all
      }
      if (Array.isArray(paths)) void (async () => {
        for (const path of paths) if (typeof path === 'string') await attachPath(path)
      })()
      return
    }
    const dragged = draggedTab(e)
    if (dragged) {
      const tab = useEditor.getState().tabs.find((t) => t.id === dragged.id)
      const root = tab && useProjects.getState().projects.find((p) => p.id === tab.projectId)?.path
      if (tab && root) void attachPath(`${root}/${tab.path}`)
      return
    }
    void addFiles(Array.from(e.dataTransfer.files))
  }

  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      void send()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      void close()
    }
  }

  const fieldOf = (key: Field, label: string, autoFocus?: boolean) => (
    <AddressField
      label={label}
      chips={chips[key]}
      text={typed[key]}
      autoFocus={autoFocus}
      onChips={(list) => setField(key, list)}
      onText={(value) => setTyped((s) => ({ ...s, [key]: value }))}
    />
  )

  const from = accounts.find((a) => a.id === accountId)
  return (
    <section
      aria-label={c.titles[draft.kind]}
      onKeyDown={keys}
      onDragOver={(e) => {
        if (!accepts(e)) return
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false)
      }}
      onDrop={drop}
      className="relative flex min-h-0 flex-1 flex-col"
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-hud/40 px-3">
        <h2 className="min-w-0 flex-1 truncate font-sans text-[13px] font-semibold text-text-primary">{subject.trim() || c.titles[draft.kind]}</h2>
        <button type="button" aria-label={c.close} title={`${c.close} (Esc)`} onClick={() => void close()} className={tool}>
          <X size={15} />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4">
        {accounts.length > 1 && (
          <label className="flex items-center gap-2 border-b border-hud/30 py-1.5">
            <span className="w-20 shrink-0 font-sans text-[12px] text-text-muted">{c.from}</span>
            <select
              aria-label={c.from}
              value={accountId}
              onChange={(e) => {
                setAccountId(e.target.value)
                change({ accountId: e.target.value })
              }}
              className="min-w-0 flex-1 bg-transparent font-sans text-[12.5px] text-text-primary outline-hidden"
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name && a.name !== a.email ? `${a.name} <${a.email}>` : a.email}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="relative">
          {fieldOf('to', c.to, draft.kind === 'new' || draft.kind === 'forward')}
          {!showCc && (
            <button type="button" onClick={() => setShowCc(true)} className="absolute right-0 top-2 font-sans text-[11.5px] text-text-muted hover:text-text-primary">
              {c.showCc}
            </button>
          )}
        </div>
        {showCc && fieldOf('cc', c.cc)}
        {showCc && fieldOf('bcc', c.bcc)}
        <label className="flex items-center gap-2 border-b border-hud/30 py-1.5">
          <span className="w-20 shrink-0 font-sans text-[12px] text-text-muted">{c.subject}</span>
          <input
            aria-label={c.subject}
            value={subject}
            onChange={(e) => {
              setSubject(e.target.value)
              change({ subject: e.target.value })
            }}
            className="min-w-0 flex-1 bg-transparent py-0.5 font-sans text-[12.5px] text-text-primary outline-hidden"
          />
        </label>
        <textarea
          ref={body}
          aria-label={c.text}
          autoFocus={draft.kind === 'reply' || draft.kind === 'replyAll'}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            change({ text: e.target.value })
          }}
          className={cn(field, 'mt-3 min-h-[160px] resize-none border-transparent bg-transparent px-0 leading-relaxed focus:border-transparent')}
        />
        <p className="font-sans text-[11px] text-text-muted">{c.markdown}</p>
        {quote && (
          <div className="mt-3 rounded-md border border-hud/40">
            <div className="flex items-center gap-1 pr-1">
              <button
                type="button"
                aria-expanded={quoteOpen}
                onClick={() => setQuoteOpen((o) => !o)}
                className="flex min-w-0 flex-1 items-center gap-1 px-2 py-1.5 text-left font-sans text-[12px] text-text-muted hover:text-text-primary"
              >
                {quoteOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                {c.quote}
              </button>
              <button
                type="button"
                aria-label={c.removeQuote}
                title={c.removeQuote}
                onClick={() => {
                  setQuote(undefined)
                  change({ quote: null })
                }}
                className={cn(tool, 'h-6 w-6')}
              >
                <X size={12} />
              </button>
            </div>
            {quoteOpen && (
              <div className="flex flex-col gap-1 border-t border-hud/40 px-3 py-2 font-sans text-[12px] leading-relaxed text-text-muted">
                <p className="whitespace-pre-wrap">{quote.header}</p>
                <blockquote className="whitespace-pre-wrap break-words border-l-2 border-hud/60 pl-2">{quote.text}</blockquote>
              </div>
            )}
          </div>
        )}
        {attachments.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2" aria-label={m.attachments(attachments.length)}>
            {attachments.map((a) => (
              <div key={a.id} className="flex items-center gap-1 rounded-md border border-hud/50 bg-surface/60 py-1 pl-2.5 pr-1 font-sans text-[12px] text-text-secondary">
                <Paperclip size={11} className="shrink-0 text-text-muted" />
                <span className="max-w-[220px] truncate" title={a.filename}>
                  {a.filename}
                </span>
                <span className="text-[11px] text-text-muted">{fileSize(a.size)}</span>
                <button type="button" aria-label={c.removeAttachment(a.filename)} title={c.removeAttachment(a.filename)} onClick={() => removeAttachment(a.id)} className={cn(tool, 'h-6 w-6')}>
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      {error && (
        <p role="alert" className="border-t border-hud/40 px-4 py-1.5 font-sans text-[12px] leading-snug text-danger">
          {error}
        </p>
      )}
      <div className="flex shrink-0 items-center gap-2 border-t border-hud/40 px-3 py-2">
        <button type="button" onClick={() => void send()} disabled={busy || attaching > 0} title={`${c.send} (⌘⏎)`} className={primary}>
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />} {c.send}
        </button>
        <button type="button" onClick={() => picker.current?.click()} className={quiet}>
          <Paperclip size={12} /> {c.attach}
        </button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          data-testid="mail-attach"
          onChange={(e) => {
            void addFiles(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
        {attaching > 0 && (
          <span className="flex items-center gap-1 font-sans text-[11.5px] text-text-muted">
            <Loader2 size={12} className="animate-spin" /> {c.attaching}
          </span>
        )}
        <span aria-live="polite" className="min-w-0 flex-1 truncate text-right font-sans text-[11px] text-text-muted">
          {saving === 'saving' ? c.saving : saving === 'saved' ? c.saved : from ? from.email : ''}
        </span>
        <button type="button" aria-label={c.discard} title={c.discard} onClick={() => void discard()} className={cn(tool, 'hover:text-danger')}>
          <Trash2 size={14} />
        </button>
      </div>
      {over && (
        <div className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-lg border-2 border-dashed border-cyan/60 bg-cyan/5 font-sans text-[13px] text-cyan">
          {c.drop}
        </div>
      )}
    </section>
  )
}
