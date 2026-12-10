import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/cn'

/**
 * The building blocks of a project's page: a titled card, a fact on it (what
 * it is on the left, its value on the right), a chip for a token (framework,
 * script, config file) and a figure (files, folders, dependencies).
 */

export const chip = 'inline-flex items-center gap-1 rounded-md bg-elevated px-2 py-0.5 font-mono text-[11.5px] text-text-secondary'

/** A small, borderless action beside a card's title. */
export const quietButton =
  'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 font-sans text-[12px] font-medium text-text-secondary transition-colors hover:bg-elevated hover:text-text-primary disabled:pointer-events-none disabled:opacity-50'

/** A titled card; `aside` sits right of the title. */
export function Section({
  icon: Icon,
  title,
  aside,
  className,
  children
}: {
  icon: LucideIcon
  title: string
  aside?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <section className={cn('flex min-w-0 flex-col rounded-lg border border-hud/45 bg-panel', className)}>
      <header className="flex min-h-11 flex-wrap items-center gap-x-2.5 gap-y-1 px-4 pt-2.5">
        <Icon size={15} strokeWidth={1.8} className="shrink-0 text-text-muted" />
        <h3 className="font-sans text-[13.5px] font-semibold text-text-primary">{title}</h3>
        {aside}
      </header>
      <div className="min-w-0 px-4 pb-4 pt-1">{children}</div>
    </section>
  )
}

/** One fact on a card, inside a `<dl>`; in a narrow page the label sits above its value. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 border-t border-hud/35 py-2.5 first:border-t-0 first:pt-1.5 last:pb-0 @md:flex-row @md:items-baseline @md:gap-4">
      <dt className="shrink-0 font-sans text-[12.5px] text-text-secondary @md:w-28">{label}</dt>
      <dd className="min-w-0 flex-1 font-sans text-[13px] text-text-primary">{children}</dd>
    </div>
  )
}

/** A figure with what it counts, and an optional line under it. */
export function Stat({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="min-w-0 rounded-md bg-elevated/60 px-3 py-2.5">
      <p className="font-sans text-[18px] font-semibold leading-tight tracking-[-0.01em] text-text-primary tabular-nums">{value}</p>
      <p className="mt-0.5 truncate font-sans text-[12px] text-text-secondary">{label}</p>
      {hint && <p className="truncate font-sans text-[11.5px] text-text-muted">{hint}</p>}
    </div>
  )
}
