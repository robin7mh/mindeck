import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react'
import {
  AlertTriangle,
  Archive,
  ChevronRight,
  Flag,
  FileText,
  Folder,
  Inbox,
  Loader2,
  Mail,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings2,
  ShieldAlert,
  SquarePen,
  Trash2,
  type LucideIcon
} from 'lucide-react'
import { ipc } from '@shared/ipc/client'
import type { MailAccount, MailEnvelope, MailFolderRole } from '@shared/types/mail'
import { Panel } from '@/components/ui/Panel'
import { cn } from '@/lib/cn'
import { intlLocale, useT } from '@/lib/i18n'
import { relativeTime } from '@/features/agents/format'
import { ALL_INBOXES, sameBox, useMail, type Mailbox } from '../store'
import { AccountSetup, primary, quiet } from './AccountSetup'
import { MailCompose } from './MailCompose'
import { MailReader } from './MailReader'
import { Outbox } from './Outbox'

const ROLE_ICONS: Record<MailFolderRole, LucideIcon> = {
  inbox: Inbox,
  sent: Send,
  drafts: FileText,
  archive: Archive,
  trash: Trash2,
  junk: ShieldAlert,
  all: Archive,
  flagged: Flag
}

/** Each account its color: in All Inboxes a message shows whose it is. */
const ACCOUNT_COLORS = ['bg-cyan', 'bg-purple', 'bg-amber', 'bg-green', 'bg-danger']

export function accountColor(accounts: MailAccount[], id: string): string {
  return ACCOUNT_COLORS[Math.max(0, accounts.findIndex((a) => a.id === id)) % ACCOUNT_COLORS.length]
}

/** Today the time, yesterday "Yesterday", this week the day, else the date — as Apple Mail lists it. */
export function listDate(ms: number, now: number = Date.now()): string {
  const locale = intlLocale()
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0)
  const days = Math.round((day(now) - day(ms)) / 86_400_000)
  if (days <= 0) return new Date(ms).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  if (days === 1) {
    const text = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-1, 'day')
    return text[0].toUpperCase() + text.slice(1)
  }
  if (days < 7) return new Date(ms).toLocaleDateString(locale, { weekday: 'long' })
  return new Date(ms).toLocaleDateString(locale, { day: '2-digit', month: '2-digit', year: '2-digit' })
}

function StatusLine({ account }: { account: MailAccount }) {
  const m = useT().mail
  const { status } = account
  if (status.state === 'online' && !status.error) return null
  const bad = status.state === 'error'
  return (
    <div className={cn('flex flex-col gap-1 px-2 pb-1 font-sans text-[11px] leading-snug', bad ? 'text-danger' : 'text-text-muted')}>
      <span className="flex items-center gap-1">
        {status.state === 'connecting' ? <Loader2 size={11} className="animate-spin" /> : <AlertTriangle size={11} />}
        {status.error && status.state !== 'connecting' ? (m.errors[status.error] ?? m.status[status.state]) : m.status[status.state]}
      </span>
      {bad && account.hint && <span className="text-text-muted">{m.hints[account.hint]}</span>}
      {status.error === 'mail-signin' && (
        <button type="button" onClick={() => useMail.setState({ setup: account.id, compose: undefined })} className="self-start font-semibold text-cyan hover:underline">
          {m.setup.again}
        </button>
      )}
      {status.state !== 'connecting' && status.error !== 'mail-signin' && (
        <button type="button" onClick={() => void ipc('mail:sync', { accountId: account.id }).catch(() => {})} className="self-start text-cyan hover:underline">
          {m.retry}
        </button>
      )}
    </div>
  )
}

function BoxButton({ box, icon: Icon, label, count, depth = 0 }: { box: Mailbox; icon: LucideIcon; label: string; count?: number; depth?: number }) {
  const current = useMail((s) => sameBox(s.box, box) && !s.setup)
  return (
    <button
      type="button"
      aria-current={current ? 'page' : undefined}
      onClick={() => useMail.getState().choose(box)}
      style={{ paddingLeft: 8 + depth * 12 }}
      className={cn(
        'flex items-center gap-2 rounded-md py-1.5 pr-2 font-sans text-[12.5px] transition-colors',
        current ? 'bg-cyan/10 text-cyan' : 'text-text-secondary hover:bg-elevated/40 hover:text-text-primary'
      )}
    >
      <Icon size={14} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {!!count && <span className="font-mono text-[11px] text-text-muted">{count}</span>}
    </button>
  )
}

