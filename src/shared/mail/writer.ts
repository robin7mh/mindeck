import type { MailDraft, MailDraftAttachment, MailDraftKind, MailDraftUpdate, MailAddress, MailOutgoing } from '../types/mail'
import { concatBytes } from '@noble/hashes/utils.js'
import { fromBase64 } from '../crypto/bytes'
import type { StoredAccount } from './accounts'
import type { AccountSync } from './AccountSync'
import { forwardSubject, newMessageId, outgoingHtml, quoteHeader, replyRecipients, replySubject, threadHeaders, uniqueAddresses } from './compose'
import { MailContacts, type SeenAddress } from './contacts'
import { SentCopies } from './copies'
import { withCredentials } from './credentials'
import { DraftStore, type StoredDraft } from './drafts'
import { classify, mailError } from './errors'
import { safeFileName, type MailRef } from './ids'
import type { MailPlatform } from './files'
import type { ParsedMessage } from './html'
import type { MailCredentials, MailTransport } from './types'

/** How long "Undo" holds a mail back. */
export const UNDO_MS = 10_000
/** A draft goes to the Drafts folder this long after the last change (at once when the composer closes). */
export const UPLOAD_MS = 5_000
/** A mail's attachments together. */
export const MAX_ATTACHMENTS = 25 * 1024 * 1024
/** Pieces of a file nobody goes on sending are kept this long. */
export const UPLOAD_GONE_MS = 10 * 60_000
const sizeOf = (pieces: Uint8Array[]): number => pieces.reduce((n, p) => n + p.length, 0)
/** Not sent for a reason that passes: sent again by itself once the account is back. */
const PASSING = new Set(['mail-unreachable', 'mail-timeout'])
/** Their SMTP server puts what it sends into Sent itself: no copy of ours (it would be there twice). */
const SAVES_SENT = new Set(['gmail', 'workspace'])
/** Microsoft is said to do so, too, but nowhere promises it: ours follows a little later, only if none is there. */
const MAY_SAVE_SENT = new Set(['outlook', 'microsoft365'])
export const SENT_LATER_MS = 60_000

const OUTBOX = 'outbox.json'

/** A draft's copy in the Drafts folder is known again by its Message-ID. */
const DRAFT_ID = /^<draft\.\d+\.([0-9a-f-]{36})@mindeck\.invalid>$/

interface OutboxEntry {
  id: string
  accountId: string
  state: 'waiting' | 'sending' | 'failed'
  /** When it goes (for a start after a quit; the running app goes by its timer). */
  sendAt: number
  /** The same on every try: a mail that went out after all is one mail. */
  messageId: string
  /** Failed, and opened or changed since: it goes only when the user sends it. */
  held?: boolean
  error?: string
  message?: string
}

export interface WriterDeps {
  /** Its files: drafts/, outbox.json, contacts.json. */
  platform: MailPlatform
  account(id: string): StoredAccount | undefined
  accounts(): StoredAccount[]
  /** How the account signs in now (`fresh`: its last access token was refused). */
  credentials(id: string, fresh?: boolean): Promise<MailCredentials | undefined>
  /** The account's sync (throws for one that isn't there). */
  sync(id: string): AccountSync
  /** A message answered, forwarded or continued: where it is, and what it says. */
  original(id: string): Promise<{ ref: MailRef; parsed: ParsedMessage }>
  /** Marks a message (`\Answered`, `$Forwarded`). */
  mark(id: string, flag: string): void
  /** Addresses seen in the cached mail, for the suggestions. */
  seen(): Iterable<SeenAddress>
  transport: MailTransport
  publish(outgoing: MailOutgoing): void
  locale(): 'de' | 'en'
  now(): number
  /** How long Undo holds a mail back (default UNDO_MS). */
  undoMs?: number
}

/** What the app sees of a draft. */
function view(d: StoredDraft): MailDraft {
  return { id: d.id, accountId: d.accountId, kind: d.kind, to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, text: d.text, quote: d.quote, attachments: d.attachments, saved: d.saved, onServer: d.onServer }
}

