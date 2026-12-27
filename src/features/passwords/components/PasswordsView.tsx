import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, Copy, Download, Eye, EyeOff, Fingerprint, KeyRound, Lock, Plus, Search, ShieldAlert, Smartphone, Timer, Trash2, Upload, Wand2, X, type LucideIcon } from 'lucide-react'
import { errorMessage, ipc, isDesktop } from '@shared/ipc/client'
import { strongPassword, type PasswordCode, type PasswordDevice, type PasswordEntry, type PasswordInput, type PasswordSummary } from '@shared/types/passwords'
import { Panel } from '@/components/ui/Panel'
import { cn } from '@/lib/cn'
import { intlLocale, useT } from '@/lib/i18n'
import { relativeTime } from '@/features/agents/format'
import { passwordError, usePasswords } from '../store'

type Section = 'all' | 'codes' | 'security' | 'deleted'
const SECTIONS: { id: Section; icon: LucideIcon }[] = [
  { id: 'all', icon: KeyRound },
  { id: 'codes', icon: Timer },
  { id: 'security', icon: ShieldAlert },
  { id: 'deleted', icon: Trash2 }
]

const small =
  'flex items-center gap-1.5 rounded-md border border-hud/60 px-2 py-1 font-sans text-[11.5px] text-text-secondary transition-colors hover:border-hud-strong/80 hover:text-text-primary disabled:opacity-40'
const primary =
  'flex items-center justify-center gap-1.5 rounded-md border border-cyan/50 bg-cyan/10 px-3 py-1.5 font-sans text-[12.5px] font-medium text-cyan transition-colors hover:bg-cyan/15 disabled:opacity-40'
const field =
  'w-full rounded-md border border-hud/60 bg-surface/50 px-2.5 py-1.5 font-sans text-[12.5px] text-text-primary outline-hidden placeholder:text-text-muted focus:border-cyan/50'
const MONOGRAM = ['bg-cyan/15 text-cyan', 'bg-purple/15 text-purple', 'bg-amber/15 text-amber', 'bg-green/15 text-green']

/** The site's first letter on a tile of its own color — Apple shows the site's icon there. */
function Monogram({ title, large }: { title: string; large?: boolean }) {
  const hue = [...title].reduce((sum, c) => sum + c.charCodeAt(0), 0) % MONOGRAM.length
  return (
    <span
      aria-hidden
      className={cn('flex shrink-0 items-center justify-center rounded-lg font-sans font-semibold', MONOGRAM[hue], large ? 'h-12 w-12 text-[20px]' : 'h-7 w-7 text-[13px]')}
    >
      {(title.trim()[0] ?? '?').toUpperCase()}
    </span>
  )
}

/**
 * The Passwords module — Apple's Passwords, in Mindeck's look: locked until
 * Touch ID (or the Mac's password) opens it; then the logins by category, one
 * at a time in detail, with verification codes, the security check, "Recently
 * deleted", import and export. Only in the desktop app: passwords never leave it.
 */
export function PasswordsView() {
  const t = useT()
  const status = usePasswords((s) => s.status)
  useEffect(() => usePasswords.getState().connect(), [])
  const open = !!status?.available && !status.locked
  return (
    <Panel
      title={t.nav.passwords}
      corners
      flush
      solid
      className="min-h-0 flex-1"
      bodyClassName="flex min-h-0"
      headerRight={
        open && (
          <button type="button" onClick={() => void ipc('passwords:lock').then((s) => usePasswords.setState({ status: s }))} className={small}>
            <Lock size={12} /> {t.passwords.lock}
          </button>
        )
      }
    >
      {!isDesktop() || status?.available === false ? <Unavailable /> : status && (status.locked ? <LockScreen touchId={status.touchId} /> : <Manager />)}
    </Panel>
  )
}

function Unavailable() {
  const p = useT().passwords
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
      <KeyRound size={28} className="text-text-muted" />
      <h2 className="font-sans text-[15px] font-semibold text-text-primary">{p.unavailable}</h2>
      <p className="max-w-[360px] font-sans text-[12.5px] text-text-muted">{p.unavailableHint}</p>
    </div>
  )
}

