import { create } from 'zustand'
import { ipc, isDesktop, onEvent } from '@shared/ipc/client'
import type { PasswordPrompts, PasswordStatus } from '@shared/types/passwords'

interface PasswordsState {
  status: PasswordStatus | null
  /** What the browser's bars ask: saved logins for a tab's form, logins to save. */
  prompts: PasswordPrompts
  /** Loads both and follows them (the desktop only — passwords never leave it); returns the unsubscribe. */
  connect: () => () => void
}

/** The desktop's password manager, as the UI sees it: locked or open, and the browser's questions. */
export const usePasswords = create<PasswordsState>((set) => ({
  status: null,
  prompts: { logins: [], offers: [] },

  connect: () => {
    if (!isDesktop()) return () => {}
    ipc('passwords:status').then(
      (status) => set({ status }),
      () => {}
    )
    ipc('passwords:prompts').then(
      (prompts) => set({ prompts }),
      () => {}
    )
    const offs = [onEvent('passwords:changed', (status) => set({ status })), onEvent('passwords:prompts', (prompts) => set({ prompts }))]
    return () => offs.forEach((off) => off())
  }
}))

/** A password error in the UI's language (the core's own words where there is none). */
export function passwordError(err: unknown, errors: Record<string, string>, fallback: (err: unknown) => string): string {
  const code = (err as { code?: unknown }).code
  return (typeof code === 'string' && errors[code]) || fallback(err)
}
