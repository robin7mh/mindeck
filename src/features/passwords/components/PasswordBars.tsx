import { useState } from 'react'
import { KeyRound, X } from 'lucide-react'
import { errorMessage, ipc } from '@shared/ipc/client'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'
import { passwordError, usePasswords } from '../store'

const bar = 'flex shrink-0 items-center gap-2 border-b border-cyan/30 bg-cyan/6 px-3 py-1.5'
const small =
  'flex shrink-0 items-center gap-1 rounded-md border border-hud/60 px-2 py-0.5 font-sans text-[11.5px] text-text-secondary transition-colors hover:border-hud-strong/80 hover:text-text-primary disabled:opacity-40'

/**
 * Safari's "sign in with a saved password", in the tab's own bar: the page
 * shows a login form of a site with saved logins — Fill types one in, after
 * Touch ID (or, without it, the Mac's password right in the bar).
 */
export function LoginBar({ tabId }: { tabId: string }) {
  const p = useT().passwords
  const prompt = usePasswords((s) => s.prompts.logins.find((l) => l.tabId === tabId))
  const [account, setAccount] = useState<string>()
  const [macPassword, setMacPassword] = useState<string | null>(null)
  const [error, setError] = useState<string>()
  if (!prompt) return null
  const id = prompt.accounts.find((a) => a.id === account)?.id ?? prompt.accounts[0].id
  const fill = async () => {
    try {
      if (macPassword !== null) await ipc('passwords:unlock', { password: macPassword })
      await ipc('passwords:fill', { tabId, id })
      setMacPassword(null)
      setError(undefined)
    } catch (err) {
      // Locked, and no Touch ID here: the Mac's password opens them.
      if ((err as { code?: string }).code === 'passwords-locked') return setMacPassword('')
      setError(passwordError(err, p.errors, errorMessage))
      if (macPassword !== null) setMacPassword('')
    }
  }
  return (
    <form
      role="region"
      aria-label={p.fillPrompt(prompt.site)}
      onSubmit={(e) => {
        e.preventDefault()
        void fill()
      }}
      className={bar}
    >
      <KeyRound size={14} className="shrink-0 text-cyan" />
      <span className="min-w-0 flex-1 truncate font-sans text-[12.5px] text-text-primary">{error ?? p.fillPrompt(prompt.site)}</span>
      {prompt.accounts.length > 1 ? (
        <select
          aria-label={p.account}
          value={id}
          onChange={(e) => setAccount(e.target.value)}
          className="max-w-[220px] rounded-md border border-hud/60 bg-surface/60 px-1.5 py-0.5 font-mono text-[11.5px] text-text-primary"
        >
          {prompt.accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.username}
            </option>
          ))}
        </select>
      ) : (
        <span className="max-w-[220px] truncate font-mono text-[11.5px] text-text-secondary">{prompt.accounts[0].username}</span>
      )}
      {macPassword !== null && (
        <input
          type="password"
          autoFocus
          aria-label={p.macPassword}
          placeholder={p.macPassword}
          value={macPassword}
          onChange={(e) => setMacPassword(e.target.value)}
          className="w-36 rounded-md border border-hud/60 bg-surface/60 px-1.5 py-0.5 font-sans text-[11.5px] text-text-primary outline-hidden focus:border-cyan/50"
        />
      )}
      <button type="submit" disabled={macPassword === ''} className={cn(small, 'border-cyan/50 text-cyan')}>
        {p.fill}
      </button>
      <button
        type="button"
        aria-label={p.close}
        onClick={() => void ipc('passwords:dismiss', { tabId }).catch(() => {})}
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-text-muted hover:text-text-primary"
      >
        <X size={13} />
      </button>
    </form>
  )
}

/** Safari's "save this password?" after a login was sent — or "update it?" when Mindeck had another one. */
export function SaveBar({ tabId }: { tabId: string }) {
  const p = useT().passwords
  const offer = usePasswords((s) => s.prompts.offers.find((o) => o.tabId === tabId))
  const [error, setError] = useState<string>()
  if (!offer) return null
  const answer = (answer: 'save' | 'never' | 'dismiss') =>
    void ipc('passwords:answer', { id: offer.id, answer }).then(
      () => setError(undefined),
      (err: unknown) => setError(passwordError(err, p.errors, errorMessage))
    )
  return (
    <div role="region" aria-label={offer.update ? p.updatePrompt(offer.site) : p.savePrompt(offer.site)} className={bar}>
      <KeyRound size={14} className="shrink-0 text-cyan" />
      <span className="min-w-0 flex-1 truncate font-sans text-[12.5px] text-text-primary">
        {error ?? (offer.update ? p.updatePrompt(offer.site) : p.savePrompt(offer.site))}
        {offer.username && <span className="ml-1.5 font-mono text-[11.5px] text-text-secondary">{offer.username}</span>}
      </span>
      {!offer.update && (
        <button type="button" onClick={() => answer('never')} className={small}>
          {p.never}
        </button>
      )}
      <button type="button" onClick={() => answer('dismiss')} className={small}>
        {p.notNow}
      </button>
      <button type="button" onClick={() => answer('save')} className={cn(small, 'border-cyan/50 text-cyan')}>
        {offer.update ? p.update : p.save}
      </button>
    </div>
  )
}