/** Locked: Touch ID — or the Mac's password (no sensor, the lid closed, or by choice). */
function LockScreen({ touchId }: { touchId: boolean }) {
  const p = useT().passwords
  const [typing, setTyping] = useState(!touchId)
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const unlock = async (macPassword?: string) => {
    setBusy(true)
    try {
      usePasswords.setState({ status: await ipc('passwords:unlock', macPassword === undefined ? {} : { password: macPassword }) })
    } catch (err) {
      if ((err as { code?: string }).code === 'passwords-touch-id') setTyping(true)
      setError(passwordError(err, p.errors, errorMessage))
      setPassword('')
      setBusy(false)
    }
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center-safe gap-3 overflow-y-auto px-6 text-center pane-short:gap-2">
      <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-cyan/10 text-cyan pane-short:hidden">
        <Lock size={24} />
      </span>
      <h2 className="font-sans text-[15px] font-semibold text-text-primary">{p.locked}</h2>
      <p className="max-w-[340px] font-sans text-[12.5px] text-text-muted">{p.lockedHint}</p>
      {typing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void unlock(password)
          }}
          className="flex items-center gap-2"
        >
          <input type="password" autoFocus aria-label={p.macPassword} placeholder={p.macPassword} value={password} onChange={(e) => setPassword(e.target.value)} className={cn(field, 'w-56')} />
          <button type="submit" disabled={busy || !password} className={primary}>
            {p.unlock}
          </button>
        </form>
      ) : (
        <>
          <button type="button" disabled={busy} onClick={() => void unlock()} className={primary}>
            <Fingerprint size={15} /> {p.touchId}
          </button>
          <button type="button" onClick={() => setTyping(true)} className="font-sans text-[12px] text-text-muted underline-offset-2 hover:text-text-secondary hover:underline">
            {p.useMacPassword}
          </button>
        </>
      )}
      {error && (
        <p role="alert" className="font-sans text-[12px] text-danger">
          {error}
        </p>
      )}
    </div>
  )
}

/** The verification codes while some login has a setup key: fetched as they run out, the seconds ticking. */
function useCodes(active: boolean, version: unknown): Record<string, PasswordCode> {
  const [codes, setCodes] = useState<Record<string, PasswordCode>>({})
  const [, tick] = useState(0)
  useEffect(() => {
    if (!active) return
    let timer: number | undefined
    const load = () =>
      ipc('passwords:codes').then(
        (list) => {
          setCodes(Object.fromEntries(list.map((c) => [c.id, c])))
          if (list.length) timer = window.setTimeout(load, Math.max(250, Math.min(...list.map((c) => c.expires)) - Date.now()))
        },
        () => {}
      )
    void load()
    const second = window.setInterval(() => tick((n) => n + 1), 1000)
    return () => {
      window.clearTimeout(timer)
      window.clearInterval(second)
    }
  }, [active, version])
  return active ? codes : {}
}

const secondsLeft = (code: PasswordCode) => Math.max(0, Math.ceil((code.expires - Date.now()) / 1000))

const toInput = (e: PasswordEntry): PasswordInput => ({ id: e.id, title: e.title, urls: e.urls, username: e.username, password: e.password, notes: e.notes, otp: e.otp })
const blank = (): PasswordInput => ({ title: '', urls: [], username: '', password: '', notes: '' })