async function quietly(what: string, fn: () => unknown): Promise<void> {
  try {
    await fn()
  } catch (err) {
    console.warn(`[mail] ${what}:`, classify(err).message)
  }
}

/**
 * Writing mail: drafts (as files, and in the account's Drafts folder a moment after each
 * change), sending through the account's SMTP server once "Undo" is over (a timer, never
 * the clock), the copy in Sent, the original marked answered — and the addresses for the
 * recipient fields.
 */
export class MailWriter {
  private readonly drafts: DraftStore
  private readonly contacts: MailContacts
  private readonly copies: SentCopies
  /** Copies going to Sent, per account: one run at a time. */
  private copying = new Map<string, Promise<void>>()
  private outbox = new Map<string, OutboxEntry>()
  /** The outbox file could be read (one that can't, right now, is never written over). */
  private outboxRead = true
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private uploadTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Files on their way here in pieces, by the sender's id. */
  private arriving = new Map<string, { draftId: string; pieces: Uint8Array[]; timer: ReturnType<typeof setTimeout> }>()
  private uploads = new Map<string, Promise<void>>()
  /** Drafts the user changed (one only opened and closed again is not kept). */
  private edited = new Set<string>()

  private readonly undoMs: number

  constructor(private readonly deps: WriterDeps) {
    const { files, uuid } = deps.platform
    this.undoMs = deps.undoMs ?? UNDO_MS
    this.drafts = new DraftStore(files.within('drafts'), uuid)
    this.contacts = new MailContacts(files)
    this.copies = new SentCopies(files.within('copies'), uuid)
  }

  async init(): Promise<void> {
    await this.drafts.load()
    for (const d of this.drafts.list()) this.edited.add(d.id)
    await this.contacts.load()
    let stored: { entries?: unknown } | undefined
    try {
      stored = await this.deps.platform.files.readJson<{ entries?: unknown }>(OUTBOX)
    } catch (err) {
      this.outboxRead = false
      console.error('[mail] the outbox could not be read:', (err as Error).message)
    }
    const entries = Array.isArray(stored?.entries) ? (stored.entries as OutboxEntry[]) : []
    for (const e of entries) {
      if (!this.drafts.get(e.id)) continue
      // Quit while it was going: whether it went out, nobody can tell — the user decides.
      this.outbox.set(e.id, e.state === 'sending' ? { ...e, state: 'failed', error: 'mail-unknown', message: undefined } : e)
    }
    // Waiting when the app quit: it goes now (a clock set back waits no longer than Undo would).
    for (const e of this.outbox.values()) if (e.state === 'waiting') this.schedule(e.id, Math.min(Math.max(0, e.sendAt - this.deps.now()), this.undoMs))
    if (entries.some((e) => e.state === 'sending')) await this.persist()
  }

  private async persist(): Promise<void> {
    if (!this.outboxRead) return
    await this.deps.platform.files.write(OUTBOX, JSON.stringify({ entries: [...this.outbox.values()] }))
  }

  private account(id: string): StoredAccount {
    const account = this.deps.account(id)
    if (!account) throw mailError('mail-unknown-account', 'There is no such mail account')
    return account
  }

  private own = (address: string): boolean => this.deps.accounts().some((a) => a.email.toLowerCase() === address.toLowerCase())

  private draft(id: string): StoredDraft {
    const draft = this.drafts.get(id)
    if (!draft) throw mailError('mail-draft-gone', 'There is no such draft')
    return draft
  }

  /** Waiting or going: it can't change any more. */
  private going(id: string): boolean {
    const state = this.outbox.get(id)?.state
    return state === 'waiting' || state === 'sending'
  }

  private notGoing(id: string): void {
    if (this.going(id)) throw mailError('mail-sent-already', 'This mail is on its way')
  }

