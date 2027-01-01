// Mindeck's password manager, modelled on Apple's Passwords app: logins with
// their sites, verification codes, a security check, and "Recently deleted".
// Pure module (no DOM/Node/Electron) so it compiles under every tsconfig.

/** A saved login. */
export interface PasswordEntry {
  id: string
  /** What the list shows: the site's name unless the user named it. */
  title: string
  /** The addresses it signs in to (the first one is shown). */
  urls: string[]
  username: string
  password: string
  notes: string
  /** The verification-code setup key (an `otpauth://` address or the bare key), when the account has one. */
  otp?: string
  created: number
  updated: number
  /** In "Recently deleted" since then — gone for good DELETED_DAYS later. */
  deleted?: number
}

/** A login as the lists show it: no password, no notes, no setup key. */
export interface PasswordSummary {
  id: string
  title: string
  urls: string[]
  username: string
  hasOtp: boolean
  /** Short, plain or well known (isWeakPassword). */
  weak: boolean
  /** The same password as another login's. */
  reused: boolean
  updated: number
  deleted?: number
}

/** What a new or changed login is made of. */
export interface PasswordInput {
  /** Absent: a new login. */
  id?: string
  title: string
  urls: string[]
  username: string
  password: string
  notes: string
  otp?: string
}

export interface PasswordStatus {
  /** This Mindeck keeps passwords (the desktop app, with the system's keychain). */
  available: boolean
  /** Locked: the lists and passwords wait for Touch ID or the Mac's password. */
  locked: boolean
  /** Touch ID can unlock (else the Mac's login password). */
  touchId: boolean
  /** Saved logins, those in "Recently deleted" not counted. */
  count: number
  /** A paired device's own (absent on the desktop): it was set up for the passwords, so its key opens them. */
  enrolled?: boolean
  /** For a paired device: which store this is (its copy of the logins belongs to it). */
  store?: string
}

/** A paired device set up for the passwords (the desktop lists them, and can take a device's key back). */
export interface PasswordDevice {
  id: string
  name: string
  /** When it was set up. */
  added: number
}

/**
 * A device set up for the passwords: its key, given once — the device keeps it
 * behind its own Face ID or fingerprint and opens the passwords with it.
 */
export interface PasswordEnrollment {
  key: string
  status: PasswordStatus
}

/** A verification code, as it is now. */
export interface PasswordCode {
  id: string
  code: string
  /** Seconds each code lasts. */
  period: number
  /** When this one runs out (ms since the epoch). */
  expires: number
}

/** A browser tab shows a login form, and logins are saved for its site. */
export interface LoginPrompt {
  tabId: string
  site: string
  accounts: { id: string; username: string }[]
}

/** A login was just used in a tab that Mindeck does not have (or has with another password). */
export interface PasswordOffer {
  id: string
  tabId: string
  site: string
  username: string
  /** The login is saved with another password: update it. */
  update: boolean
}

/** What the browser's bars ask about the passwords. */
export interface PasswordPrompts {
  logins: LoginPrompt[]
  offers: PasswordOffer[]
}

export interface PasswordImport {
  added: number
  updated: number
  skipped: number
}

export type PasswordOfferAnswer = 'save' | 'never' | 'dismiss'

/** Days a deleted login stays in "Recently deleted". */
export const DELETED_DAYS = 30

/** A random whole number below `max`, evenly spread (no modulo bias). */
function randomBelow(max: number): number {
  const limit = Math.floor(0x1_0000_0000 / max) * max
  const box = new Uint32Array(1)
  do globalThis.crypto.getRandomValues(box)
  while (box[0] >= limit)
  return box[0] % max
}

const LOWER = 'abcdefghijkmnopqrstuvwxyz'
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const DIGITS = '23456789'

/**
 * A strong password the way Apple makes them: three groups of six, joined by
 * hyphens — small letters, with one capital and one digit somewhere in it
 * (`kozdyj-3Hupxy-ribvih`). No look-alikes (l, I, O, 0, 1).
 */
export function strongPassword(): string {
  const chars = Array.from({ length: 18 }, () => LOWER[randomBelow(LOWER.length)])
  const upper = randomBelow(18)
  let digit = randomBelow(17)
  if (digit >= upper) digit += 1
  chars[upper] = UPPER[randomBelow(UPPER.length)]
  chars[digit] = DIGITS[randomBelow(DIGITS.length)]
  return [chars.slice(0, 6), chars.slice(6, 12), chars.slice(12)].map((g) => g.join('')).join('-')
}

/** Second-level names under a country's domain that belong to it (example.co.uk is one site). */
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'ne', 'or'])

/**
 * The site an address belongs to — its domain without subdomains, so a login
 * for accounts.google.com also fits mail.google.com (as Apple's Passwords
 * does). Hosts without a domain (localhost, an IP address) keep their port.
 * '' when it is no web address.
 */