function Manager() {
  const t = useT()
  const p = t.passwords
  const status = usePasswords((s) => s.status)
  const [list, setList] = useState<PasswordSummary[]>([])
  const [devices, setDevices] = useState<PasswordDevice[]>([])
  const [section, setSection] = useState<Section>('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string>()
  const [editing, setEditing] = useState<PasswordInput | null>(null)
  const [note, setNote] = useState<{ text: string; error?: boolean }>()
  const file = useRef<HTMLInputElement>(null)
  const codes = useCodes(
    list.some((e) => e.hasOtp && !e.deleted),
    status
  )

  // Every change (here, the browser's "save", an import, a phone set up) comes as a new status: the lists follow.
  useEffect(() => {
    ipc('passwords:list').then(setList, () => {})
    ipc('passwords:devices').then(setDevices, () => {})
  }, [status])

  const fail = (err: unknown) => setNote({ text: passwordError(err, p.errors, errorMessage), error: true })
  const live = list.filter((e) => !e.deleted)
  const counts: Record<Section, number> = {
    all: live.length,
    codes: live.filter((e) => e.hasOtp).length,
    security: live.filter((e) => e.weak || e.reused).length,
    deleted: list.length - live.length
  }
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return list.filter((e) => {
      const inSection = section === 'deleted' ? !!e.deleted : !e.deleted && (section === 'all' || (section === 'codes' ? e.hasOtp : e.weak || e.reused))
      return inSection && (!q || `${e.title} ${e.username} ${e.urls.join(' ')}`.toLowerCase().includes(q))
    })
  }, [list, section, query])
  const current = shown.find((e) => e.id === selected)
  const empty: Record<Section, [string, string]> = {
    all: [p.empty, p.emptyHint],
    codes: [p.noCodes, p.noCodesHint],
    security: [p.secure, p.secureHint],
    deleted: [p.noDeleted, p.deletedHint]
  }
  const [emptyTitle, emptyHint] = query.trim() ? [p.noMatch, ''] : empty[section]

  /** A phone's key taken back: it opens the passwords no more until it is set up again. */
  const forget = async (device: PasswordDevice) => {
    try {
      await ipc('passwords:forgetDevice', { id: device.id })
      setDevices((all) => all.filter((d) => d.id !== device.id))
    } catch (err) {
      fail(err)
    }
  }

  const importFile = async (f: File | undefined) => {
    if (!f) return
    try {
      const r = await ipc('passwords:import', { csv: await f.text() })
      setNote({ text: p.imported(r.added, r.updated, r.skipped) })
    } catch (err) {
      fail(err)
    }
  }
  const exportFile = async () => {
    try {
      const csv = await ipc('passwords:export')
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
      const a = document.createElement('a')
      a.href = url
      a.download = 'Mindeck Passwords.csv'
      a.click()
      URL.revokeObjectURL(url)
      setNote({ text: p.exportWarning })
    } catch (err) {
      fail(err)
    }
  }

  return (
    <div className="flex min-h-0 flex-1">
      <nav aria-label={t.nav.passwords} className="flex w-48 shrink-0 flex-col gap-0.5 border-r border-hud/40 p-2">
        <label className="mb-1.5 flex items-center gap-1.5 rounded-md border border-hud/60 bg-surface/50 px-2 py-1 focus-within:border-cyan/50">
          <Search size={12} className="shrink-0 text-text-muted" />
          <input
            aria-label={p.search}
            placeholder={p.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="min-w-0 flex-1 bg-transparent font-sans text-[12px] text-text-primary outline-hidden placeholder:text-text-muted"
          />
        </label>
        {SECTIONS.map(({ id, icon: Icon }) => (
          <button
            key={id}
            type="button"
            aria-current={section === id ? 'page' : undefined}
            onClick={() => {
              setSection(id)
              setEditing(null)
            }}
            className={cn(
              'flex items-center gap-2 rounded-md px-2 py-1.5 font-sans text-[12.5px] transition-colors',
              section === id ? 'bg-cyan/10 text-cyan' : 'text-text-secondary hover:bg-elevated/40 hover:text-text-primary'
            )}
          >
            <Icon size={14} className="shrink-0" />
            <span className="flex-1 text-left">{p.sections[id]}</span>
            <span className="font-mono text-[11px] text-text-muted">{counts[id]}</span>
          </button>
        ))}
        <div className="mt-auto flex flex-col gap-1.5 pt-3">
          {devices.length > 0 && (
            <div className="mb-1 flex flex-col gap-0.5">
              <span className="px-1 font-sans text-[10.5px] font-semibold uppercase tracking-wide text-text-muted">{p.devices}</span>
              {devices.map((d) => (
                <div key={d.id} className="flex items-center gap-1.5 rounded-md px-1 py-0.5 font-sans text-[12px] text-text-secondary">
                  <Smartphone size={12} className="shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{d.name}</span>
                  <button
                    type="button"
                    aria-label={p.deviceRemove(d.name)}
                    title={p.deviceRemove(d.name)}
                    onClick={() => void forget(d)}
                    className="flex h-5 w-5 items-center justify-center rounded-sm text-text-muted transition-colors hover:bg-elevated hover:text-danger"
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {note && <p className={cn('px-1 font-sans text-[11.5px] leading-snug', note.error ? 'text-danger' : 'text-text-muted')}>{note.text}</p>}
          <button type="button" onClick={() => file.current!.click()} className={small}>
            <Upload size={12} /> {p.importFile}
          </button>
          <button type="button" onClick={() => void exportFile()} disabled={!counts.all} className={small}>
            <Download size={12} /> {p.exportFile}
          </button>
          <input
            ref={file}
            type="file"
            accept=".csv,text/csv"
            hidden
            data-testid="passwords-import"
            onChange={(e) => {
              void importFile(e.target.files?.[0])
              e.target.value = ''
            }}
          />
        </div>
      </nav>

      <div className="flex w-64 shrink-0 flex-col border-r border-hud/40">
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-hud/40 pl-3 pr-2">
          <span className="font-sans text-[13px] font-semibold text-text-primary">{p.sections[section]}</span>
          <button
            type="button"
            aria-label={p.add}
            title={p.add}
            onClick={() => setEditing(blank())}
            className="flex h-6 w-6 items-center justify-center rounded-sm text-text-muted transition-colors hover:bg-elevated hover:text-text-primary"
          >
            <Plus size={15} />
          </button>
        </div>
        {shown.length ? (
          <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {shown.map((e) => (
              <li key={e.id}>
                <button
                  type="button"
                  aria-current={current?.id === e.id ? 'true' : undefined}
                  onClick={() => {
                    setSelected(e.id)
                    setEditing(null)
                  }}
                  className={cn('flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors', current?.id === e.id ? 'bg-cyan/10' : 'hover:bg-elevated/40')}
                >
                  <Monogram title={e.title} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-sans text-[12.5px] font-medium text-text-primary">{e.title}</span>
                    <span className="truncate font-sans text-[11.5px] text-text-muted">{e.username}</span>
                  </span>
                  {section === 'codes' && codes[e.id] && <span className="font-mono text-[12.5px] tabular-nums text-cyan">{codes[e.id].code}</span>}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-1 px-5 text-center">
            <p className="font-sans text-[13px] font-medium text-text-secondary">{emptyTitle}</p>
            {emptyHint && <p className="font-sans text-[11.5px] text-text-muted">{emptyHint}</p>}
          </div>
        )}
      </div>

      <div className="min-w-0 flex-1 overflow-y-auto">
        {editing ? (
          <Editor
            key={editing.id ?? 'new'}
            initial={editing}
            onDone={(id) => {
              setEditing(null)
              if (id) setSelected(id)
            }}
          />
        ) : current ? (
          <Detail summary={current} code={codes[current.id]} onEdit={(entry) => setEditing(toInput(entry))} onError={fail} />
        ) : (
          <p className="flex h-full items-center justify-center font-sans text-[13px] text-text-muted">{p.choose}</p>
        )}
      </div>
    </div>
  )
}

/** Copies a value — and says so for a moment. */
function CopyButton({ value }: { value: string }) {
  const p = useT().passwords
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      aria-label={copied ? p.copied : p.copy}
      title={copied ? p.copied : p.copy}
      onClick={() => {
        void navigator.clipboard?.writeText(value)
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1500)
      }}
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-text-muted transition-colors hover:bg-elevated hover:text-text-primary"
    >
      {copied ? <Check size={13} className="text-green" /> : <Copy size={13} />}
    </button>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[130px_minmax(0,1fr)] items-center gap-3 px-4 py-2.5">
      <dt className="font-sans text-[12px] text-text-muted">{label}</dt>
      <dd className="flex min-w-0 items-center gap-1.5">{children}</dd>
    </div>
  )
}

/** One login, as Apple's Passwords shows it: the fields to copy, the password hidden until asked. */
function Detail({ summary, code, onEdit, onError }: { summary: PasswordSummary; code?: PasswordCode; onEdit: (entry: PasswordEntry) => void; onError: (err: unknown) => void }) {
  const p = useT().passwords
  const [entry, setEntry] = useState<PasswordEntry | null>(null)
  const [shown, setShown] = useState(false)
  useEffect(() => {
    setShown(false)
    ipc('passwords:get', { id: summary.id }).then(setEntry, onError)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onError is the view's own and stays the same in what it does
  }, [summary.id, summary.updated, summary.deleted])
  if (!entry || entry.id !== summary.id) return null
  const act = (channel: 'passwords:restore' | 'passwords:purge') => void ipc(channel, { id: entry.id }).catch(onError)
  return (
    <div className="mx-auto flex max-w-[600px] flex-col gap-4 px-6 py-6">
      <header className="flex items-center gap-3">
        <Monogram title={entry.title} large />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-sans text-[17px] font-semibold text-text-primary">{entry.title}</h2>
          <p className="font-sans text-[12px] text-text-muted">
            {entry.deleted ? p.deletedOn(new Date(entry.deleted).toLocaleDateString(intlLocale())) : p.changed(relativeTime(new Date(entry.updated).toISOString()))}
          </p>
        </div>
        {entry.deleted ? (
          <>
            <button type="button" onClick={() => act('passwords:restore')} className={small}>
              {p.restore}
            </button>
            <button type="button" onClick={() => act('passwords:purge')} className={cn(small, 'border-danger/50 text-danger hover:text-danger')}>
              {p.removeNow}
            </button>
          </>
        ) : (
          <button type="button" onClick={() => onEdit(entry)} className={small}>
            {p.edit}
          </button>
        )}
      </header>

      <dl className="divide-y divide-hud/40 rounded-lg border border-hud/50 bg-surface/40">
        <Row label={p.username}>
          <span className="min-w-0 flex-1 truncate font-sans text-[12.5px] text-text-primary">{entry.username}</span>
          {entry.username && <CopyButton value={entry.username} />}
        </Row>
        <Row label={p.password}>
          <span className={cn('min-w-0 flex-1 truncate text-[12.5px] text-text-primary', shown ? 'font-mono' : 'tracking-[0.2em]')}>
            {shown ? entry.password : '•'.repeat(Math.min(entry.password.length, 12))}
          </span>
          <button
            type="button"
            aria-label={shown ? p.hide : p.show}
            title={shown ? p.hide : p.show}
            onClick={() => setShown(!shown)}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-text-muted transition-colors hover:bg-elevated hover:text-text-primary"
          >
            {shown ? <EyeOff size={13} /> : <Eye size={13} />}
          </button>
          <CopyButton value={entry.password} />
        </Row>
        {code && (
          <Row label={p.code}>
            <span className="min-w-0 flex-1 font-mono text-[14px] tabular-nums tracking-wider text-cyan">{code.code}</span>
            <span className="font-mono text-[11px] tabular-nums text-text-muted">{p.seconds(secondsLeft(code))}</span>
            <CopyButton value={code.code} />
          </Row>
        )}
        {entry.urls.length > 0 && (
          <Row label={p.websites}>
            <span className="flex min-w-0 flex-col">
              {entry.urls.map((u) => (
                <span key={u} className="truncate font-mono text-[12px] text-text-secondary">
                  {u}
                </span>
              ))}
            </span>
          </Row>
        )}
        {entry.notes && (
          <Row label={p.notes}>
            <span className="whitespace-pre-wrap font-sans text-[12.5px] text-text-secondary">{entry.notes}</span>
          </Row>
        )}
      </dl>

      {!entry.deleted &&
        [summary.weak && [p.weak, p.weakHint], summary.reused && [p.reused, p.reusedHint]]
          .filter((w): w is string[] => !!w)
          .map(([title, hint]) => (
            <div key={title} className="flex items-start gap-2.5 rounded-lg border border-amber/30 bg-amber/6 px-4 py-3">
              <ShieldAlert size={15} className="mt-0.5 shrink-0 text-amber" />
              <div>
                <p className="font-sans text-[12.5px] font-medium text-text-primary">{title}</p>
                <p className="font-sans text-[12px] text-text-secondary">{hint}</p>
              </div>
            </div>
          ))}
    </div>
  )
}

/** A new login, or a change to one: with Apple's "strong password" at hand. */
function Editor({ initial, onDone }: { initial: PasswordInput; onDone: (id?: string) => void }) {
  const p = useT().passwords
  const [form, setForm] = useState({ ...initial, urls: initial.urls.join('\n'), otp: initial.otp ?? '' })
  const [shown, setShown] = useState(!initial.id)
  const [error, setError] = useState<string>()
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value })
  const fail = (err: unknown) => setError(passwordError(err, p.errors, errorMessage))
  const save = async () => {
    try {
      const entry = await ipc('passwords:save', {
        ...(form.id ? { id: form.id } : {}),
        title: form.title,
        urls: form.urls.split('\n').filter((u) => u.trim()),
        username: form.username,
        password: form.password,
        notes: form.notes,
        ...(form.otp.trim() ? { otp: form.otp.trim() } : {})
      })
      onDone(entry.id)
    } catch (err) {
      fail(err)
    }
  }
  const remove = async () => {
    try {
      await ipc('passwords:remove', { id: form.id! })
      onDone()
    } catch (err) {
      fail(err)
    }
  }
  const label = 'flex flex-col gap-1 font-sans text-[11.5px] text-text-muted'
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
      className="mx-auto flex max-w-[600px] flex-col gap-3 px-6 py-6"
    >
      <h2 className="font-sans text-[17px] font-semibold text-text-primary">{form.id ? form.title : p.newTitle}</h2>
      <label className={label}>
        {p.title}
        <input value={form.title} onChange={set('title')} className={field} />
      </label>
      <label className={label}>
        {p.username}
        <input value={form.username} onChange={set('username')} autoComplete="off" className={field} />
      </label>
      <div className={label}>
        <label htmlFor="password-field">{p.password}</label>
        <div className="flex items-center gap-1.5">
          <input id="password-field" type={shown ? 'text' : 'password'} value={form.password} onChange={set('password')} autoComplete="new-password" className={cn(field, 'font-mono')} />
          <button type="button" aria-label={shown ? p.hide : p.show} onClick={() => setShown(!shown)} className={small}>
            {shown ? <EyeOff size={12} /> : <Eye size={12} />}
          </button>
          <button
            type="button"
            onClick={() => {
              setForm({ ...form, password: strongPassword() })
              setShown(true)
            }}
            className={cn(small, 'shrink-0 whitespace-nowrap')}
          >
            <Wand2 size={12} /> {p.strong}
          </button>
        </div>
      </div>
      <label className={label}>
        {p.websites}
        <textarea value={form.urls} onChange={set('urls')} placeholder={p.websitesHint} rows={2} className={cn(field, 'resize-none font-mono')} />
      </label>
      <label className={label}>
        {p.setupKey}
        <input value={form.otp} onChange={set('otp')} placeholder={p.setupKeyHint} autoComplete="off" className={cn(field, 'font-mono')} />
      </label>
      <label className={label}>
        {p.notes}
        <textarea value={form.notes} onChange={set('notes')} rows={3} className={cn(field, 'resize-none')} />
      </label>
      {error && (
        <p role="alert" className="font-sans text-[12px] text-danger">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2 pt-1">
        {form.id && (
          <button type="button" onClick={() => void remove()} className={cn(small, 'border-danger/50 text-danger hover:text-danger')}>
            <Trash2 size={12} /> {p.remove}
          </button>
        )}
        <span className="flex-1" />
        <button type="button" onClick={() => onDone(form.id)} className={small}>
          {p.cancel}
        </button>
        <button type="submit" disabled={!form.password && !form.username} className={primary}>
          {p.save}
        </button>
      </div>
    </form>
  )
}