  /** A new mail's text: room to write, then the signature (the delimiter "-- " as mail programs know it). */
  private signed(account: StoredAccount): string {
    const signature = account.signature?.trim()
    return signature ? `\n\n-- \n${signature}` : ''
  }

  private async copyAttachments(id: string, parsed: ParsedMessage): Promise<MailDraftAttachment[]> {
    const copied: MailDraftAttachment[] = []
    for (const [i, a] of parsed.attachments.entries()) {
      if (!a.inline) copied.push(await this.drafts.addFile(id, safeFileName(a.filename), a.contentType, parsed.files[i]))
    }
    return copied
  }

  async compose(req: { accountId?: string; reply?: { id: string; kind: Exclude<MailDraftKind, 'new'> }; draft?: string }): Promise<MailDraft> {
    if (req.draft) return this.continueDraft(req.draft)
    const id = this.drafts.newId()
    const now = this.deps.now()
    let draft: StoredDraft
    if (req.reply) {
      const { ref, parsed } = await this.deps.original(req.reply.id)
      const account = this.account(ref.accountId)
      const kind = req.reply.kind
      const quote = { header: quoteHeader(kind, parsed, this.deps.locale()), text: parsed.text }
      const base = { id, accountId: account.id, kind, bcc: [], text: this.signed(account), quote, quoteHtml: parsed.html && outgoingHtml(parsed.html), origin: req.reply.id, saved: now, onServer: false }
      draft =
        kind === 'forward'
          ? { ...base, to: [], cc: [], subject: forwardSubject(parsed.subject), references: [], attachments: await this.copyAttachments(id, parsed) }
          : { ...base, ...replyRecipients(parsed, kind, this.own), subject: replySubject(parsed.subject), ...threadHeaders(parsed), attachments: [] }
    } else {
      const account = this.account(req.accountId ?? this.deps.accounts()[0]?.id ?? '')
      draft = { id, accountId: account.id, kind: 'new', to: [], cc: [], bcc: [], subject: '', text: this.signed(account), attachments: [], references: [], saved: now, onServer: false }
    }
    await this.drafts.save(draft)
    return view(draft)
  }

  /** A message in Drafts, to go on writing: the draft it is a copy of, or a new one made from it (written elsewhere). */
  private async continueDraft(mailId: string): Promise<MailDraft> {
    const { ref, parsed } = await this.deps.original(mailId)
    const same = (d: StoredDraft): boolean => d.server?.path === ref.path && d.server.uid === ref.uid && d.server.uidValidity === ref.uidValidity
    const ours = this.drafts.get(DRAFT_ID.exec(parsed.messageId ?? '')?.[1] ?? '')
    const local = this.drafts.list().find(same) ?? ours
    if (local) return view(local)
    const id = this.drafts.newId()
    const draft: StoredDraft = {
      id,
      accountId: ref.accountId,
      kind: 'new',
      to: parsed.to,
      cc: parsed.cc,
      bcc: parsed.bcc,
      subject: parsed.subject,
      text: parsed.text,
      attachments: await this.copyAttachments(id, parsed),
      inReplyTo: parsed.inReplyTo,
      references: parsed.references,
      saved: this.deps.now(),
      onServer: true,
      server: { path: ref.path, uidValidity: ref.uidValidity, uid: ref.uid }
    }
    await this.drafts.save(draft)
    return view(draft)
  }

