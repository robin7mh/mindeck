import { act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fail, installBridge, settle } from './bridge'
import { ALL_INBOXES, mailError, sameBox, useMail } from '@/features/mail/store'
import { account, env, folder, inboxOf } from './mailFixtures'

const initial = useMail.getState()
beforeEach(() => useMail.setState(initial, true))
afterEach(() => vi.useRealTimers())

/** A deferred answer: the test decides when (and how) the core answers. */
function later<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)))
  return { promise, resolve, reject }
}

describe('mail store helpers', () => {
  it('says a mail error in the UI’s words, the core’s own where there are none', () => {
    const err = (message: string, code?: unknown) => Object.assign(new Error(message), { code })
    expect(mailError(err('x', 'mail-auth'))).toBe('Sign-in refused: check the user name and password.')
    expect(mailError(err('Something new', 'mail-new-thing'))).toBe('Something new')
    expect(mailError(new Error('plain'))).toBe('plain')
    expect(mailError(err('numbered', 7))).toBe('numbered')
  })

  it('knows the same box', () => {
    expect(sameBox(ALL_INBOXES, { accountId: 'all', role: 'inbox' })).toBe(true)
    expect(sameBox({ accountId: 'a', folder: 'INBOX' }, { accountId: 'a', folder: 'Sent' })).toBe(false)
    expect(sameBox({ accountId: 'a', folder: 'INBOX' }, { accountId: 'b', folder: 'INBOX' })).toBe(false)
    expect(sameBox({ accountId: 'all', role: 'inbox' }, { accountId: 'all', role: 'sent' })).toBe(false)
  })
})

