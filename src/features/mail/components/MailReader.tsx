import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Archive, Download, ExternalLink, FolderInput, Flag, Forward, ImageOff, Mail, MailOpen, Paperclip, Pencil, Reply, ReplyAll, ShieldAlert, Trash2 } from 'lucide-react'
import { ipc, isDesktop } from '@shared/ipc/client'
import type { MailAddress, MailEnvelope, MailMessage } from '@shared/types/mail'
import type { ModuleId } from '@/types'
import { cn } from '@/lib/cn'
import { intlLocale, useT } from '@/lib/i18n'
import { useBrowser } from '@/features/browser/store'
import { downloadAttachment } from '../download'
import { mailError, useMail } from '../store'
import { MailAssist } from './MailAssist'

const tool =
  'flex h-7 w-7 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-elevated/60 hover:text-text-primary disabled:opacity-40 disabled:hover:bg-transparent'

/** A link from a mail: the web in Mindeck's browser; anything else stays where it is. */
export function openLink(href: string): void {
  if (/^https?:\/\//i.test(href)) void useBrowser.getState().show(href)
}

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?]/g

/** A text mail: its links clickable, its lines as they are. */
export function LinkedText({ text }: { text: string }) {
  const parts: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(URL_PATTERN)) {
    const at = match.index
    parts.push(text.slice(last, at))
    parts.push(
      <a key={at} href={match[0]} onClick={(e) => (e.preventDefault(), openLink(match[0]))} className="text-cyan underline-offset-2 hover:underline">
        {match[0]}
      </a>
    )
    last = at + match[0].length
  }
  parts.push(text.slice(last))
  return <div className="whitespace-pre-wrap break-words font-sans text-[13px] leading-relaxed text-text-primary">{parts}</div>
}