  /** Changes saved here, in the Drafts folder in a moment; no change at all: the draft as it is. Closed unchanged, it is not kept. */
  async saveDraft(update: MailDraftUpdate): Promise<MailDraft> {
    const draft = this.draft(update.id)
    const { id, close, ...fields } = update
    const changed = Object.values(fields).some((v) => v !== undefined)
    if (!changed && !close) return view(draft)
    this.notGoing(id)
    const next: StoredDraft = { ...draft }
    if (fields.accountId !== undefined && fields.accountId !== draft.accountId) {
      next.accountId = this.account(fields.accountId).id
      // The copy in the other account's Drafts goes; the new account's comes with the next upload.
      this.dropServerCopy(draft)
      next.server = undefined
    }
    if (fields.to) next.to = fields.to
    if (fields.cc) next.cc = fields.cc
    if (fields.bcc) next.bcc = fields.bcc
    if (fields.subject !== undefined) next.subject = fields.subject
    if (fields.text !== undefined) next.text = fields.text
    if (fields.quote === null) {
      next.quote = undefined
      next.quoteHtml = undefined
    }
    if (fields.attachments) next.attachments = draft.attachments.filter((a) => fields.attachments!.includes(a.id))
    if (changed) {
      this.edited.add(id)
      next.saved = this.deps.now()
      next.onServer = false
      await this.hold(id)
    }
    if (close && !this.edited.has(id)) {
      clearTimeout(this.uploadTimers.get(id))
      await this.drafts.remove(id)
      return view(next)
    }
    await this.drafts.save(next)
    if (fields.attachments) await this.drafts.prune(next)
    this.uploadLater(id, close ? 0 : UPLOAD_MS)
    return view(next)
  }

  /** A big file from another device comes in pieces, in order; `attach` brings the last one. */
  attachPiece(draftId: string, upload: string, offset: number, data: string): void {
    this.draft(draftId)
    this.notGoing(draftId)
    const before = offset === 0 ? [] : this.takePieces(draftId, upload)
    const pieces = [...before, fromBase64(data)]
    if (sizeOf(before) !== offset) throw mailError('mail-file', 'The pieces of the file do not fit together')
    if (sizeOf(pieces) > MAX_ATTACHMENTS) throw mailError('mail-too-large', 'The attachments of a mail are 25 MB together at most')
    clearTimeout(this.arriving.get(upload)?.timer)
    // The device went away in the middle: what came is dropped.
    this.arriving.set(upload, { draftId, pieces, timer: setTimeout(() => this.arriving.delete(upload), UPLOAD_GONE_MS) })
  }

  /** The pieces that came so far; they are the caller's now. */
  private takePieces(draftId: string, upload: string): Uint8Array[] {
    const found = this.arriving.get(upload)
    if (found?.draftId !== draftId) throw mailError('mail-file', 'The pieces of the file are no longer there')
    clearTimeout(found.timer)
    this.arriving.delete(upload)
    return found.pieces
  }

  /** A file for the draft, whole — or its last piece (`upload`: the ones before it). */
  async attach(draftId: string, filename: string, contentType: string | undefined, data: string, upload?: string): Promise<MailDraftAttachment> {
    this.draft(draftId)
    this.notGoing(draftId)
    const before = upload === undefined ? [] : this.takePieces(draftId, upload)
    return this.addAttachment(draftId, filename, contentType, concatBytes(...before, fromBase64(data)))
  }

  /** A file given whole (`attachFile` of the desktop). */
  attachBytes(draftId: string, filename: string, content: Uint8Array): Promise<MailDraftAttachment> {
    return this.addAttachment(draftId, filename, undefined, content)
  }

  /** Whether files can go to this draft now; throws why not. */
  open(draftId: string): void {
    this.draft(draftId)
    this.notGoing(draftId)
  }

  private async addAttachment(id: string, filename: string, contentType: string | undefined, content: Uint8Array): Promise<MailDraftAttachment> {
    if (this.draft(id).attachments.reduce((n, a) => n + a.size, 0) + content.length > MAX_ATTACHMENTS) throw mailError('mail-too-large', 'The attachments of a mail are 25 MB together at most')
    const name = safeFileName(filename)
    const attachment = await this.drafts.addFile(id, name, contentType || this.deps.platform.typeOf(name), content)
    await this.hold(id)
    // Read again after the file is written: what changed meanwhile (another file) stays.
    const current = this.draft(id)
    this.edited.add(id)
    await this.drafts.save({ ...current, attachments: [...current.attachments, attachment], saved: this.deps.now(), onServer: false })
    this.uploadLater(id, UPLOAD_MS)
    return attachment
  }

