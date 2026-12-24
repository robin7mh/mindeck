/**
 * E-mail (docs/MAIL_PLAN.md): the user's mail accounts, kept by the core (IMAP to read,
 * SMTP to send), read and written in Mindeck. Credentials never leave the core — no type
 * here carries a password.
 */

export type MailSecurity = 'tls' | 'starttls'

export interface MailServer {
  host: string
  port: number
  /** `tls`: TLS from the start (993, 465); `starttls`: upgraded before signing in (587, 143). Never plain. */
  security: MailSecurity
}

/** Why an account can't be reached — each with its own explanation in the app. */
export type MailErrorCode =
  | 'mail-auth' // user name or password refused
  | 'mail-app-password' // the provider wants an app password (Gmail, iCloud …)
  | 'mail-imap-off' // IMAP is turned off in the provider's settings (web.de, GMX …)
  | 'mail-oauth' // the provider allows no password at all (Google Workspace, Microsoft): "Sign in with …" (phase 4)
  | 'mail-tls' // no secure connection (the certificate is wrong or missing)
  | 'mail-unreachable' // the server can't be reached (offline, wrong name)
  | 'mail-timeout'
  | 'mail-server' // the server answered with an error

export interface MailAccountStatus {
  state: 'connecting' | 'online' | 'offline' | 'error'
  error?: MailErrorCode
  /** The server's own words, for the details. */
  message?: string
  /** The last complete sync of the inbox. */
  syncedAt?: number
}

export interface MailAccount {
  id: string
  /** The sender name ("Robin Example"). */
  name: string
  email: string
  username: string
  imap: MailServer
  smtp: MailServer
  /** Which known provider (`gmail`, `webde` …), if one. */
  provider?: string
  /** What the provider needs (an app password, IMAP turned on) — explained when signing in fails. */
  hint?: MailHint
  help?: string
  added: number
  status: MailAccountStatus
}

export interface MailAccountInput {
  email: string
  password: string
  name?: string
  /** Default: the address. */
  username?: string
  /** Default: what `mail:discover` finds. */
  imap?: MailServer
  smtp?: MailServer
}

export interface MailAccountUpdate {
  id: string
  name?: string
  password?: string
  username?: string
  imap?: MailServer
  smtp?: MailServer
}

/** Explains what a provider needs before Mindeck can sign in. */
export type MailHint =
  | 'gmail-app-password' // Gmail: an app password (2-Step Verification on)
  | 'google-workspace' // Google Workspace: only "Sign in with Google"
  | 'microsoft' // Outlook.com, Microsoft 365: only "Sign in with Microsoft"
  | 'icloud-app-password'
  | 'yahoo-app-password'
  | 'webde-imap' // web.de: turn on IMAP in its settings first
  | 'gmx-imap'

/** What Mindeck found for an address: where its servers are, and what the provider needs. */
export interface MailDiscovery {
  email: string
  username: string
  imap?: MailServer
  smtp?: MailServer
  /** Where the servers came from: a provider Mindeck knows, Thunderbird's list, the domain's own config, DNS, a guess, or nothing found. */
  source: 'known' | 'ispdb' | 'autoconfig' | 'srv' | 'guess' | 'none'
  provider?: string
  providerName?: string
  hint?: MailHint
  /** The provider's page for the hint (create an app password, turn IMAP on). */
  help?: string
}

export type MailFolderRole = 'inbox' | 'sent' | 'drafts' | 'archive' | 'trash' | 'junk' | 'all' | 'flagged'

export interface MailFolder {
  accountId: string
  /** The server's name for it (`INBOX`, `[Gmail]/Gesendet`). */
  path: string
  /** Its last part, as shown. */
  name: string
  role?: MailFolderRole
  /** How deep below the top (for the tree). */
  depth: number
  unread: number
  total: number
}

export interface MailAddress {
  name?: string
  address: string
}

/** A message in a list: what the folder's index knows, without its body. */
export interface MailEnvelope {
  /** Opaque — `mail:message` and the rest take it back. */
  id: string
  accountId: string
  folder: string
  threadId: string
  messageId?: string
  from?: MailAddress
  to: MailAddress[]
  cc: MailAddress[]
  subject: string
  date: number
  /** The first words of the text (once the body was fetched; empty before). */
  preview: string
  seen: boolean
  flagged: boolean
  answered: boolean
  hasAttachments: boolean
  size: number
}

export interface MailList {
  items: MailEnvelope[]
  /** Older messages are there (pass the last item's `date` as `before`). */
  more: boolean
}

export interface MailAttachment {
  /** The MIME part (`mail:attachment` takes it). */
  part: string
  filename: string
  contentType: string
  size: number
  /** Shown in the text (an image the HTML refers to by `cid:`). */
  inline: boolean
}

/** One message, ready to show: its HTML is safe already (no scripts, no forms, links marked). */
export interface MailMessage extends MailEnvelope {
  replyTo: MailAddress[]
  bcc: MailAddress[]
  /** Safe HTML: remote images only when shown (`images`), inline images as data: — absent for a text mail. */
  html?: string
  text: string
  /** `none`: it has no remote images; `blocked`: it has, not loaded (`mail:message` with `images`); `shown`. */
  images: 'none' | 'blocked' | 'shown'
  attachments: MailAttachment[]
  /** The List-Unsubscribe address (https: or mailto:), if the sender gives one. */
  unsubscribe?: string
  /** Too large to show here: headers and attachments only. */
  tooLarge?: boolean
}

export type MailMoveTarget = 'archive' | 'trash' | 'junk' | 'inbox' | { folder: string }
