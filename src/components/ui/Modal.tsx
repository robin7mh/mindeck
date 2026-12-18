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
  /** Classes of the dialog's panel (width, padding). */
  className?: string
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Mindeck's dialog: a panel over a dimmed window, at the top of the page (a portal, so no
 * pane frames it and Glass can blur what lies behind it). Esc or a click beside it closes
 * it; Tab stays inside; focus goes to its first control and back where it came from after.
 * It counts as an overlay, so the browser's page makes way for it.
 */
export function Modal({ open, onClose, label, labelledBy, children, className }: ModalProps) {
  const panel = useRef<HTMLDivElement>(null)
  useOverlay(open)

  useEffect(() => {
    if (!open) return
    const before = document.activeElement as HTMLElement
    const first = panel.current!.querySelector<HTMLElement>(FOCUSABLE)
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
      className="ui-fade-in fixed inset-0 z-90 flex items-start justify-center bg-void/50 px-4 pt-[12vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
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
        className={cn('glass-surface ui-modal-in relative w-[min(480px,92vw)] rounded-lg border border-hud/50 bg-panel p-5 shadow-2xl shadow-black/40 outline-hidden', className)}
      >
        {children}
      </div>
    </div>,
    document.body
  )
}