  async discardDraft(id: string): Promise<void> {
    const draft = this.drafts.get(id)
    if (!draft) return
    this.notGoing(id)
    clearTimeout(this.uploadTimers.get(id))
    if (this.outbox.delete(id)) await this.persist()
    this.edited.delete(id)
    await this.drafts.remove(id)
    this.dropServerCopy(draft)
  }

  /** A draft's copy in Drafts gone (with the queue: also offline). */
  private dropServerCopy(draft: StoredDraft): void {
    const server = draft.server
    if (!server) return
    try {
      this.deps.sync(draft.accountId).expunge(server.path, server.uidValidity, [server.uid])
    } catch {
      // the account went: its copy with it
    }
  }

  private uploadLater(id: string, ms: number): void {
    clearTimeout(this.uploadTimers.get(id))
    if (!ms) return void this.upload(id)
    this.uploadTimers.set(
      id,
      setTimeout(() => void this.upload(id), ms)
    )
  }

  /** One upload of a draft at a time; a failed one waits for the next change or the account to be back. */
  private upload(id: string): Promise<void> {
    const run = (this.uploads.get(id) ?? Promise.resolve()).then(() => quietly('a draft could not be saved in Drafts', () => this.uploadNow(id)))
    this.uploads.set(id, run)
    return run
  }

  private async uploadNow(id: string): Promise<void> {
    const due = (): StoredDraft | undefined => {
      const d = this.drafts.get(id)
      return d && !d.onServer && !this.going(id) ? d : undefined
    }
    const accountId = due()?.accountId
    const sync = accountId === undefined ? undefined : this.deps.sync(accountId)
    const path = sync?.online ? await sync.place('drafts') : undefined
    // (As it is now: making the folder took a moment.)
    const draft = due()
    if (!sync || !path || draft?.accountId !== accountId || !draft) return
    const saved = draft.saved
    const messageId = `<draft.${saved}.${id}@mindeck.invalid>`
    const raw = await this.mime(draft, messageId, new Date(this.deps.now()), true)
    const placed = await sync.append(path, raw, ['\\Draft', '\\Seen'], messageId)
    const here = placed.uid ? { path, uidValidity: placed.uidValidity, uid: placed.uid } : undefined
    const current = this.drafts.get(id)
    // Sent or thrown away meanwhile: this copy goes too.
    if (!current || this.going(id)) {
      if (here) sync.expunge(here.path, here.uidValidity, [here.uid])
      return
    }
    await this.drafts.save({ ...current, server: here, onServer: current.saved === saved })
    if (current.server) this.dropServerCopy(current)
  }

  private async mime(draft: StoredDraft, messageId: string, date: Date, keepBcc = false): Promise<Uint8Array> {
    const account = this.account(draft.accountId)
    const attachments = await Promise.all(draft.attachments.map(async (a) => ({ filename: a.filename, contentType: a.contentType, content: await this.drafts.file(draft.id, a.id) })))
    return this.deps.platform.build({
      // An account added without a name has its address as one: no name then.
      from: account.name && account.name !== account.email ? { name: account.name, address: account.email } : { address: account.email },
      to: draft.to,
      cc: draft.cc,
      bcc: draft.bcc,
      subject: draft.subject,
      text: draft.text,
      kind: draft.kind,
      quote: draft.quote && { ...draft.quote, html: draft.quoteHtml },
      inReplyTo: draft.inReplyTo,
      references: draft.references,
      messageId,
      date,
      attachments,
      keepBcc
    })
  }

  /** (Every entry has its draft: one goes only with the other.) */
  private outgoing(e: OutboxEntry): MailOutgoing {
    const draft = this.draft(e.id)
    const out: MailOutgoing = { id: e.id, accountId: e.accountId, subject: draft.subject, to: draft.to, state: e.state }
    if (e.state === 'waiting') out.undoMs = Math.min(this.undoMs, Math.max(0, e.sendAt - this.deps.now()))
    if (e.error) out.error = e.error
    if (e.message) out.message = e.message
    return out
  }