describe('useMail', () => {
  it('connects: the accounts, their folders and the open box — then follows status and changes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const list = vi.fn(() => ({ items: [env({ id: '1' })], more: false }))
    const bridge = installBridge({
      'mail:accounts': () => [account({ id: 'a' }), account({ id: 'b' })],
      'mail:folders': ({ accountId }: { accountId: string }) => (accountId === 'a' ? [inboxOf('a'), folder('a', 'Sent', { role: 'sent' })] : [folder('b', 'Posteingang', { role: 'inbox' })]),
      'mail:list': list
    })
    const off = useMail.getState().connect()
    await settle()
    expect(useMail.getState()).toMatchObject({ ready: true, box: ALL_INBOXES, items: [{ id: '1' }] })
    expect(list).toHaveBeenLastCalledWith({ accountId: 'all', role: 'inbox', limit: 50 })

    act(() => bridge.emit('mail:status', { accountId: 'b', status: { state: 'offline' } }))
    expect(useMail.getState().accounts.map((a) => a.status.state)).toEqual(['online', 'offline'])

    // A change in an inbox All Inboxes shows: the list again, a moment later (several changes: once).
    list.mockClear()
    bridge.emit('mail:changed', { accountId: 'b', folder: 'Posteingang' })
    bridge.emit('mail:changed', { accountId: 'a', folder: 'INBOX' })
    await vi.advanceTimersByTimeAsync(200)
    expect(list).toHaveBeenCalledTimes(1)
    // …not in a folder it doesn't show; an account without folders yet: its INBOX.
    bridge.emit('mail:changed', { accountId: 'a', folder: 'Sent' })
    bridge.emit('mail:changed', { accountId: 'c', folder: 'Other' })
    await vi.advanceTimersByTimeAsync(200)
    expect(list).toHaveBeenCalledTimes(1)
    bridge.emit('mail:changed', { accountId: 'c', folder: 'INBOX' })
    await vi.advanceTimersByTimeAsync(200)
    expect(list).toHaveBeenCalledTimes(2)

    // One account's folder: changes there, not elsewhere; its inbox without a folder named.
    act(() => useMail.setState({ box: { accountId: 'a', folder: 'Sent' } }))
    bridge.emit('mail:changed', { accountId: 'b', folder: 'Sent' })
    bridge.emit('mail:changed', { accountId: 'a', folder: 'INBOX' })
    await vi.advanceTimersByTimeAsync(200)
    expect(list).toHaveBeenCalledTimes(2)
    bridge.emit('mail:changed', { accountId: 'a', folder: 'Sent' })
    await vi.advanceTimersByTimeAsync(200)
    expect(list).toHaveBeenCalledTimes(3)
    act(() => useMail.setState({ box: { accountId: 'a', role: 'inbox' } }))
    bridge.emit('mail:changed', { accountId: 'a', folder: 'INBOX' })
    await vi.advanceTimersByTimeAsync(200)
    expect(list).toHaveBeenCalledTimes(4)

    // The folders changed: their list again; an account it doesn't know: the accounts again.
    const calls = () => bridge.invoke.mock.calls.map((c) => c[0])
    bridge.invoke.mockClear()
    bridge.emit('mail:changed', { accountId: 'a' })
    await settle()
    expect(calls()).toEqual(['mail:folders'])
    bridge.invoke.mockClear()
    bridge.emit('mail:changed', { accountId: 'gone' })
    await settle()
    expect(calls()).toEqual(['mail:accounts', 'mail:folders', 'mail:folders'])

    // Unsubscribed: no more events, no reload pending.
    bridge.emit('mail:changed', { accountId: 'a', folder: 'INBOX' })
    off()
    list.mockClear()
    await vi.advanceTimersByTimeAsync(200)
    expect(list).not.toHaveBeenCalled()
    expect(bridge.listenerCount('mail:changed')).toBe(0)
    expect(bridge.listenerCount('mail:status')).toBe(0)
  })

  it('loads the accounts: one is its inbox, a removed one’s box goes back to All Inboxes, an error shows', async () => {
    let accounts = [account({ id: 'a' })]
    let folders: Record<string, unknown> = { a: [folder('a', 'Sent', { role: 'sent' }), inboxOf('a')] }
    installBridge({
      'mail:accounts': () => accounts,
      'mail:folders': ({ accountId }: { accountId: string }) => folders[accountId] ?? fail('gone', 'mail-unknown-account'),
      'mail:list': () => ({ items: [], more: false })
    })
    await useMail.getState().loadAccounts()
    expect(useMail.getState().box).toEqual({ accountId: 'a', folder: 'INBOX' })

    // Its folders couldn't be loaded, or there is no inbox among them: All Inboxes stays.
    for (const f of [{}, { a: [folder('a', 'Sent', { role: 'sent' })] }]) {
      folders = f
      useMail.setState({ box: ALL_INBOXES, folders: {} })
      await useMail.getState().loadAccounts()
      expect(useMail.getState().box).toEqual(ALL_INBOXES)
    }
    // Two accounts: All Inboxes stays All Inboxes.
    accounts = [account({ id: 'a' }), account({ id: 'b' })]
    folders = { a: [inboxOf('a')], b: [inboxOf('b')] }
    await useMail.getState().loadAccounts()
    expect(useMail.getState().box).toEqual(ALL_INBOXES)
    // The box's account was removed: All Inboxes.
    useMail.setState({ box: { accountId: 'x', folder: 'INBOX' }, selected: 'm' })
    await useMail.getState().loadAccounts()
    expect(useMail.getState()).toMatchObject({ box: ALL_INBOXES, selected: undefined })
    // A box of an account that is still there stays.
    useMail.setState({ box: { accountId: 'b', folder: 'INBOX' } })
    await useMail.getState().loadAccounts()
    expect(useMail.getState().box).toEqual({ accountId: 'b', folder: 'INBOX' })
    // Just set up, the one account's folders come a moment later (when it has connected): then its inbox.
    accounts = [account({ id: 'c' })]
    folders = {}
    useMail.setState({ box: ALL_INBOXES })
    await useMail.getState().loadAccounts()
    expect(useMail.getState().box).toEqual(ALL_INBOXES)
    folders = { c: [inboxOf('c')] }
    await useMail.getState().loadFolders('c')
    expect(useMail.getState().box).toEqual({ accountId: 'c', folder: 'INBOX' })
    // Folders of an account that is not the only one change nothing.
    useMail.setState({ box: ALL_INBOXES })
    folders = { x: [inboxOf('x')] }
    await useMail.getState().loadFolders('x')
    expect(useMail.getState().box).toEqual(ALL_INBOXES)

    installBridge({ 'mail:accounts': () => fail('down', 'mail-server') })
    useMail.setState({ ready: false })
    await useMail.getState().loadAccounts()
    expect(useMail.getState()).toMatchObject({ ready: true, error: 'The server reported an error.' })
  })

  it('loads a box (the newest answer only), and older messages after it', async () => {
    const answers: ReturnType<typeof later<{ items: ReturnType<typeof env>[]; more: boolean }>>[] = []
    const list = vi.fn(() => {
      const d = later<{ items: ReturnType<typeof env>[]; more: boolean }>()
      answers.push(d)
      return d.promise
    })
    installBridge({ 'mail:list': list })
    // No accounts: nothing to load.
    useMail.setState({ items: [env({ id: 'old' })], more: true })
    await useMail.getState().load()
    expect(useMail.getState()).toMatchObject({ items: [], more: false })
    expect(list).not.toHaveBeenCalled()

    useMail.setState({ accounts: [account({ id: 'a' })] })
    const first = useMail.getState().load()
    const second = useMail.getState().load()
    expect(useMail.getState().loading).toBe(true)
    answers[1].resolve({ items: [env({ id: '2' })], more: true })
    await second
    answers[0].resolve({ items: [env({ id: 'stale' })], more: false })
    await first
    expect(useMail.getState()).toMatchObject({ items: [{ id: '2' }], more: true, loading: false })
    // A failed load that is no longer the newest says nothing; the newest says why.
    const a = useMail.getState().load()
    const b = useMail.getState().load()
    answers[2].reject(Object.assign(new Error('old'), { code: 'mail-timeout' }))
    await a
    expect(useMail.getState().error).toBeUndefined()
    answers[3].reject(Object.assign(new Error('new'), { code: 'mail-timeout' }))
    await b
    expect(useMail.getState()).toMatchObject({ loading: false, error: 'The server didn’t answer in time.' })

    // Older: only when there are more, nothing loading and something listed; known ones once.
    useMail.setState({ items: [env({ id: '2', date: 500 })], more: false, loading: false })
    await useMail.getState().loadMore()
    useMail.setState({ more: true, loading: true })
    await useMail.getState().loadMore()
    useMail.setState({ items: [], loading: false })
    await useMail.getState().loadMore()
    expect(list).toHaveBeenCalledTimes(4)

    useMail.setState({ items: [env({ id: '2', date: 500 })], more: true })
    const more = useMail.getState().loadMore()
    expect(list).toHaveBeenLastCalledWith({ accountId: 'all', role: 'inbox', before: 500, beforeId: '2', limit: 50 })
    answers[4].resolve({ items: [env({ id: '2' }), env({ id: '3' })], more: false })
    await more
    expect(useMail.getState()).toMatchObject({ items: [{ id: '2' }, { id: '3' }], more: false, loading: false })

    // Overtaken by a load meanwhile: its page is dropped; failed: it says why — unless overtaken.
    useMail.setState({ more: true })
    const dropped = useMail.getState().loadMore()
    const reload = useMail.getState().load()
    answers[5].resolve({ items: [env({ id: 'x' })], more: false })
    await dropped
    expect(useMail.getState().items.map((e) => e.id)).toEqual(['2', '3'])
    answers[6].resolve({ items: [env({ id: '2' }), env({ id: '3' })], more: true })
    await reload
    const failing = useMail.getState().loadMore()
    answers[7].reject(new Error('offline'))
    await failing
    expect(useMail.getState()).toMatchObject({ loading: false, error: 'offline' })
    useMail.setState({ error: undefined })
    const overtaken = useMail.getState().loadMore()
    const newer = useMail.getState().load()
    answers[8].reject(new Error('late'))
    await overtaken
    expect(useMail.getState().error).toBeUndefined()
    answers[9].resolve({ items: [], more: false })
    await newer
  })

  it('keeps what was loaded beyond the core’s 200 when the list loads again', async () => {
    const mails = (n: number, from = 0) => Array.from({ length: n }, (_, i) => env({ id: String(from + i), date: 10_000 - from - i }))
    const list = vi.fn((_: { limit: number }) => ({ items: mails(200), more: true }))
    installBridge({ 'mail:list': list })
    useMail.setState({ accounts: [account({ id: 'a' })], items: mails(260) })
    await useMail.getState().load()
    expect(list).toHaveBeenLastCalledWith({ accountId: 'all', role: 'inbox', limit: 200 })
    expect(useMail.getState().items).toHaveLength(260)
    list.mockReturnValueOnce({ items: mails(3), more: false })
    await useMail.getState().load()
    expect(useMail.getState().items).toHaveLength(3)
  })

  it('deletes: into the Trash — from there for good, once asked', async () => {
    const move = vi.fn()
    const remove = vi.fn()
    installBridge({ 'mail:move': move, 'mail:delete': remove, 'mail:list': () => ({ items: [], more: false }) })
    useMail.setState({ accounts: [account({ id: 'a' })], folders: { a: [inboxOf('a'), folder('a', 'Papierkorb', { role: 'trash' })] }, items: [env({ id: '1', accountId: 'a', folder: 'INBOX' }), env({ id: '2', accountId: 'a', folder: 'Papierkorb' })] })
    useMail.getState().trash('1')
    await settle()
    expect(move).toHaveBeenCalledWith({ ids: ['1'], to: 'trash' })
    useMail.getState().trash('2')
    expect(useMail.getState().deleting).toBe('2')
    expect(remove).not.toHaveBeenCalled()
    await useMail.getState().remove('2')
    expect(remove).toHaveBeenCalledWith({ ids: ['2'] })
    expect(useMail.getState()).toMatchObject({ deleting: undefined, items: [] })
    // A hit of a search, and one not listed at all.
    useMail.setState({ results: [env({ id: '3', accountId: 'a', folder: 'Papierkorb' })] })
    useMail.getState().trash('3')
    expect(useMail.getState().deleting).toBe('3')
    useMail.getState().select('4')
    expect(useMail.getState().deleting).toBeUndefined()
    useMail.getState().trash('4')
    await settle()
    expect(move).toHaveBeenLastCalledWith({ ids: ['4'], to: 'trash' })
  })

  it('chooses a box and selects a message (out of the setup)', async () => {
    const list = vi.fn(() => ({ items: [env({ id: 's' })], more: false }))
    installBridge({ 'mail:list': list })
    useMail.setState({ accounts: [account({ id: 'a' })], selected: 'x', query: 'q', results: [], setup: 'new' })
    useMail.getState().choose({ accountId: 'a', folder: 'Sent' })
    expect(useMail.getState()).toMatchObject({ box: { accountId: 'a', folder: 'Sent' }, selected: undefined, query: '', results: null, setup: undefined })
    await settle()
    expect(useMail.getState().items.map((e) => e.id)).toEqual(['s'])
    useMail.setState({ setup: 'a' })
    useMail.getState().select('s')
    expect(useMail.getState()).toMatchObject({ selected: 's', setup: undefined })
  })

  it('searches the box’s account or all of them — the newest query wins', async () => {
    const answers: ReturnType<typeof later<ReturnType<typeof env>[]>>[] = []
    const search = vi.fn(() => {
      const d = later<ReturnType<typeof env>[]>()
      answers.push(d)
      return d.promise
    })
    installBridge({ 'mail:search': search })
    await useMail.getState().search('   ')
    expect(useMail.getState()).toMatchObject({ query: '   ', results: null, searching: false })
    expect(search).not.toHaveBeenCalled()

    const one = useMail.getState().search(' rechnung ')
    expect(useMail.getState().searching).toBe(true)
    expect(search).toHaveBeenLastCalledWith({ query: 'rechnung', accountId: undefined })
    useMail.setState({ box: { accountId: 'a', folder: 'INBOX' } })
    const two = useMail.getState().search('rechnung m')
    expect(search).toHaveBeenLastCalledWith({ query: 'rechnung m', accountId: 'a' })
    answers[0].resolve([env({ id: 'stale' })])
    await one
    expect(useMail.getState().results).toBeNull()
    answers[1].resolve([env({ id: 'hit' })])
    await two
    expect(useMail.getState()).toMatchObject({ results: [{ id: 'hit' }], searching: false })

    const three = useMail.getState().search('x')
    const four = useMail.getState().search('xy')
    answers[2].reject(new Error('stale failure'))
    await three
    expect(useMail.getState().error).toBeUndefined()
    answers[3].reject(new Error('server down'))
    await four
    expect(useMail.getState()).toMatchObject({ results: [], searching: false, error: 'server down' })
  })

  it('flags at once in the list and the hits — and loads again when the core refuses', async () => {
    const flag = vi.fn()
    const list = vi.fn(() => ({ items: [env({ id: '1', seen: false })], more: false }))
    installBridge({ 'mail:flag': flag, 'mail:list': list })
    useMail.setState({ accounts: [account({ id: 'a' })], items: [env({ id: '1', seen: false }), env({ id: '2', seen: false })] })
    await useMail.getState().flag(['1'], { seen: true })
    expect(useMail.getState().items.map((e) => e.seen)).toEqual([true, false])
    expect(useMail.getState().results).toBeNull()
    expect(flag).toHaveBeenCalledWith({ ids: ['1'], seen: true })
    useMail.setState({ results: [env({ id: '2', flagged: false })] })
    await useMail.getState().flag(['2'], { flagged: true })
    expect(useMail.getState().results![0]).toMatchObject({ flagged: true, seen: true })
    expect(useMail.getState().items[1]).toMatchObject({ flagged: true, seen: false })

    flag.mockImplementation(() => fail('nope', 'mail-gone'))
    await useMail.getState().flag(['1'], { seen: false })
    await settle()
    expect(useMail.getState().error).toBe('This message is no longer there.')
    expect(list).toHaveBeenCalled()
  })

  it('moves at once; the next message takes the place of the selected one', async () => {
    const move = vi.fn()
    const list = vi.fn(() => ({ items: [], more: false }))
    installBridge({ 'mail:move': move, 'mail:list': list })
    const items = ['1', '2', '3'].map((id) => env({ id }))
    useMail.setState({ accounts: [account({ id: 'a' })], items, selected: '2' })
    await useMail.getState().move(['2'], 'archive')
    expect(useMail.getState()).toMatchObject({ items: [{ id: '1' }, { id: '3' }], selected: '3' })
    expect(move).toHaveBeenCalledWith({ ids: ['2'], to: 'archive' })
    // The last one: the one before it; the only one: none.
    await useMail.getState().move(['3'], 'trash')
    expect(useMail.getState().selected).toBe('1')
    await useMail.getState().move(['1'], { folder: 'Rechnungen' })
    expect(useMail.getState().selected).toBeUndefined()
    // Another one moved: the selection stays; none selected: none.
    useMail.setState({ items, selected: '1' })
    await useMail.getState().move(['3'], 'junk')
    expect(useMail.getState().selected).toBe('1')
    useMail.setState({ selected: undefined })
    await useMail.getState().move(['2'], 'junk')
    expect(useMail.getState().selected).toBeUndefined()
    // In the hits: the next hit; the selected one not listed (opened from elsewhere): the first.
    useMail.setState({ items, results: [env({ id: '2' }), env({ id: '9' })], selected: '2' })
    await useMail.getState().move(['2'], 'archive')
    expect(useMail.getState()).toMatchObject({ results: [{ id: '9' }], selected: '9', items: [{ id: '1' }, { id: '3' }] })
    useMail.setState({ results: null, items, selected: 'elsewhere' })
    await useMail.getState().move(['elsewhere'], 'archive')
    expect(useMail.getState().selected).toBe('1')

    move.mockImplementation(() => fail('refused'))
    await useMail.getState().move(['1'], 'trash')
    await settle()
    expect(useMail.getState().error).toBe('refused')
    expect(list).toHaveBeenCalled()
  })
})

