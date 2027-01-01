import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MailDiscovery } from '@shared/types/mail'
import { mailClients, mailClientsDefine } from '../../../../electron/main/services/mail/clients'
import { MailService, type MailServiceDeps } from '../../../../electron/main/services/mail/MailService'
import { emailOf, OAuthSessions, revoke, SIGN_IN_MS, signIn, type SignInRequest } from '../../../../electron/main/services/mail/oauth'
import { providerByOAuth } from '../../../../electron/main/services/mail/providers'
import { FakeMailServer } from './fakeServer'

const jwt = (claims: object): string => ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.')

/** Google or Microsoft, as far as signing in goes: a browser that answers the redirect, a token endpoint that checks PKCE and rotates. */
class FakeProvider {
  email = 'max@gmail.com'
  /** The page asked for last, and what the "user" does there. */
  url?: URL
  user: 'agrees' | 'refuses' | 'walks away' = 'agrees'
  pages: { status: number; text: string }[] = []
  requests: { url: string; body: Record<string, string> }[] = []
  refreshTokens = new Set<string>()
  access = 0
  /** The next answer of the token endpoint instead. */
  next?: () => Response | Promise<Response>
  onAccess: (token: string) => void = () => {}

  async get(params: Record<string, string>, path = '/', method = 'GET'): Promise<{ status: number; text: string }> {
    const back = new URL(path, this.url!.searchParams.get('redirect_uri')!.replace('localhost', '127.0.0.1'))
    for (const [k, v] of Object.entries(params)) back.searchParams.set(k, v)
    const res = await fetch(back, { method })
    return { status: res.status, text: await res.text() }
  }

  open = async (url: string): Promise<void> => {
    this.url = new URL(url)
    const state = this.url.searchParams.get('state')!
    if (this.user === 'walks away') return
    void this.get(this.user === 'agrees' ? { state, code: 'the-code' } : { state, error: 'access_denied' }).then((p) => this.pages.push(p))
  }

  fetch = (async (url: string, init: RequestInit) => {
    const body = Object.fromEntries(new URLSearchParams(init.body as string))
    this.requests.push({ url, body })
    const next = this.next
    this.next = undefined
    if (next) return next()
    if (url.endsWith('/revoke')) return new Response('{}')
    if (body.grant_type === 'authorization_code') {
      const q = this.url!.searchParams
      const challenge = createHash('sha256').update(body.code_verifier).digest('base64url')
      if (body.code !== 'the-code' || challenge !== q.get('code_challenge') || body.redirect_uri !== q.get('redirect_uri')) return Response.json({ error: 'invalid_grant' }, { status: 400 })
    } else if (!this.refreshTokens.delete(body.refresh_token)) return Response.json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.\r\nTrace ID: 1' }, { status: 400 })
    const access = `access-${++this.access}`
    const refresh = `refresh-${this.access}`
    this.refreshTokens.add(refresh)
    this.onAccess(access)
    return Response.json({ access_token: access, refresh_token: refresh, expires_in: 3600, id_token: jwt({ email: this.email }) })
  }) as unknown as typeof fetch
}

