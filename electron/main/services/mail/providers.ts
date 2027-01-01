import type { MailHint, MailOAuthProvider, MailServer } from '@shared/types/mail'

export interface MailProvider {
  id: string
  name: string
  imap: MailServer
  smtp: MailServer
  /** Signs in on its own page. */
  oauth?: MailOAuthProvider
  hint?: MailHint
  help?: string
}

const tls = (host: string, port = 993): MailServer => ({ host, port, security: 'tls' })
const starttls = (host: string, port = 587): MailServer => ({ host, port, security: 'starttls' })

const GMAIL = { imap: tls('imap.gmail.com'), smtp: tls('smtp.gmail.com', 465), oauth: 'google' as const }
const MICROSOFT = { imap: tls('outlook.office365.com'), smtp: starttls('smtp.office365.com'), hint: 'microsoft' as const, oauth: 'microsoft' as const }
const ICLOUD = {
  name: 'iCloud',
  imap: tls('imap.mail.me.com'),
  smtp: starttls('smtp.mail.me.com'),
  hint: 'icloud-app-password' as const,
  help: 'https://support.apple.com/102654'
}

/** Providers by the address's domain — their servers are known, and what they need. */
const BY_DOMAIN: { domains: string[]; provider: MailProvider }[] = [
  {
    domains: ['gmail.com', 'googlemail.com'],
    provider: { id: 'gmail', name: 'Gmail', ...GMAIL, hint: 'gmail-app-password', help: 'https://myaccount.google.com/apppasswords' }
  },
  { domains: ['web.de'], provider: { id: 'webde', name: 'WEB.DE', imap: tls('imap.web.de'), smtp: starttls('smtp.web.de'), hint: 'webde-imap' } },
  {
    domains: ['gmx.de', 'gmx.net', 'gmx.at', 'gmx.ch', 'gmx.com'],
    provider: { id: 'gmx', name: 'GMX', imap: tls('imap.gmx.net'), smtp: starttls('mail.gmx.net'), hint: 'gmx-imap' }
  },
  { domains: ['icloud.com', 'me.com', 'mac.com'], provider: { id: 'icloud', ...ICLOUD } },
  {
    domains: ['yahoo.com', 'yahoo.de', 'ymail.com', 'rocketmail.com'],
    provider: { id: 'yahoo', name: 'Yahoo', imap: tls('imap.mail.yahoo.com'), smtp: tls('smtp.mail.yahoo.com', 465), hint: 'yahoo-app-password' }
  },
  {
    domains: ['outlook.com', 'outlook.de', 'hotmail.com', 'hotmail.de', 'live.com', 'live.de', 'msn.com'],
    provider: { id: 'outlook', name: 'Outlook.com', imap: tls('outlook.office365.com'), smtp: starttls('smtp-mail.outlook.com'), hint: 'microsoft', oauth: 'microsoft' }
  },
  { domains: ['t-online.de'], provider: { id: 'tonline', name: 'Telekom', imap: tls('secureimap.t-online.de'), smtp: tls('securesmtp.t-online.de', 465) } },
  { domains: ['posteo.de', 'posteo.net'], provider: { id: 'posteo', name: 'Posteo', imap: tls('posteo.de'), smtp: starttls('posteo.de') } },
  { domains: ['mailbox.org'], provider: { id: 'mailboxorg', name: 'mailbox.org', imap: tls('imap.mailbox.org'), smtp: tls('smtp.mailbox.org', 465) } }
]

/** Hosting a domain's mail, recognised by its MX host. */
const BY_MX: { mx: RegExp; provider: MailProvider }[] = [
  { mx: /(^|\.)(google|googlemail)\.com$/, provider: { id: 'workspace', name: 'Google Workspace', ...GMAIL, hint: 'google-workspace' } },
  { mx: /(^|\.)outlook\.com$/, provider: { id: 'microsoft365', name: 'Microsoft 365', ...MICROSOFT } },
  { mx: /(^|\.)(kundenserver\.de|ionos\.(de|com))$/, provider: { id: 'ionos', name: 'IONOS', imap: tls('imap.ionos.de'), smtp: tls('smtp.ionos.de', 465) } },
  { mx: /(^|\.)icloud\.com$/, provider: { id: 'icloud', ...ICLOUD } }
]

export function providerByDomain(domain: string): MailProvider | undefined {
  return BY_DOMAIN.find((p) => p.domains.includes(domain))?.provider
}

export function providerByMx(mx: string): MailProvider | undefined {
  const host = mx.toLowerCase().replace(/\.$/, '')
  return BY_MX.find((p) => p.mx.test(host))?.provider
}

/** A provider Mindeck knows, by its id (an account remembers it). */
export function providerById(id: string): MailProvider | undefined {
  return [...BY_DOMAIN, ...BY_MX].find((p) => p.provider.id === id)?.provider
}

/** Where an account signed in with a provider has its mail: by the address's domain, else the provider's business side. */
export function providerByOAuth(oauth: MailOAuthProvider, email: string): MailProvider {
  const known = providerByDomain(email.slice(email.lastIndexOf('@') + 1).toLowerCase())
  return known?.oauth === oauth ? known : providerById(oauth === 'google' ? 'workspace' : 'microsoft365')!
}
