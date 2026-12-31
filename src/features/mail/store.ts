import { create } from 'zustand'
import { errorMessage, ipc, onEvent } from '@shared/ipc/client'
import type { MailAccount, MailDraft, MailEnvelope, MailFolder, MailFolderRole, MailList, MailMoveTarget, MailOutgoing } from '@shared/types/mail'
import { getT } from '@/lib/i18n'

/** What the list shows: one account's folder, or every account's (All Inboxes: `accountId: 'all'`). */
export interface Mailbox {
  accountId: string
  folder?: string
  role?: MailFolderRole
}

/** The most messages `mail:list` gives at once. */
const PAGE_MAX = 200

export const ALL_INBOXES: Mailbox = { accountId: 'all', role: 'inbox' }

interface MailState {
  accounts: MailAccount[]
  /** Loaded once the accounts are (false until then: no "no account" flash). */
  ready: boolean
  folders: Record<string, MailFolder[]>
  box: Mailbox
  /** Accounts folded open (true) or closed (false) by hand in the sidebar, by id. */
  unfolded: Record<string, boolean>
  items: MailEnvelope[]
  more: boolean
  loading: boolean
  selected?: string
  /** A search running or shown (null: none). */
  query: string
  results: MailEnvelope[] | null
  searching: boolean
  error?: string
  /** The account being set up or changed (`new`), shown instead of a message. */
  setup?: 'new' | string
  /** The mail being written, shown instead of a message. */
  compose?: MailDraft
  /** Mail on its way, sent or not sent: shown at the bottom until it went (or was dismissed). */
  outgoing: MailOutgoing[]
  /** Loads and follows the accounts and the open box; returns the unsubscribe. */
  connect: () => () => void
  loadAccounts: () => Promise<void>
  loadFolders: (accountId: string) => Promise<void>
  choose: (box: Mailbox) => void
  load: () => Promise<void>
  loadMore: () => Promise<void>
  select: (id: string | undefined) => void
  search: (query: string) => Promise<void>
  flag: (ids: string[], change: { seen?: boolean; flagged?: boolean }) => Promise<void>
  move: (ids: string[], to: MailMoveTarget) => Promise<void>
  /** A message in the Trash about to go for good: the reader asks first. */
  deleting?: string
  /** Into the Trash; one that is there already: asks whether it goes for good. */
  trash: (id: string) => void
  /** Gone for good (from the Trash). */
  remove: (id: string) => Promise<void>
  /** A new mail, a reply (to all), a forward, or a draft from Drafts to go on writing — opened in the composer. */
  write: (req: { accountId?: string; reply?: { id: string; kind: 'reply' | 'replyAll' | 'forward' }; draft?: string }) => Promise<void>
  /** A mail went to the core to be sent (or changed on its way): shown, or updated. */
  track: (out: MailOutgoing) => void
  /** Not sent after all: back in the composer. */
  undo: (id: string) => Promise<void>
  /** A mail that wasn't sent, opened again. */
  reopen: (id: string) => Promise<void>
  dismiss: (id: string) => void
}

/** A mail error in the UI's language (the core's own words where there is none). */
export function mailError(err: unknown): string {
  const code = (err as { code?: unknown }).code
  return (typeof code === 'string' && getT().mail.errors[code]) || errorMessage(err)
}

/** The same box (its own folder, or the same role in every account). */
export function sameBox(a: Mailbox, b: Mailbox): boolean {
  return a.accountId === b.accountId && a.folder === b.folder && a.role === b.role
}

/** The list after a change: the ids dropped (moved), or their flags changed — before the core says so. */
function locally(items: MailEnvelope[], ids: string[], change: { seen?: boolean; flagged?: boolean } | 'gone'): MailEnvelope[] {
  const set = new Set(ids)
  if (change === 'gone') return items.filter((e) => !set.has(e.id))
  return items.map((e) => (set.has(e.id) ? { ...e, seen: change.seen ?? e.seen, flagged: change.flagged ?? e.flagged } : e))
}