describe('signIn', () => {
  let provider: FakeProvider
  const request = (over: Partial<SignInRequest> = {}): SignInRequest => ({
    provider: 'google',
    client: { id: 'client', secret: 'not-secret' },
    open: provider.open,
    fetch: provider.fetch,
    locale: 'de',
    signal: new AbortController().signal,
    now: () => 1000,
    ...over
  })
  beforeEach(() => void (provider = new FakeProvider()))
  afterEach(() => vi.useRealTimers())

  it('Google: the browser with PKCE and state, the code for tokens, whose account it is', async () => {
    const got = await signIn(request({ email: 'max@gmail.com' }))
    expect(got).toEqual({ email: 'max@gmail.com', tokens: { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: 3_601_000 } })
    const q = provider.url!.searchParams
    expect(provider.url!.origin + provider.url!.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(q.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(Object.fromEntries(q)).toMatchObject({ client_id: 'client', response_type: 'code', code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent', login_hint: 'max@gmail.com', scope: 'openid email https://mail.google.com/' })
    expect(provider.requests[0]).toMatchObject({ url: 'https://oauth2.googleapis.com/token', body: { client_secret: 'not-secret', grant_type: 'authorization_code' } })
    expect(provider.requests[0].body.code_verifier.length).toBeGreaterThanOrEqual(43)
    await vi.waitFor(() => expect(provider.pages[0]).toMatchObject({ status: 200, text: expect.stringContaining('Angemeldet') }))
    // The server on this machine is gone with it.
    await expect(provider.get({})).rejects.toThrow()
  })

  it('Microsoft: http://localhost, both mail scopes, no secret, the user name where there is no email', async () => {
    const plain = provider.fetch
    const fetcher = (async (url: string, init: RequestInit) => {
      const body = (await (await plain(url, init)).json()) as object
      return Response.json({ ...body, expires_in: 'soon', id_token: jwt({ email: 7, preferred_username: 'max@firma.example' }) })
    }) as unknown as typeof fetch
    const got = await signIn(request({ provider: 'microsoft', client: { id: 'ms' }, locale: 'en', fetch: fetcher }))
    expect(got).toMatchObject({ email: 'max@firma.example', tokens: { expiresAt: 3_601_000 } })
    const q = provider.url!.searchParams
    expect(q.get('redirect_uri')).toMatch(/^http:\/\/localhost:\d+$/)
    expect(q.get('scope')).toContain('offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send')
    expect(q.has('login_hint')).toBe(false)
    expect(provider.requests[0].body).not.toHaveProperty('client_secret')
    await vi.waitFor(() => expect(provider.pages[0].text).toContain('Signed in'))
  })

  it('answers only the provider’s own redirect: no wrong state, path or method', async () => {
    provider.user = 'walks away'
    const going = signIn(request())
    await vi.waitFor(() => expect(provider.url).toBeDefined())
    const state = provider.url!.searchParams.get('state')!
    expect((await provider.get({ code: 'evil', state: 'x' })).status).toBe(404)
    expect((await provider.get({ code: 'evil' })).status).toBe(404)
    expect((await provider.get({ code: 'evil', state }, '/other')).status).toBe(404)
    expect((await provider.get({ code: 'evil', state }, '/', 'POST')).status).toBe(404)
    await provider.get({ code: 'the-code', state })
    await expect(going).resolves.toMatchObject({ email: 'max@gmail.com' })
  })

  it('refused, cancelled, failed or left alone: says so, and nothing waits on', async () => {
    provider.user = 'refuses'
    await expect(signIn(request())).rejects.toMatchObject({ code: 'mail-signin-cancelled' })
    await vi.waitFor(() => expect(provider.pages[0].text).toContain('Nicht angemeldet'))

    const answer = async (params: Record<string, string>) => {
      provider.user = 'walks away'
      provider.url = undefined
      const going = signIn(request())
      going.catch(() => {})
      await vi.waitFor(() => expect(provider.url).toBeDefined())
      await provider.get({ state: provider.url!.searchParams.get('state')!, ...params })
      return going
    }
    await expect(answer({ error: 'server_error', error_description: 'Later' })).rejects.toMatchObject({ code: 'mail-server', message: 'Later' })
    await expect(answer({ error: 'server_error' })).rejects.toMatchObject({ message: 'server_error' })
    await expect(answer({})).rejects.toMatchObject({ message: 'No answer' })

    const abort = new AbortController()
    provider.url = undefined
    const cancelled = signIn(request({ signal: abort.signal }))
    cancelled.catch(() => {})
    await vi.waitFor(() => expect(provider.url).toBeDefined())
    abort.abort()
    await expect(cancelled).rejects.toMatchObject({ code: 'mail-signin-cancelled' })
    await expect(signIn(request({ signal: abort.signal }))).rejects.toMatchObject({ code: 'mail-signin-cancelled' })
    await expect(signIn(request({ open: async () => Promise.reject(new Error('no browser')) }))).rejects.toThrow('no browser')

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    provider.url = undefined
    const late = signIn(request())
    late.catch(() => {})
    while (!provider.url) await new Promise((r) => setImmediate(r))
    await vi.advanceTimersByTimeAsync(SIGN_IN_MS)
    await expect(late).rejects.toMatchObject({ code: 'mail-timeout' })
  })

  it('takes no half answer from the token endpoint, and names what went wrong', async () => {
    provider.user = 'agrees'
    const answers: [() => Response | Promise<Response>, object][] = [
      [() => Response.json({}), { code: 'mail-server', message: 'The provider sent no access token' }],
      [() => Response.json({ access_token: 'a', id_token: jwt({ email: 'max@gmail.com' }) }), { code: 'mail-server' }],
      [() => Response.json({ access_token: 'a', refresh_token: 'r', id_token: 'kaputt' }), { code: 'mail-server' }],
      [() => new Response('<html>', { status: 502 }), { code: 'mail-server', message: 'HTTP 502' }],
      [() => Response.json({ error: 'invalid_client' }, { status: 401 }), { code: 'mail-server', message: 'invalid_client' }],
      [() => Promise.reject(new TypeError('fetch failed')), { code: 'mail-unreachable' }],
      [() => Promise.reject(new DOMException('slow', 'TimeoutError')), { code: 'mail-timeout' }]
    ]
    for (const [next, error] of answers) {
      provider.next = next
      await expect(signIn(request())).rejects.toMatchObject(error)
    }
    expect(emailOf(jwt({ email: 'not an address' }))).toBeUndefined()
  })

  it('fails where no port can be had', async () => {
    const taken = vi.spyOn(Object.getPrototypeOf(createServer()).__proto__, 'listen').mockImplementationOnce(function (this: { emit(e: string, err: Error): void }) {
      queueMicrotask(() => this.emit('error', new Error('EADDRNOTAVAIL')))
      return this
    } as never)
    await expect(signIn(request())).rejects.toThrow('EADDRNOTAVAIL')
    taken.mockRestore()
  })
})

describe('OAuthSessions', () => {
  it('renews before the token ends, once for everyone who asks, and keeps the new refresh token', async () => {
    const provider = new FakeProvider()
    provider.refreshTokens.add('r0')
    let now = 0
    const kept = new Map<string, string>([['a', 'r0']])
    const sessions = new OAuthSessions({ clients: { google: { id: 'c', secret: 's' }, microsoft: { id: 'm' } }, fetch: provider.fetch, now: () => now, load: async (id) => kept.get(id), save: async (id, t) => void kept.set(id, t) })
    const [one, two] = await Promise.all([sessions.access('a', 'google'), sessions.access('a', 'google')])
    expect([one, two]).toEqual(['access-1', 'access-1'])
    expect(kept.get('a')).toBe('refresh-1')
    expect(provider.requests[0].body).toEqual({ grant_type: 'refresh_token', refresh_token: 'r0', client_id: 'c', client_secret: 's' })
    now = 3_400_000
    expect(await sessions.access('a', 'google')).toBe('access-1')
    now = 3_500_000
    expect(await sessions.access('a', 'google')).toBe('access-2')
    expect(await sessions.access('a', 'google', true)).toBe('access-3')
    // No new refresh token: the one there stays.
    provider.next = () => Response.json({ access_token: 'same', expires_in: 3600 })
    sessions.forget('a')
    expect(await sessions.access('a', 'microsoft')).toBe('same')
    expect(provider.requests.at(-1)!.body).not.toHaveProperty('client_secret')
    expect(kept.get('a')).toBe('refresh-3')
    // Revoked: the user has to sign in again. The keychain locked: nothing to sign in with. No registration: neither.
    provider.refreshTokens.clear()
    await expect(sessions.access('a', 'google', true)).rejects.toMatchObject({ code: 'mail-signin', message: 'Token has been expired or revoked.' })
    kept.delete('a')
    expect(await sessions.access('a', 'google', true)).toBeUndefined()
    const none = new OAuthSessions({ clients: {}, fetch: provider.fetch, now: () => now, load: async () => 'r', save: async () => {} })
    await expect(none.access('a', 'google')).rejects.toMatchObject({ code: 'mail-signin' })
  })

  it('takes access back at Google; Microsoft has nowhere to tell; never fails', async () => {
    const provider = new FakeProvider()
    await revoke('microsoft', 'r', provider.fetch)
    expect(provider.requests).toEqual([])
    provider.next = () => Promise.reject(new Error('offline'))
    await revoke('google', 'r', provider.fetch)
    expect(provider.requests).toEqual([{ url: 'https://oauth2.googleapis.com/revoke', body: { token: 'r' } }])
  })
})

describe('Mindeck’s registrations and the providers’ servers', () => {
  it('come from the environment, else from the build', () => {
    expect(mailClients({})).toEqual({})
    const env = { MINDECK_GOOGLE_CLIENT_ID: 'g', MINDECK_GOOGLE_CLIENT_SECRET: 's', MINDECK_MICROSOFT_CLIENT_ID: 'm' }
    const all = { google: { id: 'g', secret: 's' }, microsoft: { id: 'm' } }
    expect(mailClients(env)).toEqual(all)
    expect(mailClients({}, all)).toEqual(all)
    expect(mailClients({ MINDECK_GOOGLE_CLIENT_ID: 'dev' }, all).google).toEqual({ id: 'dev' })
    expect(JSON.parse(mailClientsDefine(env).__MINDECK_MAIL_CLIENTS__)).toEqual(all)
    expect(mailClientsDefine().__MINDECK_MAIL_CLIENTS__).toBe('{}')
    vi.stubGlobal('__MINDECK_MAIL_CLIENTS__', all)
    expect(mailClients({})).toEqual(all)
    vi.unstubAllGlobals()
  })

  it('by the address, else the business side', () => {
    expect(providerByOAuth('google', 'max@gmail.com').id).toBe('gmail')
    expect(providerByOAuth('google', 'max@firma.example').id).toBe('workspace')
    expect(providerByOAuth('microsoft', 'max@Outlook.com').id).toBe('outlook')
    expect(providerByOAuth('microsoft', 'max@gmail.com').id).toBe('microsoft365')
  })
})

describe('MailService with "Sign in with …"', () => {
  let dir: string
  let server: FakeMailServer
  let provider: FakeProvider
  let secrets: Map<string, string>
  let services: MailService[]

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mindeck-mail-oauth-'))
    server = new FakeMailServer([{ path: 'INBOX', role: 'inbox' }])
    server.username = 'max@gmail.com'
    provider = new FakeProvider()
    provider.onAccess = (token) => (server.accessToken = token)
    secrets = new Map()
    services = []
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    for (const s of services) await s.dispose()
    vi.restoreAllMocks()
    await rm(dir, { recursive: true, force: true })
  })

  async function make(over: Partial<MailServiceDeps> = {}) {
    const mail = new MailService({
      dir: join(dir, 'mail'),
      secrets: { get: async (k) => secrets.get(k), set: async (k, v) => void (v === null ? secrets.delete(k) : secrets.set(k, v)) },
      publish: () => {},
      transport: server.transport(),
      fetch: provider.fetch,
      openExternal: provider.open,
      oauthClients: { google: { id: 'c' } },
      undoMs: 1,
      ...over
    })
    services.push(mail)
    await mail.init()
    return mail
  }
  const online = (mail: MailService) => vi.waitFor(() => expect(mail.accounts()[0].status.syncedAt).toBeGreaterThan(0))

  it('adds the account: no password anywhere, only a refresh token in the secrets; the mail comes, and goes out', async () => {
    server.deliver('INBOX', { subject: 'Hallo' })
    const mail = await make({ locale: () => 'de' })
    const account = await mail.signIn({ provider: 'google', email: 'max@gmail.com', name: ' Max ' })
    expect(account).toMatchObject({ name: 'Max', email: 'max@gmail.com', provider: 'gmail', oauth: 'google', imap: { host: 'imap.gmail.com' } })
    expect(account).not.toHaveProperty('hint')
    await online(mail)
    expect((await mail.list({ accountId: account.id })).items).toHaveLength(1)
    expect([...secrets]).toEqual([[`mail:${account.id}`, 'refresh-1']])
    const file = await readFile(join(dir, 'mail', 'accounts.json'), 'utf8')
    expect(file).not.toMatch(/refresh-|access-/)
    // One sign-in is enough for reading and sending.
    expect(provider.requests).toHaveLength(1)
    const draft = await mail.compose({ accountId: account.id })
    await mail.send({ id: draft.id, to: [{ address: 'a@example.org' }] })
    await vi.waitFor(() => expect(server.sent).toHaveLength(1))
    await expect(mail.signIn({ provider: 'google' })).rejects.toMatchObject({ code: 'mail-exists' })
    // Another name changes nothing about the sign-in; removed, Google forgets the access.
    await mail.updateAccount({ id: account.id, name: 'Neu' })
    await mail.removeAccount(account.id)
    await vi.waitFor(() => expect(provider.requests.at(-1)).toMatchObject({ url: 'https://oauth2.googleapis.com/revoke', body: { token: 'refresh-1' } }))
    expect(secrets.size).toBe(0)
  })

  it('an access token refused is renewed once; the access taken back asks for a new sign-in instead of trying on and on', async () => {
    const mail = await make()
    const { id } = await mail.signIn({ provider: 'google' })
    await online(mail)
    // It ended early (or the provider restarted): a new one, without a word.
    server.accessToken = 'something else'
    server.session!.drop()
    mail.resume()
    await vi.waitFor(() => expect(server.session).toBeDefined())
    expect(secrets.get(`mail:${id}`)).toBe('refresh-2')

    // The new one refused, too.
    provider.onAccess = () => {}
    server.accessToken = 'never'
    server.session!.drop()
    mail.resume()
    await vi.waitFor(() => expect(mail.accounts()[0].status).toMatchObject({ state: 'error', error: 'mail-signin' }))
    // Access taken back at Google.
    provider.refreshTokens.clear()
    await mail.syncNow(id)
    expect(mail.accounts()[0].status).toMatchObject({ state: 'error', error: 'mail-signin' })
    const connects = server.log.filter((l) => l === 'connect').length
    mail.resume()
    expect(server.log.filter((l) => l === 'connect')).toHaveLength(connects)

    // With another account: refused. With the right one: it goes on, same account, same cache.
    provider.onAccess = (token) => (server.accessToken = token)
    provider.email = 'other@gmail.com'
    await expect(mail.signIn({ provider: 'google', accountId: id })).rejects.toMatchObject({ code: 'mail-other-account' })
    provider.email = 'MAX@gmail.com'
    server.username = 'MAX@gmail.com'
    expect(await mail.signIn({ provider: 'google', accountId: id })).toMatchObject({ id, email: 'max@gmail.com' })
    await online(mail)
    expect(provider.url!.searchParams.get('login_hint')).toBe('max@gmail.com')
    // The keychain locked just as the token was refused.
    secrets.clear()
    server.accessToken = 'x'
    server.session!.drop()
    mail.resume()
    await vi.waitFor(() => expect(mail.accounts()[0].status).toMatchObject({ state: 'error', error: 'mail-signin' }))
  })

  it('removes the account also when the keychain says nothing', async () => {
    let locked = false
    const mail = await make({
      secrets: {
        get: async (k) => {
          if (locked) throw new Error('locked')
          return secrets.get(k)
        },
        set: async (k, v) => void (v === null ? secrets.delete(k) : secrets.set(k, v))
      }
    })
    const { id } = await mail.signIn({ provider: 'google' })
    await online(mail)
    locked = true
    await mail.removeAccount(id)
    expect(mail.accounts()).toEqual([])
    expect(provider.requests.some((r) => r.url.endsWith('/revoke'))).toBe(false)
  })

  it('other failures stay what they are; a password typed in later replaces the sign-in', async () => {
    const mail = await make()
    const { id } = await mail.signIn({ provider: 'google' })
    await online(mail)
    server.accessToken = 'x'
    provider.onAccess = () => {}
    server.fail('connect', Object.assign(new Error('Invalid'), { authenticationFailed: true }))
    server.fail('connect', Object.assign(new Error('reset'), { code: 'ECONNRESET' }))
    server.session!.drop()
    mail.resume()
    await vi.waitFor(() => expect(mail.accounts()[0].status).toMatchObject({ state: 'offline', error: 'mail-unreachable' }))
    await mail.updateAccount({ id, password: 'pw' })
    await online(mail)
    expect(mail.accounts()[0]).not.toHaveProperty('oauth')
    expect(secrets.get(`mail:${id}`)).toBe('pw')
  })

  it('offers it only with a registration, and lets the user cancel', async () => {
    const found: MailDiscovery = { email: 'max@gmail.com', username: 'max@gmail.com', source: 'known', oauth: 'google' }
    const mail = await make({ discover: async () => found })
    expect(await mail.discover('max@gmail.com')).toHaveProperty('oauth', 'google')
    await expect(mail.signIn({ provider: 'microsoft' })).rejects.toMatchObject({ code: 'mail-oauth' })
    await expect(mail.signIn({ provider: 'google', accountId: 'nope' })).rejects.toMatchObject({ code: 'mail-unknown-account' })
    provider.user = 'walks away'
    const first = mail.signIn({ provider: 'google' })
    first.catch(() => {})
    await vi.waitFor(() => expect(provider.url).toBeDefined())
    // Started again: the first one is over.
    const second = mail.signIn({ provider: 'google' })
    second.catch(() => {})
    await expect(first).rejects.toMatchObject({ code: 'mail-signin-cancelled' })
    mail.cancelSignIn()
    await expect(second).rejects.toMatchObject({ code: 'mail-signin-cancelled' })
    mail.cancelSignIn()

    const without = await make({ dir: join(dir, 'b'), discover: async () => found, oauthClients: undefined })
    expect(await without.discover('max@gmail.com')).not.toHaveProperty('oauth')
    const closed = await make({ dir: join(dir, 'c'), openExternal: undefined, fetch: undefined })
    await expect(closed.signIn({ provider: 'google' })).rejects.toMatchObject({ code: 'mail-oauth' })
  })
})
