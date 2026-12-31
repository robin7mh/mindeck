import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fail, installBridge, settle } from './bridge'
import type { MailAccount, MailEnvelope, MailErrorCode, MailFolder } from '@shared/types/mail'
import { MailView, accountColor } from '@/features/mail/components/MailView'
import { listDate } from '@/features/mail/date'
import { useMail } from '@/features/mail/store'
import { useLocale } from '@/lib/i18n'
import { NOW, account, env, folder, inboxOf, message } from './mailFixtures'

const initial = useMail.getState()
beforeEach(() => useMail.setState(initial, true))
afterEach(() => {
  vi.restoreAllMocks()
  act(() => useLocale.setState({ locale: 'en' }))
})

type Routes = Record<string, (payload: never) => unknown>

/** A core with mail: these accounts, their folders and one list for every box. */
function mailbox(accounts: MailAccount[], folders: Record<string, MailFolder[]>, items: MailEnvelope[], over: Routes = {}) {
  const routes = {
    'mail:accounts': vi.fn(() => accounts),
    'mail:folders': vi.fn(({ accountId }: { accountId: string }) => folders[accountId] ?? []),
    'mail:list': vi.fn((_: { before?: number }) => ({ items, more: false })),
    'mail:thread': vi.fn(({ id }: { id: string }) => items.filter((e) => e.id === id)),
    'mail:message': vi.fn(({ id }: { id: string }) => message({ ...items.find((e) => e.id === id)!, id })),
    'mail:sync': vi.fn(),
    'mail:search': vi.fn(() => []),
    'mail:flag': vi.fn(),
    'mail:move': vi.fn(),
    ...over
  }
  return { bridge: installBridge(routes), routes }
}

const list = () => screen.getByTestId('mail-list')
const nav = () => within(screen.getByRole('navigation', { name: 'Accounts' }))
const sectionOf = (email: string) => within(nav().getByText(email).closest('section')!)

describe('listDate and accountColor', () => {
  it('lists today by the time, yesterday as Yesterday, this week by the day, else the date', () => {
    const now = new Date(2026, 11, 24, 15, 30).getTime()
    expect(listDate(new Date(2026, 11, 24, 9, 5).getTime(), now)).toMatch(/09:05/)
    expect(listDate(new Date(2026, 11, 25, 9, 5).getTime(), now)).toMatch(/09:05/) // a date ahead (a wrong clock): its time
    expect(listDate(new Date(2026, 11, 23, 22, 0).getTime(), now)).toBe('Yesterday')
    expect(listDate(new Date(2026, 11, 20, 12, 0).getTime(), now)).toBe('Sunday')
    expect(listDate(new Date(2026, 10, 2, 12, 0).getTime(), now)).toBe('11/02/26')
    act(() => useLocale.setState({ locale: 'de' }))
    expect(listDate(new Date(2026, 11, 23, 22, 0).getTime(), now)).toBe('Gestern')
    expect(listDate(new Date(2026, 10, 2, 12, 0).getTime(), now)).toBe('02.11.26')
  })

  it('gives each account its color, in turn', () => {
    const accounts = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => account({ id }))
    expect(accountColor(accounts, 'a')).toBe('bg-cyan')
    expect(accountColor(accounts, 'b')).toBe('bg-purple')
    expect(accountColor(accounts, 'f')).toBe('bg-cyan')
    expect(accountColor(accounts, 'unknown')).toBe('bg-cyan')
  })
})

