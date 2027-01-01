import type { MailFiles } from './files'

/** A message's headers as text (they are ASCII). */
function headText(raw: Uint8Array): string {
  let text = ''
  for (let i = 0; i < raw.length && !text.endsWith('\r\n\r\n'); i += 1) text += String.fromCharCode(raw[i])
  return text
}

/** A sent mail whose copy isn't in the account's Sent folder yet. */
export interface SentCopy {
  id: string
  raw: Uint8Array
  messageId?: string
}

/**
 * Copies for Sent, kept as files (`copies/<account>_<not before>_<id>.eml`) until the server has
 * them: the mail went out, and its copy must not get lost with a dropped connection or a quit.
 */
export class SentCopies {
  constructor(
    private readonly files: MailFiles,
    private readonly uuid: () => string
  ) {}

  /** `after`: not to be put there before (epoch ms) — the provider may do it itself until then. */
  async add(accountId: string, raw: Uint8Array, after: number): Promise<void> {
    await this.files.write(`${accountId}_${after}_${this.uuid()}.eml`, raw)
  }

  private async names(accountId: string): Promise<string[]> {
    return (await this.files.list('')).filter((n) => n.startsWith(`${accountId}_`) && n.endsWith('.eml'))
  }

  /** Those whose time has come. */
  async list(accountId: string, now: number): Promise<SentCopy[]> {
    return Promise.all(
      (await this.names(accountId)).filter((n) => Number(n.slice(accountId.length + 1).split('_')[0]) <= now).map(async (id) => {
        const raw = (await this.files.read(id))!
        return { id, raw, messageId: /^message-id:\s*(<[^<>\s]+>)/im.exec(headText(raw))?.[1] }
      })
    )
  }

  async remove(id: string): Promise<void> {
    await this.files.remove(id)
  }

  async removeAccount(accountId: string): Promise<void> {
    for (const id of await this.names(accountId)) await this.remove(id)
  }
}
