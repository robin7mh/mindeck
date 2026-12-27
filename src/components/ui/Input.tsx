import { forwardRef, type InputHTMLAttributes, type ReactNode } from 'react'
import { Loader2, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/cn'

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  /** Icon at the field's start. */
  icon?: LucideIcon
  /** Something at its end: a button, a shortcut, a count. */
  trailing?: ReactNode
  /** Working (a search running, a check): a spinner at the end. */
  loading?: boolean
  /** The value is wrong: a red edge, and `aria-invalid` for screen readers. */
  invalid?: boolean
  /** Classes of the field's frame (the input inside fills it). */
  className?: string
}

/**
 * Mindeck's text field: a frame with an optional icon and something at the end. Hover
 * strengthens the edge, focus draws the accent ring (it fades in, index.css `.ui-input`),
 * disabled dims it. Glass needs nothing of its own: the tokens carry it.
 */
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { icon: Icon, trailing, loading = false, invalid = false, disabled, className, ...rest },
  ref
) {
  return (
    <span
      className={cn(
        'ui-input flex h-9 min-w-0 items-center gap-2 rounded-md border border-hud/60 bg-surface px-3 hover:border-hud-strong/70 data-invalid:border-danger/70 data-invalid:hover:border-danger/70',
        className
      )}
      data-invalid={invalid || undefined}
      data-disabled={disabled || undefined}
    >
      {Icon && <Icon size={15} strokeWidth={1.75} className="shrink-0 text-text-muted" aria-hidden />}
      <input
        ref={ref}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-busy={loading || undefined}
        className="h-full min-w-0 flex-1 bg-transparent font-sans text-[13px] text-text-primary outline-hidden placeholder:text-text-muted disabled:cursor-not-allowed"
        {...rest}
      />
      {loading && <Loader2 size={14} className="shrink-0 animate-spin text-text-muted" aria-hidden />}
      {trailing}
    </span>
  )
})
