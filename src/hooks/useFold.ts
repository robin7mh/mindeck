import { useState } from 'react'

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

/** A column that folds away and remembers it. */
export function useFold(key: string): [boolean, () => void] {
  const [open, setOpen] = useState(() => readOpen(key))
  const toggle = () => {
    writeOpen(key, !open)
    setOpen(!open)
  }
  return [open, toggle]
}
