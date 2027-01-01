import type { MailDraft, MailDraftAttachment } from '../types/mail'
import { mailError } from './errors'
import type { MailFiles } from './files'

/** A draft as the core keeps it: what the app sees, and what only the mail needs. */
export interface StoredDraft extends MailDraft {
  inReplyTo?: string
  references: string[]
  /** The message answered or forwarded (its mail id): marked once this is sent. */
  origin?: string
  /** The original's safe HTML, for the quote's HTML part. */
  quoteHtml?: string
  /** Its copy in the account's Drafts folder. */
  server?: { path: string; uidValidity: string; uid: number }
}

const ID = /^[0-9a-f-]{36}$/

/**
 * Drafts as files (Architecture §11.5): `drafts/<id>/draft.json` and its attachments in
 * `drafts/<id>/files/`.
 */
export class DraftStore {
  private drafts = new Map<string, StoredDraft>()
  /** What goes on in each draft's folder right now. */
  private readonly turns = new Map<string, Promise<void>>()

  constructor(
    private readonly files: MailFiles,
    private readonly uuid: () => string
  ) {}

  async load(): Promise<void> {
    for (const id of await this.files.list('')) {
      if (!ID.test(id)) continue
      // Damaged or unreadable: left alone.
      const draft = await this.files.readJson<StoredDraft>(`${id}/draft.json`).catch(() => undefined)
      if (draft?.id === id) this.drafts.set(id, draft)
    }
  }

  list(): StoredDraft[] {
    return [...this.drafts.values()]
  }

  get(id: string): StoredDraft | undefined {
    return this.drafts.get(id)
  }

  newId(): string {
    return this.uuid()
  }

  async save(draft: StoredDraft): Promise<void> {
    this.drafts.set(draft.id, draft)
    await this.inTurn(draft.id, async () => {
      if (!this.drafts.has(draft.id)) return // thrown away or sent meanwhile: it must not come back
      await this.files.write(`${draft.id}/draft.json`, JSON.stringify(draft))
    })
  }

  /** A file kept with the draft (not yet in its list: the caller adds it and saves). */
  async addFile(id: string, filename: string, contentType: string, content: Uint8Array): Promise<MailDraftAttachment> {
    const attachment: MailDraftAttachment = { id: this.uuid(), filename, contentType, size: content.length }
    await this.inTurn(id, () => this.files.write(`${id}/files/${attachment.id}`, content))
    return attachment
  }

  async file(id: string, attachmentId: string): Promise<Uint8Array> {
    const content = await this.files.read(`${id}/files/${attachmentId}`)
    if (!content) throw mailError('mail-file', 'An attachment of this draft is no longer there')
    return content
  }

  /** The files no longer in the draft's list. */
  async prune(draft: StoredDraft): Promise<void> {
    const keep = new Set(draft.attachments.map((a) => a.id))
    const files = await this.files.list(`${draft.id}/files`)
    await Promise.all(files.filter((f) => !keep.has(f)).map((f) => this.files.remove(`${draft.id}/files/${f}`)))
  }

  async remove(id: string): Promise<void> {
    this.drafts.delete(id)
    await this.inTurn(id, () => this.files.remove(id))
  }

  /** What touches a draft's folder happens one after the other: nothing is written while the folder goes. */
  private inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
    const turn = (this.turns.get(id) ?? Promise.resolve()).then(work)
    // Done or failed: the next one runs either way.
    const over = () => {}
    const settled = turn.then(over, over)
    this.turns.set(id, settled)
    void settled.then(() => this.turns.get(id) === settled && this.turns.delete(id))
    return turn
  }
}
