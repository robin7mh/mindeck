import type { MailAddress } from '../types/mail'
import type { MailFiles } from './files'

const FILE = 'contacts.json'

/** Someone written to: how often, and when last. */
interface Written {
  address: string
  name?: string
  count: number
  last: number
}

/** An address seen in mail (a sender, a recipient of what was sent). */
export interface SeenAddress {
  address: string
  name?: string
  date: number
}

/** Senders nobody writes to. */
const MACHINE = /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?|notifications?)([+.-]|@)/i

/**
 * Addresses for the recipient fields (`data/mail/contacts.json`): the people written to —
 * kept, as the cache can be dropped — first, by how often; then the ones mail came from.
 */
export class MailContacts {
  private written = new Map<string, Written>()
  private loaded = false

  constructor(private readonly files: MailFiles) {}

  /** A file that can't be read right now (EACCES) is never written over: a later record tries again first. */
  async load(): Promise<void> {
    try {
      const stored = await this.files.readJson<{ written?: unknown }>(FILE)
      for (const w of Array.isArray(stored?.written) ? (stored.written as Written[]) : []) {
        if (typeof w?.address === 'string' && typeof w.count === 'number') this.written.set(w.address.toLowerCase(), w)
      }
      this.loaded = true
    } catch (err) {
      console.warn('[mail] the contacts could not be read:', (err as Error).message)
    }
  }

  /** Mail went to these. */
  async record(addresses: MailAddress[], now: number): Promise<void> {
    if (!this.loaded) await this.load()
    if (!this.loaded) return
    for (const a of addresses) {
      const key = a.address.toLowerCase()
      const known = this.written.get(key)
      this.written.set(key, { address: known?.address ?? a.address, name: a.name || known?.name, count: (known?.count ?? 0) + 1, last: now })
    }
    await this.files.write(FILE, JSON.stringify({ written: [...this.written.values()] }))
  }

  /** The last account went: nobody written to from it stays known. */
  async clear(): Promise<void> {
    this.written.clear()
    await this.files.remove(FILE)
  }

  /** The best matches for what is typed (in the address or the name), never one's own. */
  suggest(query: string, seen: Iterable<SeenAddress>, own: (address: string) => boolean, limit = 8): MailAddress[] {
    const q = query.trim().toLowerCase()
    const all = new Map<string, { address: string; name?: string; written: number; seen: number; last: number }>()
    for (const w of this.written.values()) all.set(w.address.toLowerCase(), { address: w.address, name: w.name, written: w.count, seen: 0, last: w.last })
    for (const s of seen) {
      const key = s.address.toLowerCase()
      const entry = all.get(key)
      if (entry) {
        entry.seen++
        entry.name ||= s.name
        entry.last = Math.max(entry.last, s.date)
      } else if (!MACHINE.test(s.address)) all.set(key, { address: s.address, name: s.name, written: 0, seen: 1, last: s.date })
    }
    return [...all.values()]
      .filter((c) => !own(c.address) && (!q || c.address.toLowerCase().includes(q) || !!c.name?.toLowerCase().includes(q)))
      .sort((a, b) => b.written - a.written || b.seen - a.seen || b.last - a.last)
      .slice(0, limit)
      .map((c) => (c.name ? { name: c.name, address: c.address } : { address: c.address }))
  }
}
