import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/cn'
import { useOverlay } from '@/lib/overlay'

interface ModalProps {
  open: boolean
  onClose: () => void
  /** The dialog's accessible name — or `labelledBy`, the id of its visible title. */
  label?: string
  labelledBy?: string
  children: ReactNode
  /** Classes of the dialog's panel (width, height, padding, layout). */
  className?: string
  /** A click beside the dialog closes it too. Off by default: in a form, a stray click would lose what was typed. */
  closeOnScrim?: boolean
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Mindeck's dialog: a panel over the dimmed window, the look the app's dialogs always had,
 * at the top of the page (a portal, so no pane frames it). Esc closes it (a click beside it
 * too, with `closeOnScrim`); Tab stays inside; focus goes to the control marked
 * `data-autofocus` (else the first) and back where it came from after. It counts as an
 * overlay, so the browser's page makes way for it. It fades in (opacity and transform only).
 */
export function Modal({ open, onClose, label, labelledBy, children, className, closeOnScrim = false }: ModalProps) {
  const panel = useRef<HTMLDivElement>(null)
  useOverlay(open)

  useEffect(() => {
    if (!open) return
    const before = document.activeElement as HTMLElement
    const first = panel.current!.querySelector<HTMLElement>('[data-autofocus]') ?? panel.current!.querySelector<HTMLElement>(FOCUSABLE)
    ;(first ?? panel.current!).focus()
    return () => before.focus()
  }, [open])

  if (!open) return null

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      onClose()
      return
    }
    if (e.key !== 'Tab') return
    const items = [...panel.current!.querySelectorAll<HTMLElement>(FOCUSABLE)]
    if (!items.length) {
      e.preventDefault()
      return
    }
    const [first, last] = [items[0], items[items.length - 1]]
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }

  return createPortal(
    <div
      className="ui-fade-in fixed inset-0 z-50 flex items-center justify-center bg-void/70 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (closeOnScrim && e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        aria-labelledby={labelledBy}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className={cn('panel ui-modal-in flex w-full max-w-lg flex-col outline-hidden', className)}
      >
        {children}
      </div>
    </div>,
    document.body
  )
}
