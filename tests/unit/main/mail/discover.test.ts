import { beforeEach, describe, expect, it, vi } from 'vitest'

const dns = vi.hoisted(() => ({ resolveMx: vi.fn(), resolveSrv: vi.fn() }))
const probe = vi.hoisted(() => vi.fn())
vi.mock('node:dns', () => ({ promises: dns }))
vi.mock('../../../../electron/main/services/mail/probe', () => ({ probe }))

import { parseConfig } from '@shared/mail/discover'
import { discover } from '../../../../electron/main/services/mail/discover'

const config = (imap: string, smtp = '', extra = '') => `<?xml version="1.0"?>
<clientConfig version="1.1"><emailProvider id="example.com"><displayName>Example Mail</displayName>${extra}
${imap}${smtp}</emailProvider></clientConfig>`
const server = (kind: 'incomingServer' | 'outgoingServer', type: string, host: string, port: string, socket: string, user = '%EMAILADDRESS%') =>
  `<${kind} type="${type}"><hostname>${host}</hostname><port>${port}</port><socketType>${socket}</socketType><username>${user}</username></${kind}>`

const ok = (body: string) => new Response(body, { status: 200 })
const missing = () => new Response('', { status: 404 })

beforeEach(() => {
  dns.resolveMx.mockRejectedValue(Object.assign(new Error('nx'), { code: 'ENOTFOUND' }))
  dns.resolveSrv.mockRejectedValue(Object.assign(new Error('nx'), { code: 'ENOTFOUND' }))
  probe.mockResolvedValue(false)
})

describe('parseConfig', () => {
  it('takes the first IMAP and SMTP server with TLS, placeholders filled in', () => {
    const xml = config(
      server('incomingServer', 'pop3', 'pop.example.com', '995', 'SSL') +
        server('incomingServer', 'imap', 'imap.%EMAILDOMAIN%', '143', 'STARTTLS', '%EMAILLOCALPART%') +
        server('incomingServer', 'imap', 'imap.example.com', '993', 'SSL') +
        server('incomingServer', 'imap', 'plain.example.com', '143', 'plain'),
      server('outgoingServer', 'smtp', 'smtp.example.com', '25', 'plain') + server('outgoingServer', 'smtp', 'smtp.example.com', '587', 'STARTTLS')
    )
    expect(parseConfig(xml, 'robin.test@example.com')).toEqual({
      imap: { host: 'imap.example.com', port: 993, security: 'tls' },
      smtp: { host: 'smtp.example.com', port: 587, security: 'starttls' },
      username: 'robin.test',
      providerName: 'Example Mail'
    })
  })

  it('has nothing without an IMAP server it can use; no user name: the address', () => {
    expect(parseConfig(config(server('incomingServer', 'imap', 'x.example', '143', 'plain')), 'a@example.com')).toBeNull()
    expect(parseConfig(config(server('incomingServer', 'imap', 'x.example', '0', 'SSL') + server('incomingServer', 'imap', 'x.example', 'abc', 'SSL')), 'a@example.com')).toBeNull()
    expect(parseConfig('<clientConfig><incomingServer type="imap"><port>993</port><socketType>SSL</socketType></incomingServer></clientConfig>', 'a@example.com')).toBeNull()
    expect(parseConfig('<incomingServer type="imap"><hostname>i.example</hostname><port>993</port><socketType>SSL</socketType></incomingServer>', 'a@example.com')).toEqual({
      imap: { host: 'i.example', port: 993, security: 'tls' },
      smtp: undefined,
      username: 'a@example.com',
      providerName: undefined
    })
  })
})

