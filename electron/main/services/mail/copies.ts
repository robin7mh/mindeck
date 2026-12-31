import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { writeAtomic } from '../../lib/writeAtomic'

/** A sent mail whose copy isn't in the account's Sent folder yet. */
export interface SentCopy {
  id: string
  raw: Buffer
  messageId?: string
}

/**
 * Copies for Sent, kept as files (`copies/<account>_<id>.eml`, 0600) until the server has
 * them: the mail went out, and its copy must not get lost with a dropped connection or a quit.
 */
export class SentCopies {
  constructor(private readonly dir: string) {}

  async add(accountId: string, raw: Buffer): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    await writeAtomic(join(this.dir, `${accountId}_${randomUUID()}.eml`), raw, 0o600)
  }

  private async names(accountId: string): Promise<string[]> {
    const names = await readdir(this.dir).catch(() => [] as string[])
    return names.filter((n) => n.startsWith(`${accountId}_`) && n.endsWith('.eml'))
  }

  async list(accountId: string): Promise<SentCopy[]> {
    return Promise.all(
      (await this.names(accountId)).map(async (id) => {
        const raw = await readFile(join(this.dir, id))
        return { id, raw, messageId: /^message-id:\s*(<[^<>\s]+>)/im.exec(raw.toString('latin1'))?.[1] }
      })
    )
  }

  async remove(id: string): Promise<void> {
    await rm(join(this.dir, id), { force: true })
  }

  async removeAccount(accountId: string): Promise<void> {
    for (const id of await this.names(accountId)) await this.remove(id)
  }
}
