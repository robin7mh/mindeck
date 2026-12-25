/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * Login forms in the browser's pages, as the tabs' preload sees them (in its
 * isolated world, beside the page's own scripts): whether a page asks for a
 * login, what a sent login was, and typing a saved one in. Pure DOM — the
 * preload carries the messages (`browserPage.ts`), the host checks whose page
 * it is (`host.ts`).
 */

/** Page → Mindeck: what a login form did. */
export const LOGIN_CHANNEL = 'mindeck-page:login'
/** Mindeck → page: a saved login to type in. */
export const FILL_CHANNEL = 'mindeck-page:fill'

export interface LoginMessage {
  /** `gone`: the page's login form went away (a script took it off: signed in, or another step). */
  kind: 'form' | 'gone' | 'identifier' | 'submit'
  username?: string
  password?: string
}

const KINDS = new Set(['form', 'gone', 'identifier', 'submit'])
const MAX_FIELD = 4096

/** Whether a message from a page is one the host may pass on (a page can't send others, but still). */
export function isLoginMessage(msg: unknown): msg is LoginMessage {
  if (!msg || typeof msg !== 'object') return false
  const m = msg as Record<string, unknown>
  const field = (v: unknown) => v === undefined || (typeof v === 'string' && v.length <= MAX_FIELD)
  return KINDS.has(m.kind as string) && field(m.username) && field(m.password)
}

/** Names that mean "your user name" where a page doesn't say so with autocomplete. */
const USER_NAMES = /^(user(name)?|login|email|e-mail|identifier(id)?|loginfmt|account|session\[login\]|login_field)$/i
const TEXT_TYPES = new Set(['text', 'email', 'tel', ''])

function tokens(el: HTMLInputElement): string[] {
  return (el.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/)
}

/** A field someone can type into right now — not hidden, disabled or kept out of reach for robots. */
export function usable(el: HTMLInputElement): boolean {
  if (el.disabled || el.readOnly || el.type === 'hidden' || el.tabIndex < 0 || el.getAttribute('aria-hidden') === 'true') return false
  const style = el.ownerDocument.defaultView!.getComputedStyle(el)
  if (style.display === 'none' || style.visibility === 'hidden') return false
  // Chromium knows whether it is really on screen (in a closed <details>, under display: none further up).
  return typeof el.checkVisibility === 'function' ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true
}

function inputs(scope: ParentNode): HTMLInputElement[] {
  return [...scope.querySelectorAll('input')].filter(usable)
}

/** A user-name field by what it says it is. */
function namesUser(el: HTMLInputElement): boolean {
  return tokens(el).includes('username') || (TEXT_TYPES.has(el.type) && (USER_NAMES.test(el.name) || USER_NAMES.test(el.id)))
}

export interface LoginFields {
  username?: HTMLInputElement
  password?: HTMLInputElement
  /** Every password field (a sign-up's or a change's new ones too). */
  passwords: HTMLInputElement[]
}

/** The login fields of a page — within `scope` (a form) when given. */
export function loginFields(doc: Document, scope?: ParentNode): LoginFields {
  const all = inputs(scope ?? doc)
  const passwords = all.filter((el) => el.type === 'password')
  const current = passwords.find((el) => !tokens(el).includes('new-password'))
  const before = current ? all.slice(0, all.indexOf(current)) : all
  const texts = before.filter((el) => TEXT_TYPES.has(el.type))
  // Said so (autocomplete, a telling name); otherwise the text field right before the password.
  const username = texts.find(namesUser) ?? (current ? texts.find((el) => el.type === 'email') ?? texts.at(-1) : undefined)
  return { username, password: current, passwords }
}

/** Whether the page asks for a login: a password field, or a sign-in's first page (only the user name). */
export function asksForLogin(doc: Document): boolean {
  const { username, password } = loginFields(doc)
  return !!password || (!!username && namesUser(username))
}

/**
 * What a login sent from `scope` was: the password (on a sign-up or a change
 * the new one), the user name — or only the user name on a sign-in's first page.
 */
export function readLogin(doc: Document, scope?: ParentNode): { username: string; password: string } | null {
  const { username, passwords } = loginFields(doc, scope)
  const filled = passwords.filter((el) => el.value)
  const fresh = filled.filter((el) => tokens(el).includes('new-password'))
  const password = (fresh.length ? fresh : filled).at(-1)?.value ?? ''
  const user = username?.value.trim() ?? ''
  if (!password && !(user && username && namesUser(username))) return null
  return { username: user, password }
}

/** Types a value the way a person does: the page's own scripts (React's too) see the change. */
function type(el: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

/** Types a saved login into the page's form; false when the page has no field for it. */
export function fillLogin(doc: Document, login: { username: string; password: string }): boolean {
  const { username, password } = loginFields(doc)
  if (!username && !password) return false
  if (username && login.username) type(username, login.username)
  if (password) {
    type(password, login.password)
    password.focus()
  } else username?.focus()
  return true
}

/** How long the page may change before Mindeck looks for a login form again. */
const SETTLE_MS = 300

/**
 * Tells Mindeck what the page's login forms do: once a page shows one (also
 * one a script adds later) and once it is gone again, and each login sent — by a form's submit, a
 * click on its button, or Enter. Returns a function that stops watching.
 */
export function watchLogins(doc: Document, send: (msg: LoginMessage) => void): () => void {
  const win = doc.defaultView!
  let shown = false
  let lastSent = ''
  let timer: number | undefined
  const look = () => {
    timer = undefined
    const asks = asksForLogin(doc)
    if (asks !== shown) send({ kind: asks ? 'form' : 'gone' })
    shown = asks
  }
  const soon = () => {
    if (timer === undefined) timer = win.setTimeout(look, SETTLE_MS)
  }
  const sent = (scope: ParentNode | undefined) => {
    const login = readLogin(doc, scope)
    if (!login) return
    const key = `${login.username}\n${login.password}`
    if (key === lastSent) return
    lastSent = key
    send(login.password ? { kind: 'submit', username: login.username, password: login.password } : { kind: 'identifier', username: login.username })
  }
  const formOf = (el: Element) => el.closest('form') ?? undefined
  const onSubmit = (e: Event) => sent(e.target as HTMLFormElement)
  const onKey = (e: KeyboardEvent) => {
    const el = e.target as Element
    if (e.key === 'Enter' && el instanceof win.HTMLInputElement) sent(formOf(el))
  }
  const onClick = (e: MouseEvent) => {
    const button = e.target instanceof win.Element ? e.target.closest('button, input[type=submit], input[type=image], [role=button]') : null
    if (button) sent(formOf(button))
  }
  const observer = new win.MutationObserver(soon)
  observer.observe(doc, { childList: true, subtree: true, attributes: true, attributeFilter: ['type', 'style', 'class', 'hidden', 'disabled'] })
  doc.addEventListener('submit', onSubmit, true)
  doc.addEventListener('keydown', onKey, true)
  doc.addEventListener('click', onClick, true)
  look()
  return () => {
    observer.disconnect()
    win.clearTimeout(timer)
    doc.removeEventListener('submit', onSubmit, true)
    doc.removeEventListener('keydown', onKey, true)
    doc.removeEventListener('click', onClick, true)
  }
}
