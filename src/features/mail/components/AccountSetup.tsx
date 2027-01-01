import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ExternalLink, Info, Loader2, LogIn, ShieldCheck, Trash2 } from 'lucide-react'
import { ipc } from '@shared/ipc/client'
import type { MailAccount, MailDiscovery, MailHint, MailOAuthProvider, MailSecurity, MailServer } from '@shared/types/mail'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'
import { useBrowser } from '@/features/browser/store'
import { mailError, useMail } from '../store'

export const field =
  'w-full rounded-md border border-hud/60 bg-surface/50 px-2.5 py-1.5 font-sans text-[12.5px] text-text-primary outline-hidden placeholder:text-text-muted focus:border-cyan/50'
export const primary =
  'flex items-center justify-center gap-1.5 rounded-md border border-cyan/50 bg-cyan/10 px-3 py-1.5 font-sans text-[12.5px] font-medium text-cyan transition-colors hover:bg-cyan/15 disabled:opacity-40'
export const quiet =
  'flex items-center gap-1.5 rounded-md border border-hud/60 px-2.5 py-1.5 font-sans text-[12px] text-text-secondary transition-colors hover:border-hud-strong/80 hover:text-text-primary disabled:opacity-40'

const label = 'flex flex-col gap-1 font-sans text-[11.5px] text-text-muted'

/** What a provider needs, with its page (opened in Mindeck's browser). */
export function ProviderHint({ hint, help }: { hint: MailHint; help?: string }) {
  const m = useT().mail
  return (
    <div className="flex gap-2 rounded-md border border-amber/40 bg-amber/5 px-3 py-2 font-sans text-[12px] leading-snug text-text-secondary">
      <Info size={14} className="mt-0.5 shrink-0 text-amber" />
      <div className="flex flex-col gap-1">
        <span>{m.hints[hint]}</span>
        {help && (
          <button type="button" onClick={() => void useBrowser.getState().show(help)} className="flex items-center gap-1 self-start text-cyan hover:underline">
            {m.helpLink} <ExternalLink size={11} />
          </button>
        )}
      </div>
    </div>
  )
}

function ServerFields({ title, value, onChange }: { title: string; value: MailServer; onChange: (s: MailServer) => void }) {
  const s = useT().mail.setup
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 font-sans text-[11.5px] font-semibold text-text-secondary">{title}</legend>
      <div className="flex gap-2">
        <label className={cn(label, 'flex-1')}>
          {s.host}
          <input aria-label={`${title} ${s.host}`} value={value.host} onChange={(e) => onChange({ ...value, host: e.target.value.trim() })} className={field} />
        </label>
        <label className={cn(label, 'w-20')}>
          {s.port}
          <input
            aria-label={`${title} ${s.port}`}
            inputMode="numeric"
            value={value.port || ''}
            onChange={(e) => onChange({ ...value, port: Number(e.target.value.replace(/\D/g, '')) || 0 })}
            className={field}
          />
        </label>
        <label className={cn(label, 'w-28')}>
          &nbsp;
          <select
            aria-label={`${title} ${s.security.tls}`}
            value={value.security}
            onChange={(e) => onChange({ ...value, security: e.target.value as MailSecurity })}
            className={field}
          >
            <option value="tls">{s.security.tls}</option>
            <option value="starttls">{s.security.starttls}</option>
          </select>
        </label>
      </div>
    </fieldset>
  )
}

const emptyServer = (port: number, security: MailSecurity): MailServer => ({ host: '', port, security })
const PROVIDER: Record<MailOAuthProvider, string> = { google: 'Google', microsoft: 'Microsoft' }
const complete = (s: MailServer): boolean => !!s.host && s.port > 0
const sameServer = (a: MailServer, b: MailServer): boolean => a.host === b.host && a.port === b.port && a.security === b.security

/**
 * Adding an account (the address and password; the servers found — or entered — and
 * what the provider needs explained before signing in), or changing one.
 */
