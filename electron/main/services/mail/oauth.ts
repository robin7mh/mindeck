import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { MailOAuthProvider } from '@shared/types/mail'
import { mailError } from '@shared/mail/errors'

/** Mindeck's registration with a provider. Google's "Desktop app" clients have a secret that is none (RFC 8252 §8.5). */
export interface OAuthClient {
  id: string
  secret?: string
}
export type OAuthClients = Partial<Record<MailOAuthProvider, OAuthClient>>

export interface OAuthTokens {
  accessToken: string
  /** Epoch ms. */
  expiresAt: number
  /** Kept for the next access token; a new one takes the old one's place. */
  refreshToken?: string
}

interface Endpoints {
  authorize: string
  token: string
  revoke?: string
  scope: string
  /** The loopback name the provider's registration takes, with any port. */
  host: '127.0.0.1' | 'localhost'
  extra: Record<string, string>
}

const ENDPOINTS: Record<MailOAuthProvider, Endpoints> = {
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    revoke: 'https://oauth2.googleapis.com/revoke',
    scope: 'openid email https://mail.google.com/',
    host: '127.0.0.1',
    // Always a refresh token, also for an account signed in here before.
    extra: { access_type: 'offline', prompt: 'consent' }
  },
  microsoft: {
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'openid email profile offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send',
    host: 'localhost',
    extra: { prompt: 'select_account' }
  }
}

/** How long the browser may take. */
export const SIGN_IN_MS = 5 * 60_000
const REQUEST_MS = 20_000
/** A token is renewed this long before it ends. */
const EARLY_MS = 2 * 60_000
/** The provider wants the user again: revoked, expired, the password changed, a new policy. */
const AGAIN = new Set(['invalid_grant', 'interaction_required', 'consent_required', 'login_required'])

const PAGE = {
  de: { done: 'Angemeldet', text: 'Du kannst dieses Fenster schließen und zu Mindeck zurückgehen.', failed: 'Nicht angemeldet', why: 'Geh zurück zu Mindeck und versuche es noch einmal.' },
  en: { done: 'Signed in', text: 'You can close this window and go back to Mindeck.', failed: 'Not signed in', why: 'Go back to Mindeck and try again.' }
}

function page(locale: 'de' | 'en', ok: boolean): string {
  const t = PAGE[locale]
  return `<!doctype html><html lang="${locale}"><meta charset="utf-8"><title>Mindeck</title><meta name="color-scheme" content="light dark"><style>body{font:16px system-ui;display:grid;place-content:center;min-height:90vh;text-align:center}</style><h1>${ok ? t.done : t.failed}</h1><p>${ok ? t.text : t.why}</p></html>`
}

async function post(url: string, fields: Record<string, string>, fetcher: typeof fetch): Promise<Record<string, unknown>> {
  let res: Response
  try {
    res = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams(fields).toString(), redirect: 'error', signal: AbortSignal.timeout(REQUEST_MS) })
  } catch (err) {
    throw mailError((err as Error).name === 'TimeoutError' ? 'mail-timeout' : 'mail-unreachable', (err as Error).message)
  }
  const body = ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>
  if (res.ok) return body
  const words = String(body.error_description ?? body.error ?? `HTTP ${res.status}`).split(/\r?\n/)[0]
  throw mailError(AGAIN.has(String(body.error)) ? 'mail-signin' : 'mail-server', words)
}

function tokensOf(body: Record<string, unknown>, now: number): OAuthTokens {
  if (typeof body.access_token !== 'string') throw mailError('mail-server', 'The provider sent no access token')
  const seconds = Number(body.expires_in)
  return {
    accessToken: body.access_token,
    expiresAt: now + (seconds > 0 ? seconds : 3600) * 1000,
    ...(typeof body.refresh_token === 'string' ? { refreshToken: body.refresh_token } : {})
  }
}

/** Whose account it is, from the ID token (it came straight from the provider over TLS: its signature adds nothing). */
export function emailOf(idToken: unknown): string | undefined {
  try {
    const claims = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8')) as Record<string, unknown>
    return [claims.email, claims.preferred_username].find((v): v is string => typeof v === 'string' && /^[^\s@]+@[^\s@]+$/.test(v))
  } catch {
    return undefined
  }
}

export interface SignInRequest {
  provider: MailOAuthProvider
  client: OAuthClient
  /** Filled in at the provider. */
  email?: string
  /** Opens the system browser (providers refuse embedded ones). */
  open: (url: string) => Promise<void>
  fetch: typeof fetch
  locale: 'de' | 'en'
  signal: AbortSignal
  now: () => number
}

export interface SignedIn {
  email: string
  tokens: OAuthTokens & { refreshToken: string }
}

/**
 * "Sign in with …" (RFC 8252): the provider's page in the system browser, its answer to a
 * server on this machine's loopback that lives only as long, protected by `state` and PKCE.
 */