/** The core gives 200 at most: what was loaded below that stays (the list doesn't jump back while one scrolls). */
export function keepOlder(page: MailList, items: MailEnvelope[]): MailEnvelope[] {
  const last = page.items.at(-1)
  if (!page.more || !last) return page.items
  const known = new Set(page.items.map((e) => e.id))
  return [...page.items, ...items.slice(PAGE_MAX).filter((e) => e.date <= last.date && !known.has(e.id))]
}

/** Mail in Mindeck, as the UI sees it. Lists and messages come from the core's cache; it tells when they change. */
export const useMail = create<MailState>((set, get) => {
  let reload: number | undefined
  let generation = 0
  const later = () => {
    window.clearTimeout(reload)
    reload = window.setTimeout(() => void get().load(), 150)
  }
  /** Messages leave the list at once; the core says no: the list as it has it, and why. */
  const takeOut = async (ids: string[], run: () => Promise<unknown>): Promise<void> => {
    const { items, results, selected } = get()
    // The next message takes the place of the one that went (as in Apple Mail).
    const list = results ?? items
    const at = list.findIndex((e) => e.id === selected)
    const rest = locally(list, ids, 'gone')
    const next = selected && ids.includes(selected) ? rest[Math.min(Math.max(at, 0), rest.length - 1)]?.id : selected
    set({ items: locally(items, ids, 'gone'), results: results && rest, selected: next })
    try {
      await run()
    } catch (err) {
      await get().load()
      set({ error: mailError(err) })
    }
  }
  return {
    accounts: [],
    ready: false,
    folders: {},
    box: ALL_INBOXES,
    unfolded: {},
    items: [],
    more: false,
    loading: false,
    query: '',
    results: null,
    searching: false,
    outgoing: [],

    connect: () => {
      void get()
        .loadAccounts()
        .then(() => get().load())
      const offs = [
        onEvent('mail:status', ({ accountId, status }) => set((s) => ({ accounts: s.accounts.map((a) => (a.id === accountId ? { ...a, status } : a)) }))),
        onEvent('mail:changed', ({ accountId, folder }) => {
          const { box, accounts } = get()
          if (!folder) {
            // The folders changed (or the account went): their list and counts again.
            if (accounts.some((a) => a.id === accountId)) void get().loadFolders(accountId)
            else void get().loadAccounts()
            return
          }
          const inbox = get().folders[accountId]?.find((f) => f.role === 'inbox')?.path ?? 'INBOX'
          const shown = box.accountId === 'all' ? folder === inbox : box.accountId === accountId && (box.folder ?? inbox) === folder
          if (shown) later()
        }),
        onEvent('mail:outbox', (out) => get().track(out))
      ]
      // Not sent in an earlier run (or still waiting): shown again.
      void ipc('mail:outbox')
        .then((list) => list.forEach((out) => get().track(out)))
        .catch(() => {})
      return () => {
        window.clearTimeout(reload)
        offs.forEach((off) => off())
      }
    },

    loadAccounts: async () => {
      try {
        const accounts = await ipc('mail:accounts')
        set({ accounts, ready: true })
        await Promise.all(accounts.map((a) => get().loadFolders(a.id)))
        const { box } = get()
        if (box.accountId !== 'all' && !accounts.some((a) => a.id === box.accountId)) get().choose(ALL_INBOXES)
      } catch (err) {
        set({ ready: true, error: mailError(err) })
      }
    },

    loadFolders: async (accountId) => {
      try {
        const folders = await ipc('mail:folders', { accountId })
        set((s) => ({ folders: { ...s.folders, [accountId]: folders } }))
        // One account: its inbox is All Inboxes (the sidebar shows it as the account's) — also when its
        // folders come a moment after it was set up.
        const { accounts, box } = get()
        const inbox = folders.find((f) => f.role === 'inbox')
        if (inbox && box.accountId === 'all' && accounts.length === 1 && accounts[0].id === accountId) set({ box: { accountId, folder: inbox.path } })
      } catch {
        // the account went meanwhile
      }
    },

    choose: (box) => {
      set({ box, items: [], more: false, selected: undefined, query: '', results: null, setup: undefined })
      void get().load()
    },

    load: async () => {
      const { box, accounts } = get()
      if (!accounts.length) return set({ items: [], more: false })
      const mine = ++generation
      set({ loading: true })
      try {
        const page = await ipc('mail:list', { ...box, limit: Math.min(PAGE_MAX, Math.max(50, get().items.length)) })
        if (mine === generation) set({ items: keepOlder(page, get().items), more: page.more, loading: false, error: undefined })
      } catch (err) {
        if (mine === generation) set({ loading: false, error: mailError(err) })
      }
    },

    loadMore: async () => {
      const { box, items, more, loading } = get()
      if (!more || loading || !items.length) return
      const mine = ++generation
      set({ loading: true })
      try {
        const page = await ipc('mail:list', { ...box, before: items[items.length - 1].date, beforeId: items[items.length - 1].id, limit: 50 })
        if (mine !== generation) return
        const known = new Set(items.map((e) => e.id))
        set({ items: [...items, ...page.items.filter((e) => !known.has(e.id))], more: page.more, loading: false })
      } catch (err) {
        if (mine === generation) set({ loading: false, error: mailError(err) })
      }
    },

    // A message to read: the composer closes (it saves itself as it goes).
    select: (id) => set({ selected: id, setup: undefined, compose: undefined, deleting: undefined }),

    search: async (query) => {
      set({ query })
      const q = query.trim()
      if (!q) return set({ results: null, searching: false })
      set({ searching: true })
      const accountId = get().box.accountId === 'all' ? undefined : get().box.accountId
      try {
        const results = await ipc('mail:search', { query: q, accountId })
        if (get().query === query) set({ results, searching: false })
      } catch (err) {
        if (get().query === query) set({ results: [], searching: false, error: mailError(err) })
      }
    },

    flag: async (ids, change) => {
      set((s) => ({ items: locally(s.items, ids, change), results: s.results && locally(s.results, ids, change) }))
      try {
        await ipc('mail:flag', { ids, ...change })
      } catch (err) {
        // The list as the core has it again, then why (a reload that worked clears the error).
        await get().load()
        set({ error: mailError(err) })
      }
    },

    write: async (req) => {
      try {
        const draft = await ipc('mail:compose', req)
        set({ compose: draft, setup: undefined, error: undefined })
      } catch (err) {
        set({ error: mailError(err) })
      }
    },

    track: (out) =>
      set((s) => {
        const known = s.outgoing.some((o) => o.id === out.id)
        return { outgoing: known ? s.outgoing.map((o) => (o.id === out.id ? out : o)) : [...s.outgoing, out] }
      }),

    undo: async (id) => {
      try {
        const draft = await ipc('mail:undoSend', { id })
        set((s) => ({ compose: draft, setup: undefined, outgoing: s.outgoing.filter((o) => o.id !== id) }))
      } catch (err) {
        // Too late (it is on its way): the toast says why — the core tells when it went.
        set((s) => ({ outgoing: s.outgoing.map((o) => (o.id === id ? { ...o, undoMs: 0, error: (err as { code: string }).code, message: mailError(err) } : o)) }))
      }
    },

    reopen: async (id) => {
      try {
        const draft = await ipc('mail:undoSend', { id })
        set((s) => ({ compose: draft, setup: undefined, outgoing: s.outgoing.filter((o) => o.id !== id) }))
      } catch (err) {
        set((s) => ({ error: mailError(err), outgoing: s.outgoing.filter((o) => o.id !== id) }))
      }
    },

    dismiss: (id) => set((s) => ({ outgoing: s.outgoing.filter((o) => o.id !== id) })),

    move: (ids, to) => takeOut(ids, () => ipc('mail:move', { ids, to })),

    trash: (id) => {
      const { items, results, folders } = get()
      const env = [...(results ?? []), ...items].find((e) => e.id === id)
      const inTrash = !!env && folders[env.accountId]?.find((f) => f.path === env.folder)?.role === 'trash'
      if (inTrash) set({ deleting: id })
      else void get().move([id], 'trash')
    },

    remove: (id) => {
      set({ deleting: undefined })
      return takeOut([id], () => ipc('mail:delete', { ids: [id] }))
    }
  }
})