/** The mailboxes: All Inboxes, then each account — folding open to its folders (special ones first) — and how it is doing. */
function Sidebar() {
  const m = useT().mail
  const accounts = useMail((s) => s.accounts)
  const folders = useMail((s) => s.folders)
  const unfolded = useMail((s) => s.unfolded)
  const unreadOf = (id: string) => folders[id]?.find((f) => f.role === 'inbox')?.unread ?? 0
  const unreadInboxes = accounts.reduce((n, a) => n + unreadOf(a.id), 0)
  return (
    <nav aria-label={m.accounts} className="flex w-52 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-hud/40 p-2">
      {accounts.length > 1 && <BoxButton box={ALL_INBOXES} icon={Inbox} label={m.allInboxes} count={unreadInboxes} />}
      {accounts.map((account, at) => {
        // Until folded by hand: the first account open, the others closed.
        const open = unfolded[account.id] ?? at === 0
        const unread = unreadOf(account.id)
        return (
          <section key={account.id} className="mt-2 flex flex-col gap-0.5">
            <div className="group flex items-center gap-1.5 px-2 pb-0.5">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => useMail.setState((s) => ({ unfolded: { ...s.unfolded, [account.id]: !open } }))}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-text-muted transition-colors hover:text-text-primary"
              >
                <span className={cn('h-2 w-2 shrink-0 rounded-full', accountColor(accounts, account.id))} />
                <span className="min-w-0 flex-1 truncate font-sans text-[10.5px] font-semibold uppercase tracking-wide" title={account.email}>
                  {account.email}
                </span>
                {!open && unread > 0 && <span className="font-mono text-[11px]">{unread}</span>}
                <ChevronRight size={12} className={cn('shrink-0 transition-transform', open && 'rotate-90')} />
              </button>
              <button
                type="button"
                aria-label={`${m.editAccount}: ${account.email}`}
                title={m.editAccount}
                onClick={() => useMail.setState({ setup: account.id, selected: undefined })}
                className="text-text-muted opacity-0 transition-opacity hover:text-text-primary focus:opacity-100 group-hover:opacity-100"
              >
                <Settings2 size={12} />
              </button>
            </div>
            <StatusLine account={account} />
            {open &&
              (folders[account.id] ?? []).map((f) => (
                <BoxButton
                  key={f.path}
                  box={{ accountId: account.id, folder: f.path }}
                  icon={f.role ? ROLE_ICONS[f.role] : Folder}
                  label={f.role ? m.roles[f.role] : f.name}
                  count={f.role === 'inbox' || f.role === 'junk' || !f.role ? f.unread : undefined}
                  depth={f.role ? 0 : f.depth}
                />
              ))}
          </section>
        )
      })}
      <button type="button" onClick={() => useMail.setState({ setup: 'new', selected: undefined })} className={cn(quiet, 'mt-3 justify-center')}>
        <Plus size={12} /> {m.addAccount}
      </button>
    </nav>
  )
}

function Row({ env, selected, showAccount }: { env: MailEnvelope; selected: boolean; showAccount: boolean }) {
  const m = useT().mail
  const accounts = useMail((s) => s.accounts)
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView?.({ block: 'nearest' })
  }, [selected])
  return (
    <button
      ref={ref}
      type="button"
      data-mail={env.id}
      aria-current={selected ? 'true' : undefined}
      onClick={() => useMail.getState().select(env.id)}
      className={cn('relative flex w-full flex-col gap-0.5 border-b border-hud/25 py-2 pl-5 pr-3 text-left transition-colors', selected ? 'bg-cyan/10' : 'hover:bg-elevated/30')}
    >
      {!env.seen && <span aria-label="unread" className="absolute left-1.5 top-3.5 h-2 w-2 rounded-full bg-cyan" />}
      {showAccount && <span className={cn('absolute bottom-2 left-2 top-2 w-0.5 rounded-full opacity-60', accountColor(accounts, env.accountId))} />}
      <span className="flex items-baseline gap-2">
        <span className={cn('min-w-0 flex-1 truncate font-sans text-[13px]', env.seen ? 'text-text-secondary' : 'font-semibold text-text-primary')}>
          {env.from?.name || env.from?.address || m.noSender}
        </span>
        {env.flagged && <Flag size={11} className="shrink-0 text-amber" />}
        {env.hasAttachments && <Paperclip size={11} className="shrink-0 text-text-muted" />}
        <span className="shrink-0 font-sans text-[11px] text-text-muted">{listDate(env.date)}</span>
      </span>
      <span className={cn('truncate font-sans text-[12.5px]', env.seen ? 'text-text-secondary' : 'text-text-primary')}>{env.subject || m.noSubject}</span>
      {env.preview && <span className="line-clamp-2 font-sans text-[12px] leading-snug text-text-muted">{env.preview}</span>}
    </button>
  )
}

