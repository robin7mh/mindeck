import { randomUUID } from 'node:crypto'
import type { CloudCall } from '@shared/memory/cloudSync'

interface Item {
  seq: number
  head: string | null
  body: string | null
}
const coded = (code: string) => Object.assign(new Error(code), { code })

/**
 * Mindeck Cloud's vault as `mindeck-cloud/src/modules/vault/routes.ts` behaves (its own tests run against Postgres),
 * small pages so that paging is always part of it.
 */
export class FakeCloudVault {
  vault: { id: string; check: string } | null = null
  seq = 0
  items = new Map<string, Item>()
  /** Bytes it has room for. */
  quota = Infinity
  /** Bodies larger than this are left out of the list. */
  inline = 200
  page = 3
  calls: { method: string; path: string; body?: unknown }[] = []
  /** Runs before the next call of this kind is answered: what another device does at that very moment. */
  before: { match: RegExp; run: () => void | Promise<void> } | null = null

  readonly call: CloudCall = async <T>(method: string, path: string, body?: object): Promise<T> => {
    this.calls.push({ method, path, body })
    const hook = this.before
    if (hook?.match.test(`${method} ${path}`)) {
      this.before = null
      await hook.run()
    }
    return structuredClone(this.answer(method, new URL(path, 'http://cloud.test'), body)) as T
  }

  private view() {
    return this.vault && { ...this.vault, seq: this.seq, bytes: this.bytes(), items: [...this.items.values()].filter((i) => i.head).length, quota: 200 * 1024 * 1024, itemLimit: 8 * 1024 * 1024 }
  }
  private bytes() {
    return [...this.items.values()].reduce((n, i) => n + (i.body?.length ?? 0), 0)
  }

  private answer(method: string, url: URL, body: any): unknown {
    const route = `${method} ${url.pathname}`
    if (route === 'GET /v1/vault') return { vault: this.view() }
    if (route === 'POST /v1/vault') {
      if (this.vault) throw coded('vault_exists')
      this.vault = { id: randomUUID(), check: body.check }
      return { vault: this.view() }
    }
    if ((body?.vault ?? url.searchParams.get('vault')) !== this.vault?.id) throw coded('vault_gone')
    if (route === 'DELETE /v1/vault') {
      this.vault = null
      this.items.clear()
      this.seq = 0
      return undefined
    }
    if (route === 'GET /v1/vault/changes') {
      const since = Number(url.searchParams.get('since'))
      const all = [...this.items].filter(([, i]) => i.seq > since).sort((a, b) => a[1].seq - b[1].seq)
      const list = all.slice(0, this.page)
      const more = list.length < all.length
      return {
        more,
        seq: more ? list.at(-1)![1].seq : this.seq,
        items: list.map(([item, i]) => (i.head ? { item, seq: i.seq, head: i.head, size: i.body!.length, ...(i.body!.length <= this.inline ? { body: i.body } : {}) } : { item, seq: i.seq, deleted: true }))
      }
    }
    if (route === 'POST /v1/vault/changes') {
      const results = body.changes.map((c: { item: string; deleted?: true; head: string; body: string; expected: number }) => {
        const was = this.items.get(c.item)
        const there = !!was?.head
        if (was ? was.seq !== c.expected && (there || c.expected !== 0) : c.expected !== 0) return { item: c.item, error: 'conflict' }
        if (c.deleted) {
          if (there) this.items.set(c.item, { seq: ++this.seq, head: null, body: null })
          return { item: c.item, seq: there ? this.seq : c.expected }
        }
        if (this.bytes() - (was?.body?.length ?? 0) + c.body.length > this.quota) return { item: c.item, error: 'full' }
        this.items.set(c.item, { seq: ++this.seq, head: c.head, body: c.body })
        return { item: c.item, seq: this.seq }
      })
      return { seq: this.seq, results }
    }
    const item = this.items.get(url.pathname.split('/').at(-1)!)
    if (!item?.head) throw coded('not_found')
    return item
  }
}