describe('discover', () => {
  it('knows the big providers by the domain — no lookup at all', async () => {
    const fetch = vi.fn()
    expect(await discover(' robin.test@GMAIL.com ', { fetch })).toMatchObject({ email: 'robin.test@GMAIL.com', source: 'known', provider: 'gmail', providerName: 'Gmail', hint: 'gmail-app-password' })
    expect(await discover('max@gmail.com', { fetch })).toHaveProperty('oauth', 'google')
    expect(await discover('max@web.de', { fetch })).not.toHaveProperty('oauth')
    expect(fetch).not.toHaveBeenCalled()
    expect(dns.resolveMx).not.toHaveBeenCalled()
  })

  it('knows a hoster by the domain’s MX (Google Workspace, IONOS)', async () => {
    dns.resolveMx.mockResolvedValue([
      { exchange: 'alt1.aspmx.l.google.com.', priority: 5 },
      { exchange: 'ASPMX.L.GOOGLE.COM.', priority: 1 }
    ])
    expect(await discover('team@firma.example')).toMatchObject({ source: 'known', provider: 'workspace', hint: 'google-workspace' })
  })

  it('asks Thunderbird’s list for the domain — and for the MX host’s domain (a hoster’s customers)', async () => {
    const fetch = vi.fn(async (url: string) => (url.endsWith('/v1.1/hoster.example') ? ok(config(server('incomingServer', 'imap', 'imap.hoster.example', '993', 'SSL'))) : missing()))
    dns.resolveMx.mockResolvedValue([{ exchange: 'mx3.hoster.example.', priority: 10 }])
    const found = await discover('info@kunde.example', { fetch: fetch as unknown as typeof globalThis.fetch, timeoutMs: 1000 })
    expect(found).toMatchObject({ source: 'ispdb', imap: { host: 'imap.hoster.example' }, username: 'info@kunde.example' })
    expect(fetch.mock.calls.map((c) => c[0])).toEqual(['https://autoconfig.thunderbird.net/v1.1/kunde.example', 'https://autoconfig.thunderbird.net/v1.1/hoster.example'])
  })

  it('then the domain’s own autoconfig, with the global fetch', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => (String(url).startsWith('https://autoconfig.own.example/') ? ok(config(server('incomingServer', 'imap', 'mail.own.example', '993', 'SSL'))) : missing()))
    dns.resolveMx.mockResolvedValue([{ exchange: 'own.example', priority: 10 }])
    expect(await discover('me@own.example')).toMatchObject({ source: 'autoconfig', imap: { host: 'mail.own.example' } })
    // The MX is the domain itself: Thunderbird's list is asked once.
    expect(spy.mock.calls.map((c) => String(c[0]))).toEqual(['https://autoconfig.thunderbird.net/v1.1/own.example', 'https://autoconfig.own.example/mail/config-v1.1.xml'])
  })

  it('then the SRV records', async () => {
    const fetch = vi.fn(async () => {
      throw new Error('offline')
    }) as unknown as typeof globalThis.fetch
    dns.resolveSrv.mockImplementation(async (name: string) => {
      if (name.startsWith('_imaps.')) return [{ name: '.', port: 0, priority: 0 }]
      if (name.startsWith('_imap.'))
        return [
          { name: 'imap2.srv.example', port: 143, priority: 20 },
          { name: 'imap.srv.example.', port: 143, priority: 10 }
        ]
      if (name.startsWith('_submissions.')) return []
      return [{ name: 'smtp.srv.example', port: 587, priority: 0 }]
    })
    expect(await discover('a@srv.example', { fetch })).toMatchObject({
      source: 'srv',
      imap: { host: 'imap.srv.example', port: 143, security: 'starttls' },
      smtp: { host: 'smtp.srv.example', port: 587, security: 'starttls' }
    })
    dns.resolveSrv.mockImplementation(async (name: string) => (name.startsWith('_imaps.') || name.startsWith('_submissions.') ? [{ name: `x.${name}`, port: 993, priority: 0 }] : []))
    expect(await discover('a@srv.example', { fetch })).toMatchObject({ imap: { security: 'tls' }, smtp: { security: 'tls' } })
    dns.resolveSrv.mockResolvedValue([{ name: '', port: 0, priority: 0 }])
    expect((await discover('a@srv.example', { fetch })).source).toBe('none')
  })

  it('last, a guess checked by TLS: the MX host first (webgo and other hosters), then imap./smtp./mail.', async () => {
    const fetch = vi.fn(async () => missing()) as unknown as typeof globalThis.fetch
    dns.resolveMx.mockResolvedValue([{ exchange: 's12.goserver.example.', priority: 10 }])
    probe.mockImplementation(async (s: { host: string; port: number }) => (s.host === 's12.goserver.example' && s.port !== 465) || (s.host === 'mail.webgo-kunde.example' && s.port === 465))
    const found = await discover('robin.test@webgo-kunde.example', { fetch })
    expect(found).toMatchObject({
      source: 'guess',
      imap: { host: 's12.goserver.example', port: 993, security: 'tls' },
      smtp: { host: 's12.goserver.example', port: 587, security: 'starttls' }
    })
    expect(probe.mock.calls.map((c) => `${c[0].host}:${c[0].port}`)).toContain('imap.webgo-kunde.example:993')
    probe.mockImplementation(async (s: { host: string; port: number }) => s.port === 993)
    expect(await discover('a@only-imap.example', { fetch })).toMatchObject({ source: 'guess', imap: { host: 's12.goserver.example' }, smtp: undefined })
    probe.mockResolvedValue(false)
    expect(await discover('a@nothing.example', { fetch })).toEqual({ email: 'a@nothing.example', username: 'a@nothing.example', source: 'none' })
  })

  it('probes for real by default', async () => {
    const { probe: real } = await vi.importActual<typeof import('../../../../electron/main/services/mail/probe')>('../../../../electron/main/services/mail/probe')
    expect(typeof real).toBe('function')
    dns.resolveMx.mockResolvedValue([])
    probe.mockResolvedValue(false)
    expect((await discover('a@empty-mx.example', { fetch: vi.fn(async () => missing()) as unknown as typeof globalThis.fetch })).source).toBe('none')
    expect(probe).toHaveBeenCalledWith({ host: 'imap.empty-mx.example', port: 993, security: 'tls' })
  })
})
