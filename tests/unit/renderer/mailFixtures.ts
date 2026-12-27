import type { MailAccount, MailEnvelope, MailFolder, MailMessage } from '@shared/types/mail'

/** Made-up mail for the Mail module's tests: no real person's address. */
export const NOW = new Date(2026, 11, 24, 15, 30).getTime()

export const account = (over: Partial<MailAccount> & { id: string }): MailAccount => ({
  name: 'Test',
  email: `${over.id}@example.com`,
  username: `${over.id}@example.com`,
  imap: { host: 'imap.example.com', port: 993, security: 'tls' },
  smtp: { host: 'smtp.example.com', port: 587, security: 'starttls' },
  added: NOW,
  status: { state: 'online', syncedAt: NOW - 60_000 },
  ...over
})

export const folder = (accountId: string, path: string, over: Partial<MailFolder> = {}): MailFolder => ({
  accountId,
  path,
  name: path.split('/').pop()!,
  depth: 0,
  unread: 0,
  total: 0,
  ...over
})

export const inboxOf = (accountId: string, unread = 0) => folder(accountId, 'INBOX', { role: 'inbox', name: 'INBOX', unread })

export const env = (over: Partial<MailEnvelope> & { id: string }): MailEnvelope => ({
  accountId: 'a',
  folder: 'INBOX',
  threadId: `t-${over.id}`,
  from: { name: 'Max Beispiel', address: 'max@example.com' },
  to: [{ name: 'Test', address: 'a@example.com' }],
  cc: [],
  subject: `Subject ${over.id}`,
  date: NOW - 3_600_000,
  preview: `Preview ${over.id}`,
  seen: true,
  flagged: false,
  answered: false,
  hasAttachments: false,
  size: 1000,
  ...over
})

export const message = (over: Partial<MailMessage> & { id: string }): MailMessage => ({
  ...env(over),
  replyTo: [],
  bcc: [],
  text: 'Hallo',
  images: 'none',
  attachments: [],
  ...over
})