describe('MailView', () => {
  it('waits for the accounts, then offers to add the first one', async () => {
    let answer!: (a: MailAccount[]) => void
    mailbox([], {}, [], { 'mail:accounts': () => new Promise((r) => (answer = r)) })
    const view = render(<MailView />)
    await settle()
    expect(screen.queryByText('No mail account yet')).toBeNull() // no flash before the core answered
    await act(async () => answer([]))
    expect(screen.getByText('No mail account yet')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Add account' }))
    expect(screen.getByRole('heading', { name: 'Add a mail account' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByText('No mail account yet')).toBeInTheDocument()
    view.unmount()
  })

  it('unfolds only the first account, folds by a click and remembers that', async () => {
    const accounts = [account({ id: 'a' }), account({ id: 'b' })]
    const folders = { a: [inboxOf('a', 3)], b: [inboxOf('b')] }
    mailbox(accounts, folders, [env({ id: '1' })])
    const view = render(<MailView />)
    await settle()
    const head = (email: string) => sectionOf(email).getByRole('button', { name: new RegExp(`^${email}`) })
    expect(head('a@example.com')).toHaveAttribute('aria-expanded', 'true')
    expect(head('b@example.com')).toHaveAttribute('aria-expanded', 'false')
    expect(sectionOf('b@example.com').queryByRole('button', { name: 'Inbox' })).toBeNull()

    fireEvent.click(head('a@example.com'))
    fireEvent.click(head('b@example.com'))
    expect(sectionOf('a@example.com').queryByRole('button', { name: 'Inbox 3' })).toBeNull()
    expect(head('a@example.com')).toHaveAccessibleName('a@example.com 3')
    expect(sectionOf('b@example.com').getByRole('button', { name: 'Inbox' })).toBeInTheDocument()

    // Away from Mail and back: as it was left.
    view.unmount()
    render(<MailView />)
    await settle()
    expect(head('a@example.com')).toHaveAttribute('aria-expanded', 'false')
    expect(head('b@example.com')).toHaveAttribute('aria-expanded', 'true')
  })

  it('a sign-in that no longer counts leads to signing in again', async () => {
    mailbox([account({ id: 'a', email: 'a@gmail.com', oauth: 'google', status: { state: 'error', error: 'mail-signin' } })], { a: [inboxOf('a')] }, [])
    render(<MailView />)
    await settle()
    expect(screen.getByText('Your sign-in no longer counts — sign in again.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }))
    expect(useMail.getState().setup).toBe('a')
    expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeInTheDocument()
  })

  it('shows All Inboxes, each account’s folders and how it is doing', async () => {
    const accounts = [
      account({ id: 'a', hint: 'gmail-app-password' }),
      account({ id: 'b', hint: 'gmail-app-password', status: { state: 'error', error: 'mail-app-password' } }),
      account({ id: 'c', status: { state: 'connecting' } }),
      account({ id: 'd', status: { state: 'offline' } }),
      account({ id: 'e', status: { state: 'online', error: 'mail-timeout' } }),
      account({ id: 'f', status: { state: 'error', error: 'mail-weird' as MailErrorCode } }) // a newer core's reason
    ]
    const folders = {
      a: [
        inboxOf('a', 3),
        folder('a', '[Gmail]/Gesendet', { role: 'sent', unread: 5 }),
        folder('a', '[Gmail]/Spam', { role: 'junk', unread: 2 }),
        folder('a', 'Projekte', { unread: 0 }),
        folder('a', 'Projekte/Kunde', { depth: 1, unread: 1 })
      ],
      b: [inboxOf('b', 4)]
    }
    const { routes, bridge } = mailbox(accounts, folders, [env({ id: '1' })], { 'mail:sync': vi.fn(() => fail('offline')) })
    render(<MailView />)
    await settle()

    // All Inboxes counts the unread of every inbox — and is where Mail starts.
    expect(nav().getByRole('button', { name: 'All Inboxes 7' })).toHaveAttribute('aria-current', 'page')
    const a = sectionOf('a@example.com')
    expect(a.getByRole('button', { name: 'Inbox 3' })).toBeInTheDocument()
    expect(a.getByRole('button', { name: 'Sent' })).toBeInTheDocument() // the sent mail's unread don't count
    expect(a.getByRole('button', { name: 'Junk 2' })).toBeInTheDocument()
    expect(a.getByRole('button', { name: 'Projekte' })).toHaveStyle({ paddingLeft: '8px' })
    expect(a.getByRole('button', { name: 'Kunde 1' })).toHaveStyle({ paddingLeft: '20px' })
    expect(a.queryByRole('button', { name: 'Try again' })).toBeNull() // up to date: nothing to say

    // Only the first account is unfolded; a closed one still says how many are unread in its inbox.
    fireEvent.click(sectionOf('b@example.com').getByRole('button', { name: 'b@example.com 4' }))
    expect(sectionOf('b@example.com').getByRole('button', { name: 'Inbox 4' })).toBeInTheDocument()

    // How each account is doing: why it can't sign in, with what the provider needs; connecting; offline.
    const b = sectionOf('b@example.com')
    expect(b.getByText('The provider wants an app password instead of your password.')).toBeInTheDocument()
    expect(b.getByText(/Gmail needs an app password/)).toBeInTheDocument()
    fireEvent.click(b.getByRole('button', { name: 'Try again' }))
    expect(routes['mail:sync']).toHaveBeenCalledWith({ accountId: 'b' })
    expect(sectionOf('c@example.com').getByText('Connecting…')).toBeInTheDocument()
    expect(sectionOf('c@example.com').queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(sectionOf('d@example.com').getByText('Offline — trying again')).toBeInTheDocument()
    expect(sectionOf('e@example.com').getByText('The server didn’t answer in time.')).toBeInTheDocument()
    expect(sectionOf('f@example.com').getByText('Can’t sign in')).toBeInTheDocument() // a reason the UI has no words for
    expect(sectionOf('f@example.com').queryByText(/needs an app password/)).toBeNull()

    // A folder chosen: its messages; the status follows the core.
    fireEvent.click(a.getByRole('button', { name: 'Junk 2' }))
    await settle()
    expect(routes['mail:list']).toHaveBeenLastCalledWith({ accountId: 'a', folder: '[Gmail]/Spam', limit: 50 })
    expect(a.getByRole('button', { name: 'Junk 2' })).toHaveAttribute('aria-current', 'page')
    expect(within(list()).getByText('Junk')).toBeInTheDocument()
    act(() => bridge.emit('mail:status', { accountId: 'd', status: { state: 'online' } }))
    expect(sectionOf('d@example.com').queryByText('Offline — trying again')).toBeNull()

    // An account's settings, and a new account, in the reading pane.
    fireEvent.click(nav().getByRole('button', { name: 'Account settings: a@example.com' }))
    expect(screen.getByRole('heading', { name: 'Account settings' })).toBeInTheDocument()
    expect(a.getByRole('button', { name: 'Junk 2' })).not.toHaveAttribute('aria-current')
    fireEvent.click(nav().getByRole('button', { name: 'Add account' }))
    expect(screen.getByRole('heading', { name: 'Add a mail account' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByText('No message selected')).toBeInTheDocument()
  })

  it('lists who wrote what — and the keys move through it, archive, delete and mark', async () => {
    const accounts = [account({ id: 'a' }), account({ id: 'b' })]
    const items = [
      env({ id: '1', seen: false, flagged: true, hasAttachments: true }),
      env({ id: '2', accountId: 'b', from: { address: 'erika@example.com' }, subject: '', preview: '' }),
      env({ id: '3', from: undefined })
    ]
    const { routes } = mailbox(accounts, { a: [inboxOf('a')], b: [inboxOf('b')] }, items)
    render(<MailView />)
    await settle()
    const rows = within(list())
    expect(rows.getByText('All Inboxes')).toBeInTheDocument()
    expect(rows.getAllByLabelText('unread')).toHaveLength(1)
    expect(rows.getByText('Max Beispiel')).toHaveClass('font-semibold')
    expect(rows.getByText('erika@example.com')).toBeInTheDocument()
    expect(rows.getByText('(unknown sender)')).toBeInTheDocument()
    expect(rows.getByText('(no subject)')).toBeInTheDocument()
    expect(document.querySelector('[data-mail="2"] .bg-purple')).not.toBeNull() // whose it is, in All Inboxes

    const key = (k: string, init: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(list(), { key: k, ...init })
    // Nothing selected: nothing to act on.
    key('e')
    key('u')
    expect(routes['mail:move']).not.toHaveBeenCalled()
    expect(routes['mail:flag']).not.toHaveBeenCalled()

    fireEvent.click(document.querySelector('[data-mail="1"]')!)
    await settle()
    expect(document.querySelector('[data-mail="1"]')).toHaveAttribute('aria-current', 'true')
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
    // Opened, it counts as read.
    expect(routes['mail:flag']).toHaveBeenCalledWith({ ids: ['1'], seen: true })

    const selected = () => useMail.getState().selected
    key('j')
    expect(selected()).toBe('2')
    key('ArrowDown')
    key('ArrowDown')
    expect(selected()).toBe('3')
    key('k')
    expect(selected()).toBe('2')
    key('ArrowUp')
    key('ArrowUp')
    expect(selected()).toBe('1')
    // Not with a modifier, not from the search field, not an unknown key.
    key('j', { metaKey: true })
    key('j', { ctrlKey: true })
    key('j', { altKey: true })
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Search mail' }), { key: 'j' })
    expect(key('x')).toBe(true) // not taken
    expect(selected()).toBe('1')

    key('u')
    expect(routes['mail:flag']).toHaveBeenLastCalledWith({ ids: ['1'], seen: false })
    key('e')
    expect(routes['mail:move']).toHaveBeenLastCalledWith({ ids: ['1'], to: 'archive' })
    expect(selected()).toBe('2')
    key('Backspace')
    expect(routes['mail:move']).toHaveBeenLastCalledWith({ ids: ['2'], to: 'trash' })
    key('Delete')
    expect(routes['mail:move']).toHaveBeenLastCalledWith({ ids: ['3'], to: 'trash' })
    expect(selected()).toBeUndefined()
    await settle()
    // The list is empty: the keys find nothing.
    key('j')
    expect(selected()).toBeUndefined()
    key('/')
    expect(screen.getByRole('textbox', { name: 'Search mail' })).toHaveFocus()
  })

  it('searches, refreshes, loads older messages and says when a box is empty', async () => {
    const accounts = [account({ id: 'a', status: { state: 'online' } }), account({ id: 'b', status: { state: 'online' } })]
    let answer!: (hits: MailEnvelope[]) => void
    const { routes } = mailbox(accounts, { a: [inboxOf('a'), folder('a', 'Sent', { role: 'sent' }), folder('a', 'Rechnungen')] }, [], {
      'mail:search': vi.fn(() => new Promise((r) => (answer = r))),
      'mail:sync': vi.fn(() => fail('offline'))
    })
    render(<MailView />)
    await settle()
    const rows = within(list())
    expect(rows.getByText('No messages')).toBeInTheDocument()
    // Never synced: the button says only what it does; clicked: every account.
    const refresh = rows.getByRole('button', { name: 'Check for new mail' })
    expect(refresh).toHaveAttribute('title', 'Check for new mail')
    fireEvent.click(refresh)
    expect(routes['mail:sync']).toHaveBeenLastCalledWith({})

    const input = rows.getByRole('textbox', { name: 'Search mail' })
    fireEvent.change(input, { target: { value: 'rechnung' } })
    expect(routes['mail:search']).toHaveBeenCalledWith({ query: 'rechnung', accountId: undefined })
    expect(rows.queryByText('Nothing found')).toBeNull() // still searching
    expect(list().querySelector('.animate-spin')).not.toBeNull()
    await act(async () => answer([]))
    expect(rows.getByText('Nothing found')).toBeInTheDocument()
    fireEvent.change(input, { target: { value: 'rechnung m' } })
    await act(async () => answer([env({ id: 'h1', accountId: 'a' })]))
    expect(document.querySelector('[data-mail="h1"] .bg-cyan.w-0\\.5')).not.toBeNull() // hits say whose they are
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(useMail.getState().results).not.toBeNull()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(useMail.getState()).toMatchObject({ query: '', results: null })

    // One account's folder: its name as the title; refreshed, only that folder.
    fireEvent.click(sectionOf('a@example.com').getByRole('button', { name: 'Rechnungen' }))
    await settle()
    expect(rows.getByText('Rechnungen', { selector: 'span' })).toBeInTheDocument()
    fireEvent.click(rows.getByRole('button', { name: 'Check for new mail' }))
    expect(routes['mail:sync']).toHaveBeenLastCalledWith({ accountId: 'a', folder: 'Rechnungen' })
    // A box whose folder isn't (or not yet) listed: an inbox.
    act(() => useMail.setState({ box: { accountId: 'b', folder: 'INBOX' } }))
    expect(rows.getByText('Inbox')).toBeInTheDocument()

    // Synced a minute ago: the button says so. More on the server: older messages, not while loading.
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    act(() => useMail.setState({ accounts: [account({ id: 'a' }), account({ id: 'b' })], items: [env({ id: '1', date: 42 })], more: true }))
    expect(rows.getByRole('button', { name: 'Check for new mail' })).toHaveAttribute('title', 'Check for new mail · Updated 1 min ago')
    routes['mail:list'].mockImplementation(() => ({ items: [env({ id: '2', date: 41 })], more: false }))
    fireEvent.click(rows.getByRole('button', { name: 'Older messages' }))
    expect(rows.getByRole('button', { name: 'Older messages' })).toBeDisabled()
    expect(rows.queryByText('No messages')).toBeNull() // loading: not "empty"
    await settle()
    expect(routes['mail:list']).toHaveBeenLastCalledWith({ accountId: 'b', folder: 'INBOX', before: 42, beforeId: '1', limit: 50 })
    expect(rows.queryByRole('button', { name: 'Older messages' })).toBeNull()
    expect(document.querySelector('[data-mail="2"]')).not.toBeNull()
  })

  it('writes: a new mail from the box’s account (⌘N too), r / a / f on the selected one — in the reading pane', async () => {
    const accounts = [account({ id: 'a' }), account({ id: 'b' })]
    const compose = vi.fn((req: { reply?: { kind: string } }) => ({
      id: `d-${req.reply?.kind ?? 'new'}`,
      accountId: 'a',
      kind: req.reply?.kind ?? 'new',
      to: [],
      cc: [],
      bcc: [],
      subject: '',
      text: '',
      attachments: [],
      saved: 1,
      onServer: false
    }))
    mailbox(accounts, { a: [inboxOf('a')], b: [inboxOf('b')] }, [env({ id: '1' })], {
      'mail:compose': compose,
      'mail:saveDraft': vi.fn(),
      'mail:outbox': vi.fn(() => [{ id: 'o', accountId: 'a', subject: 'Unterwegs', to: [], state: 'sending' }])
    })
    render(<MailView />)
    await settle()
    // Mail on its way (from an earlier run, say) shows at the bottom.
    expect(screen.getByRole('status')).toHaveTextContent('Sending… · Unterwegs')

    // All Inboxes: from the core's first account.
    fireEvent.click(screen.getByRole('button', { name: 'New Message' }))
    await settle()
    expect(compose).toHaveBeenLastCalledWith({})
    expect(screen.getByRole('region', { name: 'New Message' })).toBeInTheDocument()
    // Reading a message closes it (saved as it went).
    fireEvent.click(document.querySelector('[data-mail="1"]')!)
    await settle()
    expect(screen.queryByRole('region', { name: 'New Message' })).toBeNull()
    for (const [k, kind] of [['r', 'reply'], ['a', 'replyAll'], ['f', 'forward']]) {
      fireEvent.keyDown(list(), { key: k })
      await settle()
      expect(compose).toHaveBeenLastCalledWith({ reply: { id: '1', kind } })
    }
    expect(screen.getByRole('region', { name: 'Forward' })).toBeInTheDocument()

    // In an account's box: from that account. Nothing selected: r / a / f do nothing.
    act(() => useMail.getState().choose({ accountId: 'b', folder: 'INBOX' }))
    await settle()
    compose.mockClear()
    for (const k of ['r', 'a', 'f', 'n']) fireEvent.keyDown(list(), { key: k })
    fireEvent.keyDown(list(), { key: 'n', metaKey: true, shiftKey: true })
    fireEvent.keyDown(list(), { key: 'n', ctrlKey: true, altKey: true })
    fireEvent.keyDown(list(), { key: 'm', metaKey: true })
    expect(compose).not.toHaveBeenCalled()
    fireEvent.keyDown(list(), { key: 'N', ctrlKey: true })
    await settle()
    expect(compose).toHaveBeenLastCalledWith({ accountId: 'b' })
    expect(screen.getByRole('region', { name: 'New Message' })).toBeInTheDocument()

    // Closed with its focus: the list has the keys again, ⌘N right away — unless the focus went elsewhere.
    const composer = screen.getByRole('region', { name: 'New Message' })
    within(composer).getByRole('combobox', { name: 'To' }).focus()
    fireEvent.keyDown(within(composer).getByRole('combobox', { name: 'To' }), { key: 'Escape' })
    await settle()
    expect(screen.queryByRole('region', { name: 'New Message' })).toBeNull()
    expect(document.activeElement).toBe(list())
    fireEvent.keyDown(document.activeElement!, { key: 'n', metaKey: true })
    await settle()
    const search = screen.getByRole('textbox', { name: 'Search mail' })
    search.focus()
    act(() => useMail.setState({ compose: undefined }))
    await settle()
    expect(document.activeElement).toBe(search)
  })

  it('one account: its inbox, no All Inboxes; an error above the reading pane', async () => {
    mailbox([account({ id: 'a' })], { a: [inboxOf('a', 2)] }, [])
    render(<MailView />)
    await settle()
    expect(nav().queryByRole('button', { name: /All Inboxes/ })).toBeNull()
    expect(nav().getByRole('button', { name: 'Inbox 2' })).toHaveAttribute('aria-current', 'page')
    expect(within(list()).getByText('Inbox')).toBeInTheDocument()
    act(() => useMail.setState({ error: 'Something broke' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Something broke')
    // An account that went meanwhile: a new one's setup.
    act(() => useMail.setState({ setup: 'gone' }))
    expect(screen.getByRole('heading', { name: 'Add a mail account' })).toBeInTheDocument()
  })
})