export function AccountSetup({ account, onDone }: { account?: MailAccount; onDone: () => void }) {
  const m = useT().mail
  const s = m.setup
  const [email, setEmail] = useState(account?.email ?? '')
  const [password, setPassword] = useState('')
  const [name, setName] = useState(account?.name ?? '')
  const [signature, setSignature] = useState(account?.signature ?? '')
  const [found, setFound] = useState<MailDiscovery>()
  const [manual, setManual] = useState(!!account)
  const [imap, setImap] = useState<MailServer>(account?.imap ?? emptyServer(993, 'tls'))
  const [smtp, setSmtp] = useState<MailServer>(account?.smtp ?? emptyServer(587, 'starttls'))
  const [username, setUsername] = useState(account?.username ?? '')
  const [busy, setBusy] = useState<'finding' | 'checking' | 'browser'>()
  const [error, setError] = useState<string>()
  const [confirming, setConfirming] = useState(false)
  /** Rather an app password than the provider's own page. */
  const [withPassword, setWithPassword] = useState(false)
  const oauth = account ? account.oauth : withPassword ? undefined : found?.oauth
  // Left while the browser is open: nobody waits for it any more.
  const waiting = useRef(false)
  useEffect(
    () => () => {
      if (waiting.current) void ipc('mail:cancelSignIn').catch(() => {})
    },
    []
  )

  const find = async () => {
    setBusy('finding')
    setError(undefined)
    try {
      const d = await ipc('mail:discover', { email: email.trim() })
      setFound(d)
      if (d.imap) setImap(d.imap)
      if (d.smtp) setSmtp(d.smtp)
      setUsername(d.username)
      if (!d.imap || !d.smtp) setManual(true)
    } catch (err) {
      setError(mailError(err))
    }
    setBusy(undefined)
  }

  const signIn = async () => {
    setBusy('checking')
    setError(undefined)
    try {
      if (account) {
        await ipc('mail:updateAccount', {
          id: account.id,
          name: name.trim() || undefined,
          ...(signature !== (account.signature ?? '') ? { signature } : {}),
          ...(password ? { password } : {}),
          // Only what changed: new sign-in details make the core sign in again and start the sync over.
          ...(sameServer(imap, account.imap) ? {} : { imap }),
          ...(sameServer(smtp, account.smtp) ? {} : { smtp }),
          ...(username.trim() && username.trim() !== account.username ? { username: username.trim() } : {})
        })
      } else {
        await ipc('mail:addAccount', { email: email.trim(), password, name: name.trim() || undefined, imap, smtp, username: username.trim() || undefined })
      }
      await done()
    } catch (err) {
      setError(mailError(err))
      setBusy(undefined)
    }
  }

  const done = async () => {
    await useMail.getState().loadAccounts()
    void useMail.getState().load()
    onDone()
  }

  /** The provider's own page, in the system's browser; this waits for it. */
  const signInWith = async (provider: MailOAuthProvider) => {
    setBusy('browser')
    setError(undefined)
    waiting.current = true
    try {
      await ipc('mail:signIn', { provider, email: email.trim(), ...(name.trim() ? { name: name.trim() } : {}), ...(account ? { accountId: account.id } : {}) })
      waiting.current = false
      await done()
    } catch (err) {
      waiting.current = false
      if ((err as { code?: string }).code !== 'mail-signin-cancelled') setError(mailError(err))
      setBusy(undefined)
    }
  }

  const remove = async (id: string) => {
    try {
      await ipc('mail:removeAccount', { id })
      await useMail.getState().loadAccounts()
      onDone()
    } catch (err) {
      setError(mailError(err))
    }
  }

  const ready = !!account || !!found
  const servers = complete(imap) && complete(smtp)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    if (!ready) void find()
    else if (oauth && !account) void signInWith(oauth)
    else if (servers && (password || account)) void signIn()
  }
  const hint = oauth ? undefined : (found?.hint ?? account?.hint)
  const help = found?.help ?? account?.help

  return (
    <form onSubmit={submit} className="mx-auto flex w-full max-w-[440px] flex-col gap-3 px-6 py-8">
      <h2 className="font-sans text-[16px] font-semibold text-text-primary">{account ? s.editTitle : s.title}</h2>
      <label className={label}>
        {s.email}
        <input
          type="email"
          autoFocus={!account}
          disabled={!!account}
          value={email}
          onChange={(e) => {
            setEmail(e.target.value)
            setFound(undefined)
          }}
          className={field}
          autoComplete="off"
        />
      </label>
      {!oauth && (
        <label className={label}>
          {s.password}
          <input
            type="password"
            value={password}
            placeholder={account ? s.passwordKeep : ''}
            onChange={(e) => setPassword(e.target.value)}
            className={field}
            autoComplete="off"
          />
        </label>
      )}
      <label className={label}>
        {s.name}
        <input value={name} placeholder={s.namePlaceholder} onChange={(e) => setName(e.target.value)} className={field} />
      </label>
      {account && (
        <label className={label}>
          {s.signature}
          <textarea
            value={signature}
            rows={3}
            placeholder={s.signaturePlaceholder}
            onChange={(e) => setSignature(e.target.value)}
            className={cn(field, 'resize-y leading-relaxed')}
          />
        </label>
      )}

      {found && <p className="font-sans text-[11.5px] text-text-muted">{s.found[found.source]}{found.providerName ? ` · ${found.providerName}` : ''}</p>}
      {hint && <ProviderHint hint={hint} help={help} />}

      {oauth && busy === 'browser' && (
        <div role="status" className="flex items-center gap-2 rounded-md border border-cyan/30 bg-cyan/5 px-3 py-2 font-sans text-[12px] leading-snug text-text-secondary">
          <Loader2 size={13} className="shrink-0 animate-spin text-cyan" />
          <span className="min-w-0 flex-1">{s.browserWait(PROVIDER[oauth])}</span>
          <button type="button" onClick={() => void ipc('mail:cancelSignIn').catch(() => {})} className="shrink-0 text-cyan hover:underline">
            {s.browserCancel}
          </button>
        </div>
      )}
      {account && oauth && busy !== 'browser' && (
        <button type="button" disabled={!!busy} onClick={() => void signInWith(oauth)} className={cn(quiet, 'self-start')}>
          <LogIn size={12} /> {s.signInWith(PROVIDER[oauth])}
        </button>
      )}
      {!account && oauth === 'google' && !busy && (
        <button type="button" onClick={() => setWithPassword(true)} className="self-start font-sans text-[12px] text-text-muted underline-offset-2 hover:text-text-secondary hover:underline">
          {s.usePassword}
        </button>
      )}

      {ready && !oauth && !manual && (
        <button type="button" onClick={() => setManual(true)} className="self-start font-sans text-[12px] text-text-muted underline-offset-2 hover:text-text-secondary hover:underline">
          {s.manual}
        </button>
      )}
      {ready && !oauth && manual && (
        <div className="flex flex-col gap-3 rounded-md border border-hud/40 p-3">
          <ServerFields title={s.imap} value={imap} onChange={setImap} />
          <ServerFields title={s.smtp} value={smtp} onChange={setSmtp} />
          <label className={label}>
            {s.username}
            <input value={username} onChange={(e) => setUsername(e.target.value)} className={field} autoComplete="off" />
          </label>
        </div>
      )}

      {error && (
        <p role="alert" className="font-sans text-[12px] leading-snug text-danger">
          {error}
        </p>
      )}
      <p className="flex items-start gap-1.5 font-sans text-[11.5px] leading-snug text-text-muted">
        <ShieldCheck size={13} className="mt-px shrink-0" /> {oauth ? s.privacyOauth(PROVIDER[oauth]) : s.privacy}
      </p>
      {account && confirming && (
        <div role="alertdialog" className="flex items-center gap-2 rounded-md border border-danger/40 bg-danger/5 px-3 py-2">
          <p className="flex-1 font-sans text-[12px] leading-snug text-text-secondary">{s.removeConfirm}</p>
          <button type="button" onClick={() => void remove(account.id)} className={cn(quiet, 'border-danger/50 text-danger')}>
            <Trash2 size={12} /> {s.remove}
          </button>
        </div>
      )}
      <div className="flex items-center gap-2">
        {account && !confirming && (
          <button type="button" onClick={() => setConfirming(true)} className={cn(quiet, 'hover:text-danger')}>
            <Trash2 size={12} /> {s.remove}
          </button>
        )}
        <span className="flex-1" />
        <button type="button" onClick={onDone} className={quiet}>
          {s.cancel}
        </button>
        <button type="submit" disabled={!!busy || !email.trim() || (ready && !oauth && (!servers || (!account && !password)))} className={primary}>
          {busy && busy !== 'browser' && <Loader2 size={13} className="animate-spin" />}
          {busy === 'finding' ? s.finding : busy === 'checking' ? s.checking : !ready ? s.next : account ? s.save : oauth ? s.signInWith(PROVIDER[oauth]) : s.add}
        </button>
      </div>
    </form>
  )
}