/** The core's safe HTML on a white page of its own, as tall as it is; links open in Mindeck's browser. */
export function MailFrame({ html }: { html: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(120)
  useEffect(() => {
    const el = frame.current!
    let observer: ResizeObserver | undefined
    const ready = () => {
      const doc = el.contentDocument
      if (!doc?.body) return
      const fit = () => setHeight(Math.max(60, doc.documentElement.scrollHeight))
      fit()
      observer?.disconnect()
      observer = new ResizeObserver(fit)
      observer.observe(doc.body)
      doc.addEventListener('click', (e) => {
        const a = (e.target as Element | null)?.closest?.('a')
        if (!a) return
        e.preventDefault()
        openLink(a.getAttribute('href') ?? '')
      })
    }
    el.addEventListener('load', ready)
    return () => {
      el.removeEventListener('load', ready)
      observer?.disconnect()
    }
  }, [html])
  const doc = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#fff;color:#111}body{padding:16px;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}</style></head><body>${html}</body></html>`
  // No scripts ever (no allow-scripts); same origin only so Mindeck can size it and catch its links.
  return <iframe ref={frame} title="mail" sandbox="allow-same-origin" srcDoc={doc} style={{ height }} className="w-full rounded-md border-0 bg-white" />
}

function who(a?: MailAddress): string {
  return a ? a.name || a.address : ''
}

function people(list: MailAddress[]): string {
  return list.map(who).join(', ')
}

function longDate(ms: number): string {
  return new Date(ms).toLocaleString(intlLocale(), { dateStyle: 'medium', timeStyle: 'short' })
}

/** One message of the conversation: its head, then — open — its text, images and attachments. */
function MessageCard({ env, open, onToggle }: { env: MailEnvelope; open: boolean; onToggle: () => void }) {
  const m = useT().mail
  const [message, setMessage] = useState<MailMessage>()
  const [error, setError] = useState<string>()
  const [images, setImages] = useState(false)
  const [note, setNote] = useState<string>()

  useEffect(() => {
    if (!open) return
    let live = true
    setError(undefined)
    ipc('mail:message', { id: env.id, images }).then(
      (msg) => live && setMessage(msg),
      (err) => live && setError(mailError(err))
    )
    return () => {
      live = false
    }
  }, [open, env.id, images])

  // In the web UI (a paired device) an attachment comes down to this browser; the desktop saves or opens it on the Mac.
  const desktop = isDesktop()
  const attachment = async (part: string, action: 'open' | 'save' | 'project') => {
    try {
      if (!desktop) return setNote(m.downloaded(await downloadAttachment(env.id, part)))
      const path = await ipc('mail:attachment', { id: env.id, part, action })
      if (action !== 'open') setNote((action === 'save' ? m.saved : m.savedToProject)(path.replace(/^.*[\\/]/, '')))
    } catch (err) {
      setNote(mailError(err))
    }
  }

  const files = message?.attachments.filter((a) => !a.inline) ?? []
  return (
    <article className="rounded-lg border border-hud/40 bg-surface/40">
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-start gap-3 px-4 py-3 text-left">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-cyan/15 font-sans text-[13px] font-semibold text-cyan">
          {(who(env.from)[0] ?? '?').toUpperCase()}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate font-sans text-[13px] font-semibold text-text-primary">{who(env.from) || m.noSender}</span>
            <span className="shrink-0 font-sans text-[11.5px] text-text-muted">{longDate(env.date)}</span>
          </span>
          {open ? (
            <span className="truncate font-sans text-[11.5px] text-text-muted">
              {m.to}: {people(env.to)}
              {env.cc.length > 0 && ` · ${m.cc}: ${people(env.cc)}`}
            </span>
          ) : (
            <span className="truncate font-sans text-[12px] text-text-muted">{env.preview}</span>
          )}
        </span>
      </button>
      {open && (
        <div className="flex flex-col gap-3 px-4 pb-4">
          {error && <p className="font-sans text-[12px] text-danger">{error}</p>}
          {!message && !error && <div className="h-24 animate-pulse rounded-md bg-elevated/40" />}
          {message?.tooLarge && <p className="font-sans text-[12.5px] text-text-muted">{m.tooLarge}</p>}
          {message?.images === 'blocked' && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-hud/40 bg-elevated/30 px-3 py-1.5 font-sans text-[12px] text-text-secondary">
              <ImageOff size={13} className="shrink-0 text-text-muted" />
              <span className="min-w-0 flex-1">{m.images}</span>
              <button type="button" onClick={() => setImages(true)} className="text-cyan hover:underline">
                {m.showImages}
              </button>
              {message.from && (
                <button
                  type="button"
                  onClick={() => void ipc('mail:allowImages', { address: message.from!.address }).then(() => setImages(true), () => {})}
                  className="text-text-muted hover:text-text-primary hover:underline"
                >
                  {m.alwaysImages}
                </button>
              )}
            </div>
          )}
          {message && !message.tooLarge && (message.html ? <MailFrame html={message.html} /> : <LinkedText text={message.text} />)}
          {files.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="flex items-center gap-1.5 font-sans text-[11.5px] text-text-muted">
                <Paperclip size={12} /> {m.attachments(files.length)}
              </span>
              <div className="flex flex-wrap gap-2">
                {files.map((a) => (
                  <div key={a.part} className="flex items-center gap-1 rounded-md border border-hud/50 bg-surface/60 py-1 pl-2.5 pr-1 font-sans text-[12px] text-text-secondary">
                    <span className="max-w-[220px] truncate" title={a.filename}>
                      {a.filename}
                    </span>
                    <span className="text-[11px] text-text-muted">{Math.max(1, Math.round(a.size / 1024))} KB</span>
                    {desktop && (
                      <button type="button" aria-label={`${m.open} ${a.filename}`} title={m.open} onClick={() => void attachment(a.part, 'open')} className={cn(tool, 'h-6 w-6')}>
                        <ExternalLink size={12} />
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={`${desktop ? m.save : m.download} ${a.filename}`}
                      title={desktop ? m.save : m.download}
                      onClick={() => void attachment(a.part, 'save')}
                      className={cn(tool, 'h-6 w-6')}
                    >
                      <Download size={12} />
                    </button>
                    {desktop && (
                      <button type="button" aria-label={`${m.toProject} ${a.filename}`} title={m.toProject} onClick={() => void attachment(a.part, 'project')} className={cn(tool, 'h-6 w-6')}>
                        <FolderInput size={12} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {note && <p className="font-sans text-[11.5px] text-text-muted">{note}</p>}
            </div>
          )}
          {message?.unsubscribe && (
            <button type="button" onClick={() => openLink(message.unsubscribe!)} className="self-start font-sans text-[11.5px] text-text-muted hover:text-text-primary hover:underline">
              {m.unsubscribe}
            </button>
          )}
        </div>
      )}
    </article>
  )
}

/**
 * The selected message with its conversation (oldest first, the newest and the unread
 * open): opened, it counts as read. The toolbar acts on the selected message.
 */
export function MailReader({ id, onNavigate }: { id: string; onNavigate?: (module: ModuleId) => void }) {
  const t = useT()
  const m = t.mail
  const [thread, setThread] = useState<MailEnvelope[]>([])
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string>()
  const current = useMail((s) => [...s.items, ...(s.results ?? [])].find((e) => e.id === id))

  useEffect(() => {
    let live = true
    setError(undefined)
    const show = (list: MailEnvelope[]) => {
      if (!live) return
      setThread(list)
      setOpen(new Set([id, ...list.slice(-1).map((e) => e.id), ...list.filter((e) => !e.seen).map((e) => e.id)]))
      if (list.some((e) => e.id === id && !e.seen)) void useMail.getState().flag([id], { seen: true })
    }
    ipc('mail:thread', { id }).then(show, () =>
      // Not in the cache (a hit on the server): the message alone.
      ipc('mail:message', { id }).then(
        (msg) => show([msg]),
        (err) => live && setError(mailError(err))
      )
    )
    return () => {
      live = false
    }
  }, [id])

  const deleting = useMail((s) => s.deleting === id)
  const target = current ?? thread.find((e) => e.id === id)
  const seen = target?.seen ?? true
  const flagged = target?.flagged ?? false
  const store = useMail.getState()
  const role = target ? store.folders[target.accountId]?.find((f) => f.path === target.folder)?.role : undefined
  const inJunk = role === 'junk'
  const reply = (kind: 'reply' | 'replyAll' | 'forward') => void store.write({ reply: { id, kind } })

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-0.5 border-b border-hud/40 px-2">
        {role === 'drafts' && (
          <button type="button" aria-label={m.editDraft} title={m.editDraft} onClick={() => void store.write({ draft: id })} className={tool}>
            <Pencil size={15} />
          </button>
        )}
        <button type="button" aria-label={m.reply} title={`${m.reply} (R)`} onClick={() => reply('reply')} className={tool}>
          <Reply size={15} />
        </button>
        <button type="button" aria-label={m.replyAll} title={`${m.replyAll} (A)`} onClick={() => reply('replyAll')} className={tool}>
          <ReplyAll size={15} />
        </button>
        <button type="button" aria-label={m.forward} title={`${m.forward} (F)`} onClick={() => reply('forward')} className={tool}>
          <Forward size={15} />
        </button>
        <span className="mx-1 h-4 w-px bg-hud/50" />
        <button type="button" aria-label={m.archive} title={`${m.archive} (E)`} onClick={() => void store.move([id], 'archive')} className={tool}>
          <Archive size={15} />
        </button>
        <button type="button" aria-label={role === 'trash' ? m.deleteForever : m.trash} title={`${role === 'trash' ? m.deleteForever : m.trash} (⌫)`} onClick={() => (role === 'trash' ? useMail.setState({ deleting: id }) : void store.move([id], 'trash'))} className={tool}>
          <Trash2 size={15} />
        </button>
        <button type="button" aria-label={inJunk ? m.notJunk : m.junk} title={inJunk ? m.notJunk : m.junk} onClick={() => void store.move([id], inJunk ? 'inbox' : 'junk')} className={tool}>
          <ShieldAlert size={15} />
        </button>
        <span className="mx-1 h-4 w-px bg-hud/50" />
        <button type="button" aria-label={seen ? m.markUnread : m.markRead} title={`${seen ? m.markUnread : m.markRead} (U)`} onClick={() => void store.flag([id], { seen: !seen })} className={tool}>
          {seen ? <Mail size={15} /> : <MailOpen size={15} />}
        </button>
        <button type="button" aria-label={flagged ? m.unflag : m.flag} title={flagged ? m.unflag : m.flag} onClick={() => void store.flag([id], { flagged: !flagged })} className={cn(tool, flagged && 'text-amber')}>
          <Flag size={15} />
        </button>
      </div>
      {target && role !== 'drafts' && <MailAssist env={target} onNavigate={onNavigate} />}
      {deleting && (
        <div role="alertdialog" aria-label={m.deleteForever} className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-hud/40 px-4 py-2 font-sans text-[12.5px] text-text-primary">
          <span className="min-w-0 flex-1">{m.deleteForeverSure}</span>
          <button type="button" onClick={() => useMail.setState({ deleting: undefined })} className="text-text-secondary hover:text-text-primary">
            {t.common.cancel}
          </button>
          <button type="button" autoFocus onClick={() => void store.remove(id)} className="font-semibold text-danger hover:underline">
            {m.deleteForever}
          </button>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        {error && <p className="font-sans text-[12.5px] text-danger">{error}</p>}
        {thread[0] && (
          <header className="flex items-baseline gap-2 px-1">
            <h2 className="min-w-0 flex-1 font-sans text-[17px] font-semibold leading-snug text-text-primary">{thread[thread.length - 1].subject || m.noSubject}</h2>
            {thread.length > 1 && <span className="shrink-0 font-sans text-[11.5px] text-text-muted">{m.conversation(thread.length)}</span>}
          </header>
        )}
        {thread.map((env) => (
          <MessageCard
            key={env.id}
            env={env}
            open={open.has(env.id)}
            onToggle={() =>
              setOpen((s) => {
                const next = new Set(s)
                if (next.has(env.id)) next.delete(env.id)
                else next.add(env.id)
                return next
              })
            }
          />
        ))}
      </div>
    </div>
  )
}
