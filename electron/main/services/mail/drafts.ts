import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { MailDraft, MailDraftAttachment } from '@shared/types/mail'
import { writeAtomic } from '../../lib/writeAtomic'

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
 * `drafts/<id>/files/` — mode 0600 in 0700 folders, as the rest of the mail.
 */
export class DraftStore {
  private drafts = new Map<string, StoredDraft>()
  /** What goes on in each draft's folder right now. */
  private readonly turns = new Map<string, Promise<void>>()

  constructor(private readonly dir: string) {}

  private folder(id: string): string {
    return join(this.dir, id)
  }

  async load(): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    for (const id of await readdir(this.dir)) {
      if (!ID.test(id)) continue
      try {
        const draft = JSON.parse(await readFile(join(this.folder(id), 'draft.json'), 'utf8')) as StoredDraft
        if (draft.id === id) this.drafts.set(id, draft)
      } catch {
        // half-written or damaged: left alone
      }
    }
  }

  list(): StoredDraft[] {
    return [...this.drafts.values()]
  }

  get(id: string): StoredDraft | undefined {
    return this.drafts.get(id)
  }

  newId(): string {
    return randomUUID()
  }

  async save(draft: StoredDraft): Promise<void> {
    this.drafts.set(draft.id, draft)
    await this.inTurn(draft.id, async () => {
      if (!this.drafts.has(draft.id)) return // thrown away or sent meanwhile: it must not come back
      await mkdir(join(this.folder(draft.id), 'files'), { recursive: true, mode: 0o700 })
      await writeAtomic(join(this.folder(draft.id), 'draft.json'), JSON.stringify(draft), 0o600)
    })
  }

  /** A file kept with the draft (not yet in its list: the caller adds it and saves). */
  async addFile(id: string, filename: string, contentType: string, content: Buffer): Promise<MailDraftAttachment> {
    const attachment: MailDraftAttachment = { id: randomUUID(), filename, contentType, size: content.length }
    await this.inTurn(id, async () => {
      await mkdir(join(this.folder(id), 'files'), { recursive: true, mode: 0o700 })
      await writeFile(join(this.folder(id), 'files', attachment.id), content, { mode: 0o600 })
    })
    return attachment
  }

  file(id: string, attachmentId: string): Promise<Buffer> {
    return readFile(join(this.folder(id), 'files', attachmentId))
  }

  /** The files no longer in the draft's list. */
  async prune(draft: StoredDraft): Promise<void> {
    const keep = new Set(draft.attachments.map((a) => a.id))
    const files = await readdir(join(this.folder(draft.id), 'files')).catch(() => [] as string[])
    await Promise.all(files.filter((f) => !keep.has(f)).map((f) => rm(join(this.folder(draft.id), 'files', f), { force: true })))
  }

  async remove(id: string): Promise<void> {
    this.drafts.delete(id)
    await this.inTurn(id, () => rm(this.folder(id), { recursive: true, force: true }))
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
