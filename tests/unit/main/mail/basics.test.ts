import { describe, expect, it } from 'vitest'
import { classify, mailError, toMailError } from '../../../../electron/main/services/mail/errors'
import { mailId, parseMailId } from '../../../../electron/main/services/mail/ids'
import { providerByDomain, providerById, providerByMx } from '../../../../electron/main/services/mail/providers'
import { fold, matches, searchTerms } from '../../../../electron/main/services/mail/search'
import { threadKey, threadOf } from '../../../../electron/main/services/mail/threads'
import type { CachedEnvelope } from '../../../../electron/main/services/mail/cache'

const env = (over: Partial<CachedEnvelope> = {}): CachedEnvelope => ({
  uid: 1,
  references: [],
  to: [],
  cc: [],
  subject: '',
  date: 0,
  flags: [],
  size: 0,
  attachments: false,
  preview: '',
  ...over
})

describe('types', () => {
  it('are types only (excluded from coverage: the moment one gains code, this fails)', async () => {
    expect(Object.keys(await import('../../../../electron/main/services/mail/types'))).toEqual([])
  })
})

describe('providers', () => {
  it('knows providers by the address’s domain, by the MX host and by id', () => {
    expect(providerByDomain('gmail.com')).toMatchObject({ id: 'gmail', imap: { host: 'imap.gmail.com', port: 993, security: 'tls' }, hint: 'gmail-app-password' })
    expect(providerByDomain('web.de')).toMatchObject({ id: 'webde', smtp: { host: 'smtp.web.de', port: 587, security: 'starttls' }, hint: 'webde-imap' })
    expect(providerByDomain('example.com')).toBeUndefined()
    expect(providerByMx('ASPMX.L.GOOGLE.COM.')).toMatchObject({ id: 'workspace', hint: 'google-workspace' })
    expect(providerByMx('example-com.mail.protection.outlook.com')).toMatchObject({ id: 'microsoft365', hint: 'microsoft' })
    expect(providerByMx('mx00.ionos.de')).toMatchObject({ id: 'ionos' })
    expect(providerByMx('mx01.mail.icloud.com')).toMatchObject({ id: 'icloud' })
    expect(providerByMx('mx.notgoogle.com')).toBeUndefined()
    expect(providerById('ionos')?.name).toBe('IONOS')
    expect(providerById('posteo')?.name).toBe('Posteo')
    expect(providerById('nope')).toBeUndefined()
  })
})

