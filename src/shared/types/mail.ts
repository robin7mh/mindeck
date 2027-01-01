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
  | 'mail-oauth' // the provider allows no password at all (Google Workspace, Microsoft): "Sign in with …"
  | 'mail-signin' // "Sign in with …" no longer counts (revoked, ended, a new password): once more
  | 'mail-smtp-off' // Microsoft 365: sending through SMTP is turned off for the account or its organisation
  | 'mail-tls' // no secure connection (the certificate is wrong or missing)
  | 'mail-unreachable' // the server can't be reached (offline, wrong name)
  | 'mail-timeout'
  | 'mail-server' // the server answered with an error
  | 'mail-too-large' // the mail is bigger than the server takes
  | 'mail-rejected' // the server refused a recipient or the mail

/** Providers one signs in with on their own page, without a password in Mindeck. */
export type MailOAuthProvider = 'google' | 'microsoft'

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
  /** Signed in with the provider ("Sign in with Google"): there is no password. */
  oauth?: MailOAuthProvider
  /** What the provider needs (an app password, IMAP turned on) — explained when signing in fails. */
  hint?: MailHint
  help?: string
  /** Put under every new mail, reply and forward (plain text). */
  signature?: string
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

/** "Sign in with …": a new account, or (`accountId`) one whose sign-in no longer counts. */
export interface MailSignInRequest {
  provider: MailOAuthProvider
  /** Filled in on the provider's page. */
  email?: string
  name?: string
  accountId?: string
}

export interface MailAccountUpdate {
  id: string
  name?: string
  /** '' takes it away. */
  signature?: string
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
  /** "Sign in with …" works for this address. */
  oauth?: MailOAuthProvider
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

/** A piece of an attachment for another device (`mail:attachmentRead`): base64, at most MAIL_CHUNK bytes. */
export interface MailAttachmentChunk {
  filename: string
  contentType: string
  /** The whole attachment's size in bytes. */
  size: number
  /** Base64 of the bytes from `offset`. */
  data: string
  eof: boolean
}

/** The most one `mail:attachmentRead`, `mail:attachPiece` or `mail:attach` moves between devices (a request stays well below the core's 8 MB). */
export const MAIL_CHUNK = 4 * 1024 * 1024

/** Pushes for new mail to the phone: on or off, and whether they show the sender and subject. */
export interface MailPushSettings {
  enabled: boolean
  /** Sender and subject in the push (they then pass through Mindeck Cloud and Apple/Google). Off by default. */
  content: boolean
  /** Signed in to a Mindeck account (pushes need one). */
  signedIn: boolean
}

/** Who may read the user's mail and write drafts, once turned on: the assistant, and the coding agents. */
export const MAIL_AGENTS = ['assistant', 'claude-code', 'codex', 'gemini'] as const
export type MailAgent = (typeof MAIL_AGENTS)[number]

/** Mail from this address (`lena@example.com`) or domain (`@example.com`) belongs to a project. */
export interface MailRule {
  from: string
  projectId: string
}

/** Mailboxes anyone can have: there a rule holds for the address, elsewhere for the whole company. */
const PUBLIC_MAIL = /^(gmail|googlemail|outlook|hotmail|live|msn|icloud|me|mac|yahoo|web|gmx|t-online|freenet|posteo|mailbox|proton|protonmail|aol)\.[a-z.]+$/

/** What a rule made from this sender holds for. */
export function ruleKey(address: string): string {
  const key = address.toLowerCase()
  const domain = key.slice(key.lastIndexOf('@') + 1)
  return PUBLIC_MAIL.test(domain) ? key : `@${domain}`
}

/** The rule that counts for a sender: the address's own, else its domain's. */
export function ruleFor(rules: MailRule[], address?: string): MailRule | undefined {
  const key = address?.toLowerCase()
  return key ? (rules.find((r) => r.from === key) ?? rules.find((r) => r.from === key.slice(key.lastIndexOf('@')))) : undefined
}

/** A project's mail: the newest message of each conversation with its people. */
export interface MailProjectItem {
  projectId: string
  mail: MailEnvelope
  /** Theirs is the last word, and it was not answered yet. */
  open: boolean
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

/** What a draft answers: the message replied to (one sender or all) or forwarded. */
export type MailDraftKind = 'new' | 'reply' | 'replyAll' | 'forward'

/** The message replied to or forwarded, shown below what the user writes — sent along unless taken out. */
export interface MailQuote {
  /** "Am 23.12.2026 um 14:00 schrieb Lena Berger <lena@example.com>:", or a forward's header lines. */
  header: string
  /** The original's text: quoted with "> " in a reply, as it is in a forward (the HTML part keeps its HTML). */
  text: string
}

export interface MailDraftAttachment {
  /** The core's id for the file kept with the draft. */
  id: string
  filename: string
  contentType: string
  size: number
}

/**
 * A mail being written, kept by the core until it is sent: here at every save, in the account's
 * Drafts folder on the server a moment later. Replies and forwards come prefilled (`mail:compose`).
 */
export interface MailDraft {
  id: string
  /** The account it goes from (a reply: the one the mail came to). */
  accountId: string
  kind: MailDraftKind
  to: MailAddress[]
  cc: MailAddress[]
  bcc: MailAddress[]
  subject: string
  /** What the user writes, the signature with it. Markdown is fine: the HTML part is made from it. */
  text: string
  quote?: MailQuote
  attachments: MailDraftAttachment[]
  /** Last saved, here. */
  saved: number
  /** The copy in the Drafts folder is as new as this save (false: not yet, or offline). */
  onServer: boolean
}

/** A draft's changes: only what is given changes. `quote: null` takes the quote out; `attachments` keeps those ids (the rest go). */
export interface MailDraftUpdate {
  id: string
  accountId?: string
  to?: MailAddress[]
  cc?: MailAddress[]
  bcc?: MailAddress[]
  subject?: string
  text?: string
  quote?: null
  attachments?: string[]
  /** The composer closes: the Drafts folder gets it now, not in a moment. */
  close?: boolean
}

/** A mail on its way: sent once the undo time is over, unless taken back (`mail:undoSend`). */
export interface MailOutgoing {
  /** The draft's id. */
  id: string
  accountId: string
  subject: string
  to: MailAddress[]
  /** `waiting`: undo still possible; `failed`: not sent — the draft is kept to send again. */
  state: 'waiting' | 'sending' | 'sent' | 'failed'
  /** While waiting: how long undo stays possible, from now (the core's own timer decides, not a clock). */
  undoMs?: number
  /** Why it failed (MailErrorCode, or `mail-unknown`: it may have gone out — the app couldn't tell). */
  error?: string
  message?: string
  /** Sent, but not to these: the server refused their addresses. */
  refused?: string[]
}