export function siteOf(url: string): string {
  let u: URL
  try {
    u = new URL(/^[a-z][a-z\d+.-]*:/i.test(url) ? url : `https://${url}`)
  } catch {
    return ''
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return ''
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  if (!host.includes('.') || /^[\d.]+$/.test(host)) return u.port ? `${host}:${u.port}` : host
  const labels = host.split('.')
  const keep = labels.length > 2 && labels.at(-1)!.length === 2 && SECOND_LEVEL.has(labels.at(-2)!) ? 3 : 2
  return labels.slice(-keep).join('.')
}

/** Whether a login saved for `urls` signs in on this page. */
export function signsInOn(urls: string[], page: string): boolean {
  const site = siteOf(page)
  return !!site && urls.some((u) => siteOf(u) === site)
}

/** A login's name where it has none: its website, as Apple's Passwords shows it (github.com, mail.example.com). */
export function titleFor(url: string): string {
  const host = siteOf(url) && new URL(url).hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '')
  return host || url
}

const COMMON = new Set([
  'password',
  'passwort',
  'qwerty',
  'qwertz',
  'letmein',
  'iloveyou',
  'admin',
  'welcome',
  'willkommen',
  'hallo',
  'monkey',
  'dragon',
  'football',
  'sunshine',
  'master',
  'abc123'
])

/**
 * A password that is easy to guess: shorter than 8, a well-known word (with
 * digits after it), only digits, the same character over and over, or under
 * 12 characters of one kind only.
 */
export function isWeakPassword(password: string): boolean {
  if (password.length < 8) return true
  const lower = password.toLowerCase()
  if (COMMON.has(lower.replace(/[\d!.?]+$/, ''))) return true
  if (/^\d+$/.test(password) || /^(.)\1+$/.test(password)) return true
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z\d]/].filter((r) => r.test(password)).length
  return kinds === 1 && password.length < 12
}

/** CSV rows (RFC 4180: quoted fields, doubled quotes, line breaks inside quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const src = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"'
        i++
      } else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += c
  }
  if (field || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((r) => r.some((f) => f.trim()))
}

/** Column names of the exports Mindeck reads: Apple's Passwords, Chrome, Firefox, Bitwarden, 1Password. */
const COLUMNS: Record<keyof Omit<PasswordInput, 'id' | 'urls'> | 'url', string[]> = {
  title: ['title', 'name'],
  url: ['url', 'login_uri', 'website', 'login url', 'origin', 'hostname'],
  username: ['username', 'login_username', 'user', 'login', 'email', 'user name'],
  password: ['password', 'login_password'],
  notes: ['notes', 'note', 'comments', 'extra'],
  otp: ['otpauth', 'otp', 'totp', 'login_totp', 'one-time password']
}

/** Logins from a password export (CSV with a header row); rows without user name and password are left out. */
export function importRows(text: string): { logins: Omit<PasswordInput, 'id'>[]; skipped: number } {
  const [header, ...rows] = parseCsv(text)
  if (!header) return { logins: [], skipped: 0 }
  const names = header.map((h) => h.trim().toLowerCase())
  const col = (field: keyof typeof COLUMNS) => names.findIndex((n) => COLUMNS[field].includes(n))
  const at = Object.fromEntries(Object.keys(COLUMNS).map((k) => [k, col(k as keyof typeof COLUMNS)])) as Record<keyof typeof COLUMNS, number>
  const logins: Omit<PasswordInput, 'id'>[] = []
  let skipped = 0
  for (const r of rows) {
    const get = (field: keyof typeof COLUMNS) => (at[field] >= 0 ? (r[at[field]] ?? '').trim() : '')
    const url = get('url')
    const username = get('username')
    const password = r[at.password] ?? ''
    if (at.password < 0 || (!password && !username)) {
      skipped++
      continue
    }
    const otp = get('otp')
    logins.push({ title: get('title') || titleFor(url), urls: url ? [url] : [], username, password, notes: get('notes'), ...(otp ? { otp } : {}) })
  }
  return { logins, skipped }
}

/** One CSV field, quoted when it must be. */
function csvField(value: string): string {
  return /[",\r\n]/.test(value) || /^\s|\s$/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

/** Logins as Apple's Passwords exports them (Title, URL, Username, Password, Notes, OTPAuth). */
export function exportCsv(entries: PasswordEntry[]): string {
  const lines = [['Title', 'URL', 'Username', 'Password', 'Notes', 'OTPAuth']]
  for (const e of entries) lines.push([e.title, e.urls[0] ?? '', e.username, e.password, e.notes, e.otp ?? ''])
  return lines.map((l) => l.map(csvField).join(',')).join('\n') + '\n'
}
