import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Bot, Loader2, NotebookPen, PenLine, Sparkles, X, type LucideIcon } from 'lucide-react'
import { ipc } from '@shared/ipc/client'
import type { MailEnvelope, MailRule } from '@shared/types/mail'
import type { ModuleId } from '@/types'
import { Markdown } from '@/components/ui/Markdown'
import { Select } from '@/components/ui/Select'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'
import { useAgents } from '@/features/agents/sessions'
import { useMemory } from '@/features/memory/store'
import { useProjects } from '@/features/projects/store'
import { mailError, useMail } from '../store'

const action =
  'flex h-7 items-center gap-1.5 rounded-md px-2 font-sans text-[12px] text-text-secondary transition-colors hover:bg-elevated/60 hover:text-text-primary disabled:opacity-40'

/** Mailboxes anyone can have: there a rule holds for the address, elsewhere for the whole company. */
const PUBLIC = /^(gmail|googlemail|outlook|hotmail|live|msn|icloud|me|mac|yahoo|web|gmx|t-online|freenet|posteo|mailbox|proton|protonmail|aol)\.[a-z.]+$/

/** What a rule made from this sender holds for. */
export function ruleKey(address: string): string {
  const key = address.toLowerCase()
  const domain = key.slice(key.lastIndexOf('@') + 1)
  return PUBLIC.test(domain) ? key : `@${domain}`
}

/** The rule that counts for a sender: the address's own, else its domain's (as the core decides). */
export function ruleFor(rules: MailRule[], address?: string): MailRule | undefined {
  const key = address?.toLowerCase()
  return key ? (rules.find((r) => r.from === key) ?? rules.find((r) => r.from === key.slice(key.lastIndexOf('@')))) : undefined
}

/**
 * What Mindeck does with a mail beyond mail: the conversation in short, a first version of
 * the reply, a note in memory, an order to a coding agent — and whose project it is.
 * Nothing goes to an AI before the user clicks.
 */
