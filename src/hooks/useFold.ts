import { useState } from 'react'
import { usePaneNarrow } from '@/features/workspace/pane'

/** Whether a column shows — a per-device choice; storage can be unavailable, so never throw. */
export function readOpen(key: string): boolean {
  try {
    return localStorage.getItem(key) !== '0'
  } catch {
    return true
  }
}

export function writeOpen(key: string, open: boolean): void {
  try {
    localStorage.setItem(key, open ? '1' : '0')
  } catch {
    /* the choice just won't be remembered */
  }
}

/**
 * A column that folds away and remembers it. In a narrow pane it starts folded — it
 * would take the room of what it stands beside — and opening it there is not remembered.
 */
export function useFold(key: string): [boolean, () => void] {
  const [open, setOpen] = useState(() => readOpen(key))
  const narrow = usePaneNarrow()
  const [narrowOpen, setNarrowOpen] = useState(false)
  const toggle = () => {
    if (narrow) return setNarrowOpen(!narrowOpen)
    writeOpen(key, !open)
    setOpen(!open)
  }
  return [narrow ? narrowOpen : open, toggle]
}