describe('errors', () => {
  it('names what went wrong the way the app explains it', () => {
    expect(classify({ authenticationFailed: true, responseText: '[ALERT] Application-specific password required: https://support.google.com' }).code).toBe('mail-app-password')
    expect(classify({ code: 'EAUTH', response: '534-5.7.9 Please log in with your web browser' }).code).toBe('mail-app-password')
    expect(classify({ responseText: 'Your account is not enabled for IMAP use.' }).code).toBe('mail-imap-off')
    expect(classify({ message: 'LOGIN failed. BasicAuthBlocked' }).code).toBe('mail-oauth')
    expect(classify({ responseText: 'User is authenticated but not connected.' }).code).toBe('mail-imap-off')
    expect(classify({ code: 'EAUTH', response: '535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Tenant.' }).code).toBe('mail-smtp-off')
    expect(classify(mailError('mail-signin', 'gone'))).toEqual({ code: 'mail-signin', message: 'gone' })
    expect(classify({ authenticationFailed: true, responseText: 'Invalid credentials (Failure)' })).toEqual({ code: 'mail-auth', message: 'Invalid credentials (Failure)' })
    expect(classify({ code: 'EAUTH', response: '535 nope' }).code).toBe('mail-auth')
    expect(classify({ code: 'AUTHENTICATIONFAILED' })).toEqual({ code: 'mail-auth', message: 'AUTHENTICATIONFAILED' })
    expect(classify({ tlsFailed: true, message: 'x' }).code).toBe('mail-tls')
    expect(classify({ code: 'CERT_HAS_EXPIRED' }).code).toBe('mail-tls')
    expect(classify({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' }).code).toBe('mail-tls')
    expect(classify({ code: 'ETLS' }).code).toBe('mail-tls')
    // Sending: too big (552, 5.3.4, the server's words), a recipient or the mail refused.
    expect(classify({ code: 'EMESSAGE', responseCode: 552, response: '552 Message size exceeds fixed limit' }).code).toBe('mail-too-large')
    expect(classify({ code: 'EMESSAGE', response: '554 5.3.4 Message too big for system' }).code).toBe('mail-too-large')
    expect(classify({ response: 'Message exceeds the size limit' }).code).toBe('mail-too-large')
    expect(classify({ code: 'EENVELOPE', responseCode: 550, response: '550 5.1.1 User unknown' })).toEqual({ code: 'mail-rejected', message: '550 5.1.1 User unknown' })
    expect(classify({ code: 'EMESSAGE', responseCode: 554, response: '554 5.7.1 Spam' }).code).toBe('mail-rejected')
    expect(classify({ code: 'EMESSAGE', responseCode: 451, response: '451 try later' }).code).toBe('mail-server')
    expect(classify({ code: 'EMESSAGE', response: 'odd' }).code).toBe('mail-server')
    expect(classify({ code: 'GREETING_TIMEOUT' }).code).toBe('mail-timeout')
    expect(classify({ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND x' }).code).toBe('mail-unreachable')
    expect(classify({ code: 'ESOCKET' }).code).toBe('mail-unreachable')
    expect(classify({ code: 7, response: '  ', message: '' })).toEqual({ code: 'mail-server', message: 'Unknown error' })
    expect(classify('boom')).toEqual({ code: 'mail-server', message: 'boom' })
    expect(classify(null)).toEqual({ code: 'mail-server', message: 'null' })
    expect(toMailError({ code: 'ETIMEDOUT' })).toMatchObject({ code: 'mail-timeout', message: 'ETIMEDOUT' })
    expect(mailError('mail-gone', 'gone')).toMatchObject({ code: 'mail-gone', message: 'gone' })
  })
})

describe('ids', () => {
  it('round-trips a message’s place and refuses anything else', () => {
    const ref = { accountId: 'a', path: '[Gmail]/Gesendet', uidValidity: '7', uid: 42 }
    expect(parseMailId(mailId(ref))).toEqual(ref)
    const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
    expect(parseMailId('%%%')).toBeNull()
    expect(parseMailId(enc({ a: 1 }))).toBeNull()
    expect(parseMailId(enc(['a', 'b', 'c']))).toBeNull()
    expect(parseMailId(enc([1, 'b', 'c', 1]))).toBeNull()
    expect(parseMailId(enc(['a', 2, 'c', 1]))).toBeNull()
    expect(parseMailId(enc(['a', 'b', 3, 1]))).toBeNull()
    expect(parseMailId(enc(['a', 'b', 'c', 1.5]))).toBeNull()
    expect(parseMailId(enc(['a', 'b', 'c', 0]))).toBeNull()
  })
})

describe('search', () => {
  it('matches every word, without case or accents, in subject, people and preview', () => {
    expect(fold('MÜLLER Ärger')).toBe('muller arger')
    expect(searchTerms('  Rechnung   März ')).toEqual(['rechnung', 'marz'])
    const e = env({ subject: 'Rechnung März', from: { name: 'Shop', address: 'billing@shop.example' }, to: [{ address: 'me@example.com' }], preview: 'Ihre Bestellung' })
    expect(matches(e, ['rechnung', 'shop'])).toBe(true)
    expect(matches(e, ['bestellung', 'me@example'])).toBe(true)
    expect(matches(e, ['rechnung', 'mahnung'])).toBe(false)
    expect(matches(env({ subject: 'x' }), ['x'])).toBe(true)
  })
})

describe('threads', () => {
  it('keys a conversation by Gmail’s thread, its first reference, what it answers, or itself', () => {
    const gm = threadKey(env({ gmailThread: '99' }), 'INBOX')
    expect(gm).toMatch(/^[0-9a-f]{16}$/)
    expect(threadKey(env({ references: ['<A@x>', '<b@x>'], inReplyTo: '<b@x>' }), 'INBOX')).toBe(threadKey(env({ messageId: '<a@x>' }), 'Sent'))
    expect(threadKey(env({ inReplyTo: '<b@x>' }), 'INBOX')).toBe(threadKey(env({ messageId: '<b@x>' }), 'INBOX'))
    expect(threadKey(env({ uid: 5 }), 'INBOX')).not.toBe(threadKey(env({ uid: 6 }), 'INBOX'))
  })

  it('follows the chain — also a reply that names only the message it answers', () => {
    const a = env({ uid: 1, messageId: '<a@x>' })
    const b = env({ uid: 2, messageId: '<b@x>', inReplyTo: '<a@x>', references: ['<a@x>'] })
    const c = env({ uid: 3, messageId: '<c@x>', inReplyTo: '<b@x>' })
    const other = env({ uid: 4, messageId: '<z@x>' })
    const bare = env({ uid: 5 })
    expect(threadOf(c, [a, b, c, other, bare])).toEqual([a, b, c])
    expect(threadOf(bare, [a, bare])).toEqual([bare])
    const g1 = env({ uid: 6, gmailThread: '1' })
    const g2 = env({ uid: 7, gmailThread: '1' })
    expect(threadOf(g1, [g1, g2, a])).toEqual([g1, g2])
  })
})
