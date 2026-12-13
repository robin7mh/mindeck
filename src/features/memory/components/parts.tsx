import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/cn'

/**
 * Memory's small building blocks: a compact segmented control, the icon
 * button, the bordered button and the popover look — so the header, the note
 * list, the note and the graph read alike (and like Settings and Projects).
 */

/** An icon-only button (its label goes in `aria-label` and `title`). */
export const iconButton =
  'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-elevated hover:text-text-primary disabled:pointer-events-none disabled:opacity-40'

/** A bordered icon-only button, as tall as the bordered ones (Insert template, Trash). */
export const squareButton =
  'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-hud/60 bg-panel text-text-muted transition-colors hover:bg-elevated hover:text-text-primary'

/** A bordered button next to the primary one (Today, Load from disk …). */
export const quietButton =
  'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-hud/60 bg-panel px-2.5 font-sans text-[12.5px] font-medium text-text-primary transition-colors hover:bg-elevated'

/** The accent button (New note, Keep mine). */
export const primaryButton =
  'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap bg-cyan px-3 font-sans text-[12.5px] font-semibold text-void transition-[filter] hover:brightness-110'

/** A menu or a small dialog that opens from a button. */
export const popover = 'z-30 rounded-lg border border-hud/60 bg-panel shadow-panel'

/** One entry in such a menu. */
export const menuItem =
  'flex w-full items-center gap-2 px-3 py-1.5 text-left font-sans text-[12.5px] text-text-secondary transition-colors hover:bg-elevated hover:text-text-primary'

export interface SegmentOption<T extends string> {
  id: T
  label: string
  /** The tooltip (the label when not given). */
  title?: string
  icon: LucideIcon
}

/**
 * A few choices, one of them on (Graph / Note, Live / Source / Read). The
 * labels can hide in a narrow pane (`labelClassName`); the icon, the tooltip
 * and the accessible name stay.
 */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  labelClassName
}: {
  label: string
  value: T
  options: SegmentOption<T>[]
  onChange: (value: T) => void
  labelClassName?: string
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex h-8 shrink-0 items-center gap-0.5 rounded-lg border border-hud/50 bg-surface p-0.5">
      {options.map(({ id, label: text, title, icon: Icon }) => {
        const on = value === id
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={text}
            title={title ?? text}
            onClick={() => onChange(id)}
            className={cn(
              'inline-flex h-[26px] items-center gap-1.5 rounded-md px-2 font-sans text-[12.5px] transition-colors',
              on ? 'bg-panel font-medium text-text-primary shadow-[0_1px_2px_rgb(0_0_0/0.25)]' : 'text-text-muted hover:text-text-primary'
            )}
          >
            <Icon size={14} strokeWidth={1.8} className={cn('shrink-0', on && 'text-cyan')} />
            <span className={labelClassName}>{text}</span>
          </button>
        )
      })}
    </div>
  )
}
