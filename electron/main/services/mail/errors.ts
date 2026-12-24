import type { MailErrorCode } from '@shared/types/mail'

export function mailError(code: MailErrorCode | 'mail-unknown-account' | 'mail-gone' | 'mail-no-folder' | 'mail-exists' | 'mail-not-found' | 'mail-unavailable', message: string): Error {
  return Object.assign(new Error(message), { code })
}

interface ServerError {
  code?: unknown
  authenticationFailed?: unknown
  tlsFailed?: unknown
  responseText?: unknown
  response?: unknown
  responseCode?: unknown
  message?: unknown
}

const UNREACHABLE = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET', 'EPIPE', 'NoConnection', 'EConnectionClosed', 'ECONNECTION', 'EDNS'])
const TIMEOUT = new Set(['ETIMEDOUT', 'ETIMEOUT', 'CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT'])

/** The server's own words: what it answered, or the error's message. */
function wordsOf(err: ServerError): string {
  for (const v of [err.responseText, err.response, err.message]) if (typeof v === 'string' && v.trim()) return v.trim()
  return ''
}

/**
 * What went wrong, in the words the app explains (MailErrorCode) — from imapflow's,
 * nodemailer's or Node's errors. The server's own text goes along for the details.
 */
export function classify(raw: unknown): { code: MailErrorCode; message: string } {
  const err = (raw && typeof raw === 'object' ? raw : { message: String(raw) }) as ServerError
  const code = typeof err.code === 'string' ? err.code : ''
  const words = wordsOf(err)
  const text = words.toLowerCase()
  const message = words || code || 'Unknown error'
  // Gmail, Yahoo, iCloud: "Application-specific password required" (Gmail's SMTP: 534 5.7.9).
  if (/application-specific password|app password|5\.7\.9/.test(text)) return { code: 'mail-app-password', message }
  if (/not enabled for imap|imap (access )?(is )?disabled|imap.*not (enabled|activated)/.test(text)) return { code: 'mail-imap-off', message }
  if (/basicauthblocked|basic auth(entication)? (is )?(disabled|blocked)|use oauth|xoauth2 required/.test(text)) return { code: 'mail-oauth', message }
  if (err.authenticationFailed === true || code === 'EAUTH' || code === 'AUTHENTICATIONFAILED') return { code: 'mail-auth', message }
  if (err.tlsFailed === true || /^(CERT_|ERR_TLS|ERR_SSL|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_|HOSTNAME_MISMATCH|ERR_TLS_CERT)/.test(code) || code === 'ETLS') return { code: 'mail-tls', message }
  if (TIMEOUT.has(code)) return { code: 'mail-timeout', message }
  if (UNREACHABLE.has(code) || code === 'ESOCKET') return { code: 'mail-unreachable', message }
  return { code: 'mail-server', message }
}

/** Thrown to the app: the classified code, the server's words. */
export function toMailError(raw: unknown): Error {
  const { code, message } = classify(raw)
  return mailError(code, message)
}