export async function signIn(req: SignInRequest): Promise<SignedIn> {
  const at = ENDPOINTS[req.provider]
  const state = randomBytes(24).toString('base64url')
  const verifier = randomBytes(48).toString('base64url')
  let answer!: (code: string) => void
  let refuse!: (err: Error) => void
  const answered = new Promise<string>((resolve, reject) => ((answer = resolve), (refuse = reject)))
  // Refused before anyone waits for it (the browser didn't open): told below all the same.
  answered.catch(() => {})
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://127.0.0.1')
    const code = url.searchParams.get('code')
    // Anything else on this machine that asks (a favicon, a port scan) gets nothing and ends nothing.
    if (request.method !== 'GET' || url.pathname !== '/' || url.searchParams.get('state') !== state) return void response.writeHead(404).end()
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", connection: 'close' }).end(page(req.locale, !!code))
    if (code) answer(code)
    else refuse(mailError(url.searchParams.get('error') === 'access_denied' ? 'mail-signin-cancelled' : 'mail-server', url.searchParams.get('error_description') ?? url.searchParams.get('error') ?? 'No answer'))
  })
  const cancel = (): void => refuse(mailError('mail-signin-cancelled', 'The sign-in was cancelled'))
  const timer = setTimeout(() => refuse(mailError('mail-timeout', 'Nobody signed in')), SIGN_IN_MS)
  req.signal.addEventListener('abort', cancel, { once: true })
  if (req.signal.aborted) cancel()
  try {
    await listen(server)
    const redirect = `http://${at.host}:${(server.address() as AddressInfo).port}`
    const url = new URL(at.authorize)
    const query = { client_id: req.client.id, redirect_uri: redirect, response_type: 'code', scope: at.scope, state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', ...at.extra, ...(req.email ? { login_hint: req.email } : {}) }
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v)
    await req.open(url.toString())
    const code = await answered
    const body = await post(at.token, { grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: req.client.id, ...(req.client.secret ? { client_secret: req.client.secret } : {}), code_verifier: verifier }, req.fetch)
    const tokens = tokensOf(body, req.now())
    const email = emailOf(body.id_token)
    if (!email || !tokens.refreshToken) throw mailError('mail-server', 'The provider did not say whose account this is')
    return { email, tokens: { ...tokens, refreshToken: tokens.refreshToken } }
  } finally {
    clearTimeout(timer)
    req.signal.removeEventListener('abort', cancel)
    server.close()
  }
}

function listen(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
}

export interface TokenDeps {
  clients: OAuthClients
  fetch: typeof fetch
  now: () => number
  /** The account's refresh token, from the secrets — and where a new one goes. */
  load(accountId: string): Promise<string | undefined>
  save(accountId: string, refreshToken: string): Promise<void>
}

/** Access tokens, in memory only: renewed before they end, one request at a time per account (each may change the refresh token). */
export class OAuthSessions {
  private tokens = new Map<string, OAuthTokens>()
  private running = new Map<string, Promise<string | undefined>>()

  constructor(private readonly deps: TokenDeps) {}

  /** Just signed in. */
  set(accountId: string, tokens: OAuthTokens): void {
    this.tokens.set(accountId, tokens)
  }

  forget(accountId: string): void {
    this.tokens.delete(accountId)
  }

  /** `fresh`: the last one was refused. Undefined when the refresh token isn't available (the keychain is locked). */
  access(accountId: string, provider: MailOAuthProvider, fresh = false): Promise<string | undefined> {
    const running = this.running.get(accountId)
    if (running) return running
    const known = this.tokens.get(accountId)
    if (known && !fresh && known.expiresAt - EARLY_MS > this.deps.now()) return Promise.resolve(known.accessToken)
    const run = this.renew(accountId, provider).finally(() => this.running.delete(accountId))
    this.running.set(accountId, run)
    return run
  }

  private async renew(accountId: string, provider: MailOAuthProvider): Promise<string | undefined> {
    const client = this.deps.clients[provider]
    if (!client) throw mailError('mail-signin', `This Mindeck can’t sign in with ${provider}`)
    const refreshToken = await this.deps.load(accountId)
    if (refreshToken === undefined) return undefined
    const at = ENDPOINTS[provider]
    const body = await post(at.token, { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: client.id, ...(client.secret ? { client_secret: client.secret } : {}) }, this.deps.fetch)
    const tokens = tokensOf(body, this.deps.now())
    this.tokens.set(accountId, tokens)
    if (tokens.refreshToken && tokens.refreshToken !== refreshToken) await this.deps.save(accountId, tokens.refreshToken)
    return tokens.accessToken
  }
}

/** The account goes: the provider forgets Mindeck's access, too, where it can be told (Google). Never fails. */
export async function revoke(provider: MailOAuthProvider, refreshToken: string, fetcher: typeof fetch): Promise<void> {
  const url = ENDPOINTS[provider].revoke
  if (url) await post(url, { token: refreshToken }, fetcher).catch(() => {})
}
