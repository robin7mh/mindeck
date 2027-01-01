import type { MailAddress, MailFolderRole, MailServer } from '../types/mail'

/** How the core signs in: with a password (an app password), or with an access token ("Sign in with …", XOAUTH2). */
export interface MailCredentials {
  username: string
  password?: string
  accessToken?: string
}

/** A folder as the server lists it. */
export interface RemoteFolder {
  path: string
  name: string
  delimiter: string
  role?: MailFolderRole
  /** `\Noselect`: only a parent in the tree (Gmail's `[Gmail]`). */
  selectable: boolean
  unread: number
  total: number
}

/** What selecting a folder tells: its UIDVALIDITY, how many messages, CONDSTORE's mod-sequence. */
export interface FolderState {
  uidValidity: string
  exists: number
  highestModseq?: string
}

/** A message's envelope, as fetched (no body). */
export interface RemoteEnvelope {
  uid: number
  messageId?: string
  inReplyTo?: string
  references: string[]
  /** Gmail's X-GM-THRID. */
  gmailThread?: string
  from?: MailAddress
  to: MailAddress[]
  cc: MailAddress[]
  subject: string
  date: number
  flags: string[]
  size: number
  attachments: boolean
}

export interface RemoteFlags {
  uid: number
  flags: string[]
}

/** What a server search takes: a window of dates, words, Gmail's own search (X-GM-RAW), UIDs. */
export interface MailQuery {
  since?: Date
  before?: Date
  text?: string
  gmail?: string
  /** A UID set (`5:*`, `1,4:9`). */
  uids?: string
  /** The message with this Message-ID header. */
  messageId?: string
}

/**
 * One signed-in IMAP connection. Commands run one at a time; between them the
 * session watches its `watch` folder (IDLE) and tells `onChange`.
 */
export interface MailSession {
  /** The server speaks Gmail's extensions (X-GM-EXT-1). */
  readonly gmail: boolean
  /** The connection is gone (closed by the server, the network, `close`). */
  onClose(listener: (err?: Error) => void): void
  /** Something changed in the watched folder (new mail, flags, expunged). */
  onChange(listener: (path: string) => void): void
  folders(): Promise<RemoteFolder[]>
  open(path: string): Promise<FolderState>
  search(path: string, query: MailQuery): Promise<number[]>
  envelopes(path: string, uids: number[]): Promise<RemoteEnvelope[]>
  /** The flags of those of `uids` that still exist; with `changedSince` (CONDSTORE) only those that changed. */
  flags(path: string, uids: number[], changedSince?: string): Promise<RemoteFlags[]>
  /** The raw message; null when it is gone. */
  source(path: string, uid: number): Promise<Uint8Array | null>
  setFlags(path: string, uids: number[], add: string[], remove: string[]): Promise<void>
  move(path: string, uids: number[], to: string): Promise<void>
  /** A message put into a folder (a draft, a sent copy); its UID where the server tells (UIDPLUS). */
  append(path: string, raw: Uint8Array, flags: string[]): Promise<number | undefined>
  /** Messages gone for good (flagged deleted, then expunged — only these, where the server can). */
  expunge(path: string, uids: number[]): Promise<void>
  /** A folder made; where it is then (some servers keep everything below the inbox). Fine when it is there already. */
  create(path: string): Promise<string>
  /** The folder IDLE watches between commands (the inbox). */
  watch(path: string): Promise<void>
  /** Back to the watched folder after commands in others — and a change for it, as what came meanwhile came unseen. */
  settle(): Promise<void>
  /** Whether the server still answers (after sleep a connection can look open and be dead). */
  ping(): Promise<void>
  close(): Promise<void>
  /** Gone at once, without a word to the server: it doesn't answer any more. */
  abort(err: Error): void
}

/** Who an SMTP server hands a mail to: the sender, and every recipient (Bcc too). */
export interface SmtpEnvelope {
  from: string
  to: string[]
}

export interface MailTransport {
  connect(server: MailServer, credentials: MailCredentials): Promise<MailSession>
  /** Signs in to the SMTP server once and leaves (account setup). */
  verifySmtp(server: MailServer, credentials: MailCredentials): Promise<void>
  /**
   * Sends a finished message as it is (`raw`: its headers and body, without Bcc). `mail-unknown` when the
   * server had all of it but its answer never came: it may be on its way, so nobody sends it again unasked.
   * Resolves the recipients the server refused while it took the mail for the others.
   */
  send(server: MailServer, credentials: MailCredentials, envelope: SmtpEnvelope, raw: Uint8Array): Promise<string[]>
}