describe('useMail: writing', () => {
  const draft = (id: string) => ({ id, accountId: 'a', kind: 'new' as const, to: [], cc: [], bcc: [], subject: '', text: '', attachments: [], saved: 1, onServer: false })
  const out = (id: string, over: object = {}) => ({ id, accountId: 'a', subject: `S ${id}`, to: [], state: 'waiting' as const, undoMs: 10_000, ...over })

  it('opens a draft the core filled in (a reply, say); says why it could not', async () => {
    const compose = vi.fn((req: { reply?: { id: string } }) => (req.reply?.id === 'gone' ? fail('gone', 'mail-gone') : draft('d1')))
    installBridge({ 'mail:compose': compose })
    useMail.setState({ setup: 'a', error: 'old' })
    await useMail.getState().write({ reply: { id: 'm1', kind: 'reply' } })
    expect(compose).toHaveBeenCalledWith({ reply: { id: 'm1', kind: 'reply' } })
    expect(useMail.getState()).toMatchObject({ compose: { id: 'd1' }, setup: undefined, error: undefined })
    // Reading a message closes it (it saved itself as it went).
    useMail.getState().select('m2')
    expect(useMail.getState().compose).toBeUndefined()
    await useMail.getState().write({ reply: { id: 'gone', kind: 'forward' } })
    expect(useMail.getState()).toMatchObject({ compose: undefined, error: 'This message is no longer there.' })
  })

  it('follows mail on its way: shown, updated, undone, opened again or dismissed', async () => {
    installBridge({
      'mail:undoSend': ({ id }: { id: string }) => (id === 'late' ? fail('too late', 'mail-sent-already') : id === 'odd' ? fail('?') : id === 'gone' ? fail('gone', 'mail-draft-gone') : draft(id))
    })
    const s = () => useMail.getState()
    s().track(out('x'))
    s().track(out('late'))
    s().track(out('x', { state: 'sending', undoMs: undefined }))
    expect(s().outgoing.map((o) => [o.id, o.state])).toEqual([
      ['x', 'sending'],
      ['late', 'waiting']
    ])
    // Too late: the toast says why, and stops counting.
    await s().undo('late')
    expect(s().outgoing[1]).toMatchObject({ id: 'late', undoMs: 0, error: 'mail-sent-already', message: 'Too late — the message is already on its way.' })
    s().track(out('odd'))
    await s().undo('odd')
    expect(s().outgoing.find((o) => o.id === 'odd')).toMatchObject({ error: 'error', message: '?' })
    // Undone: back in the composer.
    s().track(out('back'))
    await s().undo('back')
    expect(s().compose).toMatchObject({ id: 'back' })
    expect(s().outgoing.some((o) => o.id === 'back')).toBe(false)
    // Not sent: opened again; a draft that is gone says so.
    s().track(out('f', { state: 'failed', error: 'mail-auth' }))
    await s().reopen('f')
    expect(s()).toMatchObject({ compose: { id: 'f' } })
    s().track(out('gone', { state: 'failed' }))
    await s().reopen('gone')
    expect(s()).toMatchObject({ error: 'This draft no longer exists.' })
    expect(s().outgoing.some((o) => o.id === 'gone')).toBe(false)
    s().dismiss('x')
    expect(s().outgoing.map((o) => o.id)).toEqual(['late', 'odd'])
  })

  it('on connect shows what the outbox still holds, then follows it; a core without one is fine', async () => {
    const bridge = installBridge({
      'mail:accounts': () => [],
      'mail:outbox': () => [out('f', { state: 'failed', error: 'mail-unknown' })]
    })
    const off = useMail.getState().connect()
    await settle()
    expect(useMail.getState().outgoing).toMatchObject([{ id: 'f', state: 'failed' }])
    bridge.emit('mail:outbox', out('n'))
    expect(useMail.getState().outgoing.map((o) => o.id)).toEqual(['f', 'n'])
    off()
    expect(bridge.listenerCount('mail:outbox')).toBe(0)

    useMail.setState({ outgoing: [] })
    installBridge({ 'mail:accounts': () => [], 'mail:outbox': () => fail('old core') })
    useMail.getState().connect()()
    await settle()
    expect(useMail.getState().outgoing).toEqual([])
  })
})