  /** The draft saved and on its way once Undo is over. */
  async send(update: MailDraftUpdate): Promise<MailOutgoing> {
    this.draft(update.id)
    // Waiting or going already: never a second time.
    this.notGoing(update.id)
    await this.saveDraft({ ...update, close: undefined })
    const draft = this.draft(update.id)
    if (!draft.to.length && !draft.cc.length && !draft.bcc.length) throw mailError('mail-no-recipient', 'The mail has no recipient')
    const account = this.account(draft.accountId)
    clearTimeout(this.uploadTimers.get(draft.id))
    const entry: OutboxEntry = { id: draft.id, accountId: account.id, state: 'waiting', sendAt: this.deps.now() + this.undoMs, messageId: this.outbox.get(draft.id)?.messageId ?? newMessageId(account.email, this.deps.platform.uuid()) }
    this.outbox.set(draft.id, entry)
    await this.persist()
    this.schedule(draft.id, this.undoMs)
    const out = { ...this.outgoing(entry), undoMs: this.undoMs }
    this.deps.publish(out)
    return out
  }

  private schedule(id: string, ms: number): void {
    clearTimeout(this.timers.get(id))
    this.timers.set(
      id,
      setTimeout(() => void this.deliver(id), ms)
    )
  }

  /** What waits for Undo goes at once (a phone's app is about to be put to sleep); resolves when it went, or didn't. */
  async flush(): Promise<void> {
    const waiting = [...this.outbox.values()].filter((e) => e.state === 'waiting')
    for (const e of waiting) clearTimeout(this.timers.get(e.id))
    await Promise.all(waiting.map((e) => this.deliver(e.id)))
  }

  /** Not sent after all: the draft again (it goes to Drafts in a moment). Too late once it is going. */
  async undoSend(id: string): Promise<MailDraft> {
    const entry = this.outbox.get(id)
    if (entry?.state === 'sending' || !this.drafts.get(id)) throw mailError('mail-sent-already', 'This mail is on its way')
    if (entry?.state === 'waiting') {
      clearTimeout(this.timers.get(id))
      this.timers.delete(id)
      this.outbox.delete(id)
      await this.persist()
      this.uploadLater(id, UPLOAD_MS)
    }
    await this.hold(id)
    return view(this.draft(id))
  }

  /** A mail that wasn't sent is in the user's hands again: it never goes by itself any more, half-written. */
  private async hold(id: string): Promise<void> {
    const entry = this.outbox.get(id)
    if (entry?.state !== 'failed' || entry.held) return
    this.outbox.set(id, { ...entry, held: true })
    await this.persist()
  }

