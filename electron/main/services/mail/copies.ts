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
 * Copies for Sent, kept as files (`copies/<account>_<not before>_<id>.eml`, 0600) until the server has
 * them: the mail went out, and its copy must not get lost with a dropped connection or a quit.
 */
export class SentCopies {
  constructor(private readonly dir: string) {}

  /** `after`: not to be put there before (epoch ms) — the provider may do it itself until then. */
  async add(accountId: string, raw: Buffer, after: number): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    await writeAtomic(join(this.dir, `${accountId}_${after}_${randomUUID()}.eml`), raw, 0o600)
  }

  private async names(accountId: string): Promise<string[]> {
    const names = await readdir(this.dir).catch(() => [] as string[])
    return names.filter((n) => n.startsWith(`${accountId}_`) && n.endsWith('.eml'))
  }

  /** Those whose time has come. */
  async list(accountId: string, now: number): Promise<SentCopy[]> {
    return Promise.all(
      (await this.names(accountId)).filter((n) => Number(n.slice(accountId.length + 1).split('_')[0]) <= now).map(async (id) => {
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