export function MailAssist({ env, onNavigate }: { env: MailEnvelope; onNavigate?: (module: ModuleId) => void }) {
  const t = useT()
  const a = t.mail.assist
  const [busy, setBusy] = useState<'summary' | 'reply' | 'note' | 'agent'>()
  const [summary, setSummary] = useState<string>()
  const [error, setError] = useState<string>()
  const [note, setNote] = useState<string>()
  /** The reply's wish being typed (undefined: closed). */
  const [wish, setWish] = useState<string>()
  const [rules, setRules] = useState<MailRule[]>([])
  const projects = useProjects((s) => s.projects)
  const id = env.id
  // Gone from the screen while the model works: it stops.
  const working = useRef(false)

  // Mail may be the first module opened: nobody has asked for the projects yet.
  useEffect(() => {
    if (!useProjects.getState().projects.length) void useProjects.getState().load()
  }, [])

  useEffect(() => {
    void ipc('mail:rules').then((list) => setRules(list ?? []), () => {})
    return () => {
      if (working.current) void ipc('mail:cancelAssist', { id }).catch(() => {})
    }
  }, [id])

  const run = async (what: NonNullable<typeof busy>, fn: () => Promise<void>): Promise<void> => {
    setBusy(what)
    setError(undefined)
    working.current = what === 'summary' || what === 'reply'
    try {
      await fn()
    } catch (err) {
      if ((err as { code?: string }).code !== 'cancelled') setError(mailError(err))
    }
    working.current = false
    setBusy(undefined)
  }

  const reply = (e: FormEvent) => {
    e.preventDefault()
    void run('reply', async () => {
      const draft = await ipc('mail:draftReply', { id, ...(wish?.trim() ? { wish: wish.trim() } : {}) })
      setWish(undefined)
      // Another mail opened meanwhile: the draft waits in Drafts, nothing jumps.
      const now = useMail.getState()
      if (now.selected === id && !now.compose) useMail.setState({ compose: draft, setup: undefined })
    })
  }

  const rule = ruleFor(rules, env.from?.address)
  const projectId = projects.some((p) => p.id === rule?.projectId) ? rule!.projectId : ''
  const assign = (value: string) => {
    const from = rule?.from ?? ruleKey(env.from!.address)
    void ipc('mail:setRule', { from, projectId: value || null }).then(setRules, (err) => setError(mailError(err)))
  }

  /** The mail as an order: the user reads and changes it in the dialog before an agent gets it. */
  const toAgent = () =>
    void run('agent', async () => {
      const { text } = await ipc('mail:message', { id })
      useAgents.getState().openDialog(a.agentPrompt(env.from?.name || env.from?.address || t.mail.noSender, env.subject, text.trim().replace(/<(\/?mail)/gi, '&lt;$1')), projectId || undefined)
      onNavigate?.('agents')
    })

  const button = (what: NonNullable<typeof busy>, Icon: LucideIcon, label: string, onClick: () => void): ReactNode => (
    <button type="button" disabled={!!busy} aria-label={label} title={label} onClick={onClick} className={action}>
      {busy === what ? <Loader2 size={13} className="animate-spin text-cyan" /> : <Icon size={13} className="text-cyan" />}
      <span className="pane-max-md:hidden">{label}</span>
    </button>
  )

  return (
    <div className="flex shrink-0 flex-col border-b border-hud/40">
      <div className="flex min-h-9 flex-wrap items-center gap-0.5 px-2 py-1">
        {button('summary', Sparkles, a.summary, () => void run('summary', async () => setSummary(await ipc('mail:summary', { id }))))}
        {button('reply', PenLine, a.reply, () => setWish((w) => (w === undefined ? '' : undefined)))}
        {button('note', NotebookPen, a.note, () => void run('note', async () => setNote((await ipc('mail:note', { id })).path)))}
        {onNavigate && button('agent', Bot, a.agent, toAgent)}
        {env.from && projects.length > 0 && (
          <Select
            variant="quiet"
            label={a.project}
            className="ml-auto"
            value={projectId}
            options={[{ value: '', label: a.noProject }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
            onChange={assign}
          />
        )}
      </div>
      {wish !== undefined && (
        <form onSubmit={reply} className="flex items-center gap-2 px-3 pb-2">
          <input
            autoFocus
            value={wish}
            maxLength={2000}
            disabled={!!busy}
            aria-label={a.wish}
            placeholder={a.wish}
            onChange={(e) => setWish(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setWish(undefined)
              // The reader's own keys (R, E, …) stay out of the field.
              e.stopPropagation()
            }}
            className="h-8 min-w-0 flex-1 rounded-md border border-hud/50 bg-surface/60 px-2.5 font-sans text-[12.5px] text-text-primary outline-none placeholder:text-text-muted focus:border-cyan/60"
          />
          <button type="submit" disabled={!!busy} className={cn(action, 'text-cyan')}>
            {a.write}
          </button>
        </form>
      )}
      {(busy === 'summary' || busy === 'reply') && (
        <p role="status" className="flex items-center gap-2 px-4 pb-2 font-sans text-[12px] text-text-muted">
          {a.working}
          <button type="button" onClick={() => void ipc('mail:cancelAssist', { id }).catch(() => {})} className="text-cyan hover:underline">
            {t.common.cancel}
          </button>
        </p>
      )}
      {error && (
        <p role="alert" className="px-4 pb-2 font-sans text-[12px] text-danger">
          {error}
        </p>
      )}
      {note && (
        <p role="status" className="flex flex-wrap items-center gap-2 px-4 pb-2 font-sans text-[12px] text-text-muted">
          {a.noted}
          {onNavigate && (
            <button type="button" onClick={() => (void useMemory.getState().open(note), onNavigate('memory'))} className="text-cyan hover:underline">
              {a.openNote}
            </button>
          )}
        </p>
      )}
      {summary && (
        <section aria-label={a.summary} className="mx-3 mb-2 max-h-72 overflow-y-auto rounded-md border border-hud/40 bg-elevated/30 px-3 py-2">
          <div className="flex items-start gap-2">
            <Markdown text={summary} className="min-w-0 flex-1 font-sans text-[12.5px] text-text-primary" />
            <button type="button" aria-label={t.common.close} onClick={() => setSummary(undefined)} className="shrink-0 text-text-muted hover:text-text-primary">
              <X size={13} />
            </button>
          </div>
        </section>
      )}
    </div>
  )
}