  private async deliver(id: string): Promise<void> {
    this.timers.delete(id)
    // Only its timer (waiting) or online() (failed) start it: never one that is going.
    const entry = this.outbox.get(id)!
    const draft = this.draft(id)
    const going: OutboxEntry = { ...entry, state: 'sending', error: undefined, message: undefined }
    this.outbox.set(id, going)
    await this.persist()
    this.deps.publish(this.outgoing(going))
    const date = new Date(this.deps.now())
    let copy: Uint8Array | undefined
    let copyAfter = 0
    let refused: string[]
    try {
      const account = this.account(draft.accountId)
      const raw = await this.mime(draft, entry.messageId, date)
      // The copy for Sent (with the Bcc only the sender sees) — unless the provider keeps one itself (Gmail).
      const sync = this.deps.sync(account.id)
      if (!SAVES_SENT.has(account.provider ?? '') && !sync.gmail) copy = await this.mime(draft, entry.messageId, date, true)
      if (MAY_SAVE_SENT.has(account.provider ?? '')) copyAfter = SENT_LATER_MS
      const to = uniqueAddresses([...draft.to, ...draft.cc, ...draft.bcc]).map((a) => a.address)
      refused = await withCredentials(
        (fresh) => this.deps.credentials(account.id, fresh),
        (credentials) => this.deps.transport.send(account.smtp, credentials, { from: account.email, to }, raw)
      )
    } catch (err) {
      const { code, message } = classify(err)
      const failed: OutboxEntry = { ...going, state: 'failed', error: code, message }
      this.outbox.set(id, failed)
      await quietly('the outbox could not be saved', () => this.persist())
      this.deps.publish(this.outgoing(failed))
      // Not sent: kept as a draft, also in Drafts.
      this.uploadLater(id, 0)
      return
    }
    // Sent: from here on nothing makes it fail — the rest is done as far as it goes. The copy for Sent first, on disk.
    if (copy) await quietly('the copy for Sent could not be kept', () => this.copies.add(draft.accountId, copy, this.deps.now() + copyAfter))
    this.deps.publish({ ...this.outgoing(going), state: 'sent', ...(refused.length ? { refused } : {}) })
    this.outbox.delete(id)
    this.edited.delete(id)
    await quietly('the outbox could not be saved', () => this.persist())
    await quietly('the draft could not be removed', () => this.drafts.remove(id))
    this.dropServerCopy(draft)
    await quietly('the contacts could not be saved', () => this.contacts.record(uniqueAddresses([...draft.to, ...draft.cc, ...draft.bcc]), date.getTime()))
    if (copy) await this.saveCopies(draft.accountId)
    if (draft.origin) await quietly('the original could not be marked', () => this.deps.mark(draft.origin!, draft.kind === 'forward' ? '$Forwarded' : '\\Answered'))
  }

  /** The copies waiting for this account's Sent folder; one that can't go now stays for the next time. */
  private saveCopies(accountId: string): Promise<void> {
    const run = (this.copying.get(accountId) ?? Promise.resolve()).then(() =>
      quietly('the copy for Sent could not be saved', async () => {
        const sync = this.deps.sync(accountId)
        for (const copy of await this.copies.list(accountId, this.deps.now())) {
          // (Undefined only for Gmail, of which there are no copies.)
          await sync.append((await sync.place('sent'))!, copy.raw, ['\\Seen'], copy.messageId, true)
          await this.copies.remove(copy.id)
        }
      })
    )
    this.copying.set(accountId, run)
    return run
  }

  /** The account is back (and every few minutes): copies for Sent, drafts not yet in Drafts, mail not sent for a passing reason go now. */
  online(accountId: string): void {
    void this.saveCopies(accountId)
    for (const d of this.drafts.list()) if (d.accountId === accountId && !d.onServer && this.edited.has(d.id) && !this.going(d.id)) this.uploadLater(d.id, 0)
    for (const e of this.outbox.values()) if (e.accountId === accountId && e.state === 'failed' && !e.held && PASSING.has(e.error!)) void this.deliver(e.id)
  }

  outboxList(): MailOutgoing[] {
    return [...this.outbox.values()].map((e) => this.outgoing(e))
  }

  suggest(query: string, limit?: number): MailAddress[] {
    return this.contacts.suggest(query, this.deps.seen(), this.own, limit)
  }

  /** An account removed: its drafts and its mail not yet sent go with it. */
  async removeAccount(accountId: string): Promise<void> {
    for (const d of this.drafts.list().filter((x) => x.accountId === accountId)) {
      clearTimeout(this.timers.get(d.id))
      clearTimeout(this.uploadTimers.get(d.id))
      this.outbox.delete(d.id)
      this.edited.delete(d.id)
      await this.drafts.remove(d.id)
    }
    await this.copies.removeAccount(accountId)
    if (this.deps.accounts().every((a) => a.id === accountId)) await this.contacts.clear()
    await this.persist()
  }

  dispose(): void {
    for (const t of [...this.timers.values(), ...this.uploadTimers.values()]) clearTimeout(t)
    for (const { timer } of this.arriving.values()) clearTimeout(timer)
    this.timers.clear()
    this.uploadTimers.clear()
    this.arriving.clear()
  }
}