/** The box's messages (or the search's hits): newest first, j/k to move, e archive, ⌫ delete, u read/unread, r/a/f reply, to all, forward. */
function MessageList({ focus }: { focus: RefObject<HTMLDivElement> }) {
  const m = useT().mail
  const { items, more, loading, selected, query, results, searching, box, accounts } = useMail()
  const list = results ?? items
  const search = useRef<HTMLInputElement>(null)
  const folder = useMail((s) => s.folders[box.accountId]?.find((f) => f.path === box.folder))
  const title = box.accountId === 'all' ? m.allInboxes : folder ? (folder.role ? m.roles[folder.role] : folder.name) : m.roles.inbox
  const synced = accounts.map((a) => a.status.syncedAt ?? 0).reduce((a, b) => Math.max(a, b), 0)

  const keys = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT' || e.metaKey || e.ctrlKey || e.altKey) return
    const at = list.findIndex((x) => x.id === selected)
    const store = useMail.getState()
    const step = (by: number) => {
      const next = list[Math.min(list.length - 1, Math.max(0, at + by))]
      if (next) store.select(next.id)
    }
    const act: Record<string, () => void> = {
      j: () => step(1),
      ArrowDown: () => step(1),
      k: () => step(-1),
      ArrowUp: () => step(-1),
      e: () => selected && void store.move([selected], 'archive'),
      Backspace: () => selected && store.trash(selected),
      Delete: () => selected && store.trash(selected),
      u: () => {
        const env = list[at]
        if (env) void store.flag([env.id], { seen: !env.seen })
      },
      r: () => selected && void store.write({ reply: { id: selected, kind: 'reply' } }),
      a: () => selected && void store.write({ reply: { id: selected, kind: 'replyAll' } }),
      f: () => selected && void store.write({ reply: { id: selected, kind: 'forward' } }),
      '/': () => search.current?.focus()
    }
    const run = act[e.key]
    if (!run) return
    e.preventDefault()
    run()
  }

  return (
    <div ref={focus} className="flex w-80 shrink-0 flex-col border-r border-hud/40 outline-hidden" tabIndex={-1} onKeyDown={keys} data-testid="mail-list">
      <div className="flex shrink-0 flex-col gap-2 border-b border-hud/40 px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-sans text-[13px] font-semibold text-text-primary">{title}</span>
          <button
            type="button"
            aria-label={m.newMail}
            title={`${m.newMail} (⌘N)`}
            onClick={() => void useMail.getState().write(newFrom(box))}
            className="flex h-6 w-6 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-elevated/60 hover:text-text-primary"
          >
            <SquarePen size={13} />
          </button>
          <button
            type="button"
            aria-label={m.refresh}
            title={synced ? `${m.refresh} · ${m.synced(relativeTime(new Date(synced).toISOString()))}` : m.refresh}
            onClick={() => void ipc('mail:sync', box.accountId === 'all' ? {} : { accountId: box.accountId, folder: box.folder }).catch(() => {})}
            className="flex h-6 w-6 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-elevated/60 hover:text-text-primary"
          >
            <RefreshCw size={13} className={cn(loading && 'animate-spin')} />
          </button>
        </div>
        <label className="flex items-center gap-1.5 rounded-md border border-hud/60 bg-surface/50 px-2 py-1 focus-within:border-cyan/50">
          <Search size={12} className="shrink-0 text-text-muted" />
          <input
            ref={search}
            aria-label={m.search}
            placeholder={m.search}
            value={query}
            onChange={(e) => void useMail.getState().search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') void useMail.getState().search('')
            }}
            className="min-w-0 flex-1 bg-transparent font-sans text-[12px] text-text-primary outline-hidden placeholder:text-text-muted"
          />
          {searching && <Loader2 size={12} className="shrink-0 animate-spin text-text-muted" />}
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {list.map((env) => (
          <Row key={env.id} env={env} selected={env.id === selected} showAccount={box.accountId === 'all' || results !== null} />
        ))}
        {!list.length && !loading && !searching && <p className="px-4 py-8 text-center font-sans text-[12.5px] text-text-muted">{results ? m.noResults : m.empty}</p>}
        {!results && more && (
          <button type="button" disabled={loading} onClick={() => void useMail.getState().loadMore()} className="w-full py-3 font-sans text-[12px] text-cyan hover:underline disabled:opacity-50">
            {m.loadMore}
          </button>
        )}
      </div>
    </div>
  )
}

