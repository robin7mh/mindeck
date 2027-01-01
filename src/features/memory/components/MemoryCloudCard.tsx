import { useEffect, useState } from 'react'
import { Cloud, CloudOff, Copy, KeyRound, Loader2, RefreshCw } from 'lucide-react'
import { ipc, onEvent, type IpcError } from '@shared/ipc/client'
import type { MemoryCloudDecision, MemoryCloudStatus } from '@shared/types/memory'
import { cn } from '@/lib/cn'
import { intlLocale, useT } from '@/lib/i18n'
import { primaryButton, quietButton } from '@/features/cloud/components/CloudForms'

const small = 'py-1.5!'
const MB = 1024 * 1024

/** The memory in the account, end-to-end encrypted: on or off here, the recovery key, and what needs the user. */
export function MemoryCloudCard({ signedIn }: { signedIn: boolean }) {
  const all = useT()
  const t = all.memoryCloud
  const [status, setStatus] = useState<MemoryCloudStatus>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [key, setKey] = useState<string>()
  const [typed, setTyped] = useState('')
  const [asking, setAsking] = useState(false)

  const text = (code: string, message: string) => (t.errors as Record<string, string>)[code] ?? message
  const run = async (work: () => Promise<MemoryCloudStatus | void>) => {
    setBusy(true)
    setError(undefined)
    try {
      const next = await work()
      if (next) setStatus(next)
    } catch (err) {
      const { code, message } = err as Partial<IpcError>
      setError(text(code ?? 'unknown', message!))
    } finally {
      setBusy(false)
    }
  }
  const showKey = async () => setKey((await ipc('memory:cloudKey'))?.key)
  const turnOn = (with_?: string) =>
    run(async () => {
      const next = await ipc('memory:cloudOn', with_ ? { key: with_ } : {})
      setTyped('')
      // The first device: this is the moment to write it down.
      if (!with_) await showKey()
      return next
    })
  const turnOff = (everywhere?: true) =>
    run(async () => {
      const next = await ipc('memory:cloudOff', everywhere ? { everywhere } : {})
      setKey(undefined)
      setAsking(false)
      return next
    })
  const sync = (decision?: MemoryCloudDecision) => run(() => ipc('memory:cloudSync', decision ? { decision } : {}))

  useEffect(() => {
    if (!signedIn) return
    void run(() => ipc('memory:cloud'))
    return onEvent('memory:cloudStatus', setStatus)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per sign-in
  }, [signedIn])

  if (!signedIn) return <p className="font-sans text-[12px] text-text-muted">{t.signIn}</p>
  const problem = error ?? (status?.error ? text(status.error, t.errors.unknown) : undefined)
  const date = (iso: string) => new Intl.DateTimeFormat(intlLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))
  const number = (n: number) => new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 1 }).format(n)

  return (
    <div className="flex flex-col gap-3">
      <p className="font-sans text-[12px] text-text-secondary">{t.hint}</p>

      {status && !status.on && status.exists === false && (
        <button type="button" disabled={busy} onClick={() => void turnOn()} className={cn(primaryButton, 'self-start')}>
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Cloud size={13} />} {t.turnOn}
        </button>
      )}
      {status && !status.on && status.exists && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void turnOn(typed)
          }}
        >
          <label className="font-sans text-[12px] text-text-secondary" htmlFor="memory-key">
            {t.enterKey}
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id="memory-key"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
              spellCheck={false}
              autoComplete="off"
              className="min-w-0 flex-1 rounded-md border border-hud/70 bg-void/40 px-3 py-2 font-mono text-[12.5px] uppercase text-text-primary outline-none placeholder:text-text-muted/60 focus:border-cyan/60"
            />
            <button type="submit" disabled={busy || !typed.trim()} className={primaryButton}>
              {t.join}
            </button>
          </div>
        </form>
      )}

      {status?.on && (
        <>
          <div className="space-y-0.5 font-mono text-[11px] text-text-muted">
            <p>{status.syncing ? t.syncing : status.syncedAt ? t.last(date(status.syncedAt)) : t.never}</p>
            {status.quota > 0 && <p>{t.used(number(status.used / MB), number(status.quota / MB))}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy || status.syncing} onClick={() => void sync()} className={quietButton}>
              <RefreshCw size={13} className={status.syncing ? 'animate-spin' : undefined} /> {t.now}
            </button>
            <button type="button" aria-expanded={!!key} onClick={() => (key ? setKey(undefined) : void run(showKey))} className={quietButton}>
              <KeyRound size={13} /> {t.key}
            </button>
            <button type="button" disabled={busy} onClick={() => void turnOff()} className={quietButton}>
              <CloudOff size={13} /> {t.turnOff}
            </button>
          </div>
        </>
      )}

      {key && (
        <div className="space-y-2 rounded-md border border-hud/70 p-2.5">
          <p className="font-sans text-[12px] text-text-secondary">{t.keyHint}</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 select-all break-all font-mono text-[13px] text-text-primary">{key}</code>
            <button type="button" aria-label={t.copyKey} title={t.copyKey} onClick={() => void navigator.clipboard.writeText(key)} className={cn(quietButton, small)}>
              <Copy size={13} />
            </button>
          </div>
        </div>
      )}

      {problem && (
        <div role="alert" className="space-y-2 rounded-md border border-amber/40 bg-amber/6 p-2.5">
          <p className="font-sans text-[12.5px] text-text-primary">{status?.error === 'many-gone' && !error ? t.manyGone(status.gone ?? 0) : problem}</p>
          {!error && status?.error === 'many-gone' && (
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => void sync('restore')} className={cn(primaryButton, small)}>
                {t.restore}
              </button>
              <button type="button" disabled={busy} onClick={() => void sync('delete')} className={cn(quietButton, small)}>
                {t.deleteAll}
              </button>
            </div>
          )}
          {!error && status?.error === 'other-folder' && (
            <button type="button" disabled={busy} onClick={() => void sync('this-folder')} className={cn(primaryButton, small)}>
              {t.thisFolder}
            </button>
          )}
        </div>
      )}

      {status && status.copies.length > 0 && (
        <div className="font-sans text-[12px] text-text-secondary">
          <p>{t.copies}</p>
          <ul className="mt-1 list-disc pl-5 font-mono text-[11px] text-text-muted">
            {status.copies.map((path) => (
              <li key={path} className="break-all">
                {path}
              </li>
            ))}
          </ul>
        </div>
      )}
      {status && status.tooLarge.length > 0 && <p className="font-sans text-[12px] text-text-muted">{t.tooLarge(status.tooLarge.join(', '))}</p>}

      {status?.exists &&
        (asking ? (
          <div role="alertdialog" aria-label={t.deleteCloud} className="space-y-2 rounded-md border border-danger/40 p-2.5">
            <p className="font-sans text-[12.5px] text-text-primary">{t.deleteCloudAsk}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => void turnOff(true)} className={cn(quietButton, small, 'border-danger/50! text-danger!')}>
                {t.deleteCloud}
              </button>
              <button type="button" onClick={() => setAsking(false)} className={cn(quietButton, small)}>
                {all.common.cancel}
              </button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={() => setAsking(true)} className="self-start font-sans text-[12px] text-text-muted underline-offset-2 hover:text-text-primary hover:underline">
            {status.on ? t.deleteCloud : t.lostKey}
          </button>
        ))}
    </div>
  )
}
