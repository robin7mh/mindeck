import { DELETED_DAYS, isWeakPassword, titleFor, type PasswordCode, type PasswordEntry, type PasswordInput, type PasswordSummary } from '../types/passwords'
import { parseOtp, totp } from './otp'

// What the desktop's store and the phone's copy do with logins in the same way.

const DAY_MS = 86_400_000

/** Changes with every change of a login: whoever wants to write over it says which one they know. */
export const versionOf = (e: Pick<PasswordEntry, 'updated' | 'deleted'>): string => `${e.updated}:${e.deleted ?? 0}`

/** As the lists show them, by name — with the security check's findings. */
export function summarize(entries: PasswordEntry[]): PasswordSummary[] {
  const uses = new Map<string, number>()
  for (const e of entries) if (!e.deleted && e.password) uses.set(e.password, (uses.get(e.password) ?? 0) + 1)
  return entries
    .map((e) => ({
      id: e.id,
      title: e.title,
      urls: [...e.urls],
      username: e.username,
      hasOtp: !!e.otp,
      weak: !!e.password && isWeakPassword(e.password),
      reused: !e.deleted && !!e.password && uses.get(e.password)! > 1,
      updated: e.updated,
      ...(e.deleted ? { deleted: e.deleted } : {})
    }))
    .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || a.username.localeCompare(b.username))
}

/** A login as the form gave it: a new one, or `old` changed. */
export function withInput(input: PasswordInput, now: number, old: PasswordEntry | undefined, newId: () => string): PasswordEntry {
  const otp = input.otp?.trim()
  if (otp && !parseOtp(otp)) throw Object.assign(new Error('That is no verification-code setup key'), { code: 'passwords-otp' })
  const urls = input.urls.map((u) => u.trim()).filter(Boolean)
  return {
    id: old?.id ?? newId(),
    title: input.title.trim() || (urls[0] ? titleFor(urls[0]) : input.username),
    urls,
    username: input.username.trim(),
    password: input.password,
    notes: input.notes,
    ...(otp ? { otp } : {}),
    created: old?.created ?? now,
    updated: now,
    ...(old?.deleted ? { deleted: old.deleted } : {})
  }
}

/** The verification codes as they are now. */
export function codesOf(entries: PasswordEntry[], now: number): PasswordCode[] {
  return entries.flatMap((e) => {
    const setup = !e.deleted && e.otp ? parseOtp(e.otp) : undefined
    return setup ? [{ id: e.id, ...totp(setup, now), period: setup.period }] : []
  })
}

/** Without those whose DELETED_DAYS in "Recently deleted" are over. */
export const stillKept = (entries: PasswordEntry[], now: number): PasswordEntry[] => entries.filter((e) => !e.deleted || e.deleted > now - DELETED_DAYS * DAY_MS)
