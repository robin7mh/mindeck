import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { Loader2, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/cn'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
export type ButtonSize = 'sm' | 'md'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  /** Icon in front of the label (a spinner takes its place while loading). */
  icon?: LucideIcon
  /** Working: a spinner, `aria-busy`, and no second click. */
  loading?: boolean
}

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'ui-button-primary bg-cyan font-semibold text-void',
  secondary: 'border border-hud/60 font-medium text-text-primary',
  ghost: 'font-medium text-text-secondary hover:text-text-primary',
  danger: 'border border-hud/60 font-medium text-danger hover:border-danger/50'
}

const SIZES: Record<ButtonSize, string> = {
  sm: 'h-7 gap-1.5 px-2.5 text-[12.5px]',
  md: 'h-9 gap-2 px-3.5 text-[13px]'
}

/**
 * Mindeck's button. Hover lights a layer over it and a press sinks it a little (opacity and
 * transform only, index.css `.ui-button`); focus shows the app's one ring; disabled and
 * loading take the clicks away. Glass needs nothing of its own: the tokens carry it.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon: Icon, loading = false, disabled, type = 'button', className, children, ...rest },
  ref
) {
  const iconSize = size === 'sm' ? 13 : 15
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn('ui-button inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-md font-sans', VARIANTS[variant], SIZES[size], className)}
      {...rest}
    >
      {loading ? <Loader2 size={iconSize} className="animate-spin" aria-hidden /> : Icon && <Icon size={iconSize} strokeWidth={1.9} aria-hidden />}
      {children}
    </button>
  )
})
