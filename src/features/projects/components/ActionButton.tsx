import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/cn'

/**
 * A project action: a button — or, with `href`, a link that opens in the
 * browser. `iconOnly` shows just the icon; its label then names it for
 * screen readers and in the tooltip.
 */
export function ActionButton({
  icon: Icon,
  label,
  title,
  onClick,
  href,
  expanded,
  disabled,
  danger,
  iconOnly,
  spin
}: {
  icon: LucideIcon
  label: string
  title?: string
  onClick?: () => void
  href?: string
  /** Opens a menu: whether it is open. */
  expanded?: boolean
  disabled?: boolean
  danger?: boolean
  iconOnly?: boolean
  /** The icon turns (something is under way). */
  spin?: boolean
}) {
  const className = cn(
    'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-hud/60 bg-panel font-sans text-[12.5px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-45',
    iconOnly ? 'w-8' : 'px-3',
    danger ? 'text-text-secondary hover:border-danger/50 hover:bg-danger/6 hover:text-danger' : 'text-text-primary hover:bg-elevated'
  )
  const named = iconOnly ? { 'aria-label': label, title: title ?? label } : { title }
  const body = (
    <>
      <Icon size={iconOnly ? 15 : 14} strokeWidth={1.8} className={cn('shrink-0', spin && 'animate-spin', !iconOnly && !danger && 'text-text-secondary')} />
      {!iconOnly && label}
    </>
  )
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" {...named} className={className}>
      {body}
    </a>
  ) : (
    <button type="button" {...named} aria-expanded={expanded} onClick={onClick} disabled={disabled} className={className}>
      {body}
    </button>
  )
}
