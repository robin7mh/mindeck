import { useEffect, useState } from 'react'
import { AlertTriangle, Check, Loader2, X } from 'lucide-react'
import type { MailOutgoing } from '@shared/types/mail'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'
import { useMail } from '../store'

/** How long "Sent" stays. */
const SENT_MS = 3000

/** One mail on its way: undo while it waits (counted by its own timer, never by a clock), then sent — or not, and why. */
function Toast({ out }: { out: MailOutgoing }) {
  const m = useT().mail
  const o = m.outbox
  const waiting = out.state === 'waiting' && !out.error
  const [left, setLeft] = useState(Math.ceil((out.undoMs ?? 0) / 1000))

  useEffect(() => {
    if (!waiting) return
    setLeft(Math.ceil((out.undoMs ?? 0) / 1000))
    const timer = window.setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000)
    return () => window.clearInterval(timer)
  }, [waiting, out.undoMs])

  // Sent to all: gone by itself. Somebody didn't get it: the user has to see that.
  const refused = out.refused?.join(', ')
  useEffect(() => {
    if (out.state !== 'sent' || refused) return
    const timer = window.setTimeout(() => useMail.getState().dismiss(out.id), SENT_MS)
    return () => window.clearTimeout(timer)
  }, [out.state, out.id, refused])

  const subject = out.subject || m.noSubject
  const why = refused ? o.refused(refused) : (out.error && m.errors[out.error]) || out.message
  const store = useMail.getState()
  return (
    <div role="status" className="pointer-events-auto flex max-w-[520px] items-center gap-2 rounded-lg border border-hud/60 bg-elevated px-3 py-2 font-sans text-[12.5px] text-text-primary shadow-lg">
      {out.state === 'failed' || refused ? (
        <AlertTriangle size={14} className={cn('shrink-0', refused ? 'text-amber' : 'text-danger')} />
      ) : out.state === 'sent' ? (
        <Check size={14} className="shrink-0 text-green" />
      ) : (
        <Loader2 size={14} className="shrink-0 animate-spin text-text-muted" />
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">
          {out.state === 'failed' ? o.failed : out.state === 'sent' ? o.sent : waiting && left > 0 ? o.waiting(left) : o.sending}
          <span className="text-text-muted"> · {subject}</span>
        </span>
        {why && (
          <span className={out.state === 'failed' ? 'text-[11.5px] text-danger' : 'text-[11.5px] text-text-muted'}>
            {why}
            {out.state === 'failed' && out.error && m.errors[out.error] && out.message && <span className="text-text-muted"> ({out.message})</span>}
          </span>
        )}
      </span>
      {waiting && left > 0 && (
        <button type="button" onClick={() => void store.undo(out.id)} className="shrink-0 font-semibold text-cyan hover:underline">
          {o.undo}
        </button>
      )}
      {out.state === 'failed' && (
        <button type="button" onClick={() => void store.reopen(out.id)} className="shrink-0 font-semibold text-cyan hover:underline">
          {o.open}
        </button>
      )}
      {(out.state === 'failed' || out.state === 'sent' || !!out.error) && (
        <button type="button" aria-label={o.dismiss} title={o.dismiss} onClick={() => store.dismiss(out.id)} className="shrink-0 rounded-md p-1 text-text-muted hover:text-text-primary">
          <X size={12} />
        </button>
      )}
    </div>
  )
}

/** Mail on its way, at the bottom of the Mail module — above the composer's buttons, never on them. */
export function Outbox() {
  const outgoing = useMail((s) => s.outgoing)
  if (!outgoing.length) return null
  return (
    <div aria-live="polite" className="pointer-events-none absolute bottom-16 left-1/2 z-20 flex -translate-x-1/2 flex-col items-center gap-2">
      {outgoing.map((out) => (
        <Toast key={out.id} out={out} />
      ))}
    </div>
  )
}
