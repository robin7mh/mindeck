import { Hourglass } from 'lucide-react'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'
import { showModule } from '@/features/palette/reveal'
import { formatDuration, useCloud } from '../store'

/** From here on the top bar says how much of the trial is left; the last minutes stand out. */
export const TRIAL_WARN_SECONDS = 60 * 60
export const TRIAL_URGENT_SECONDS = 15 * 60

/** Top bar: the trial's last hour — so its end doesn't come as a surprise. Opens the profile, where the license is bought. */
export function TrialChip() {
  const t = useT()
  const status = useCloud((s) => s.status)
  const left = status?.enforced && status.allowed && status.license?.plan === 'trial' ? status.license.trialRemainingSeconds : Infinity
  if (left > TRIAL_WARN_SECONDS) return null
  return (
    <button
      type="button"
      onClick={() => showModule('account')}
      title={t.cloud.trialChipHint}
      className={cn(
        'flex h-7 items-center gap-1.5 rounded-full px-2.5 font-sans text-[12px] font-medium transition-colors',
        left <= TRIAL_URGENT_SECONDS ? 'bg-danger/12 text-danger hover:bg-danger/20' : 'bg-amber/12 text-amber hover:bg-amber/20'
      )}
    >
      <Hourglass size={13} />
      {t.cloud.trialLeft(formatDuration(left))}
    </button>
  )
}