/** A new mail goes from the box's account (All Inboxes: the core's first). */
const newFrom = (box: Mailbox): { accountId?: string } => (box.accountId === 'all' ? {} : { accountId: box.accountId })

function NoAccounts() {
  const m = useT().mail
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center-safe gap-3 overflow-y-auto px-6 text-center pane-short:gap-2">
      <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-cyan/10 text-cyan pane-short:hidden">
        <Mail size={24} />
      </span>
      <h2 className="font-sans text-[15px] font-semibold text-text-primary">{m.noAccounts}</h2>
      <p className="max-w-[380px] font-sans text-[12.5px] leading-relaxed text-text-muted">{m.noAccountsHint}</p>
      <button type="button" onClick={() => useMail.setState({ setup: 'new' })} className={primary}>
        <Plus size={14} /> {m.addAccount}
      </button>
    </div>
  )
}

/**
 * The Mail module — Apple Mail's three columns in Mindeck's look: the mailboxes, the
 * messages, the conversation. The mail is the core's (IMAP, cached on this machine).
 */
export function MailView() {
  const t = useT()
  const m = t.mail
  const { ready, accounts, selected, setup, compose, error } = useMail()
  useEffect(() => useMail.getState().connect(), [])
  const list = useRef<HTMLDivElement>(null)
  const writing = !!compose
  const wrote = useRef(writing)
  useEffect(() => {
    const was = wrote.current
    wrote.current = writing
    // The composer gone (sent, closed, discarded) and its focus with it: the list takes the keys again (⌘N, r / a / f, j / k).
    if (was && !writing && document.activeElement === document.body) list.current?.focus()
  }, [writing])
  const editing = setup && setup !== 'new' ? accounts.find((a) => a.id === setup) : undefined
  const done = () => useMail.setState({ setup: undefined })
  return (
    <Panel title={t.nav.mail} corners flush solid className="min-h-0 flex-1" bodyClassName="relative flex min-h-0">
      {!ready ? null : !accounts.length ? (
        setup ? (
          <div className="flex min-h-0 flex-1 overflow-y-auto">
            <AccountSetup onDone={done} />
          </div>
        ) : (
          <NoAccounts />
        )
      ) : (
        <div
          className="flex min-h-0 flex-1"
          onKeyDown={(e) => {
            // ⌘N: a new mail, anywhere in Mail.
            if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'n') return
            e.preventDefault()
            void useMail.getState().write(newFrom(useMail.getState().box))
          }}
        >
          <Sidebar />
          <MessageList focus={list} />
          <div className="flex min-w-0 flex-1 flex-col">
            {error && (
              <p role="alert" className="border-b border-hud/40 px-4 py-1.5 font-sans text-[12px] text-danger">
                {error}
              </p>
            )}
            {setup ? (
              <div className="flex min-h-0 flex-1 overflow-y-auto">
                <AccountSetup key={setup} account={editing} onDone={done} />
              </div>
            ) : compose ? (
              <MailCompose key={compose.id} draft={compose} />
            ) : selected ? (
              <MailReader key={selected} id={selected} />
            ) : (
              <div className="flex flex-1 items-center justify-center font-sans text-[12.5px] text-text-muted">{m.select}</div>
            )}
          </div>
          <Outbox />
        </div>
      )}
    </Panel>
  )
}
