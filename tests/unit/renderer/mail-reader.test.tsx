import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fail, installBridge, installRemote, settle } from './bridge'
import type { MailEnvelope, MailMessage } from '@shared/types/mail'
import { LinkedText, MailFrame, MailReader, openLink } from '@/features/mail/components/MailReader'
import { useMail } from '@/features/mail/store'
import { useBrowser } from '@/features/browser/store'
import { account, env, folder, inboxOf, message } from './mailFixtures'

const initial = useMail.getState()
let show: ReturnType<typeof vi.fn>
beforeEach(() => {
  useMail.setState(initial, true)
  show = vi.fn(async () => {})
  useBrowser.setState({ show } as never)
})
afterEach(() => vi.restoreAllMocks())

type Routes = Record<string, (payload: never) => unknown>
const Observers = (globalThis as unknown as { FakeResizeObserver: { instances: { observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn>; trigger(): void }[] } }).FakeResizeObserver

/** A core with one account (an inbox, a junk folder) and these messages. */
function core(thread: MailEnvelope[], messages: Record<string, Partial<MailMessage>> = {}, over: Routes = {}) {
  const routes = {
    'mail:thread': vi.fn(() => thread),
    'mail:message': vi.fn(({ id }: { id: string }): MailMessage | Promise<MailMessage> => message({ ...thread.find((e) => e.id === id), ...messages[id], id })),
    'mail:flag': vi.fn(),
    'mail:move': vi.fn(),
    'mail:list': vi.fn(() => ({ items: [], more: false })),
    'mail:attachment': vi.fn(({ action }: { action: string }): string => (action === 'save' ? '/Users/test/Downloads/rechnung.pdf' : '/tmp/mindeck-mail/x/rechnung.pdf')),
    'mail:allowImages': vi.fn(),
    'mail:compose': vi.fn(() => ({ id: 'd1' })),
    ...over
  }
  useMail.setState({ accounts: [account({ id: 'a' })], folders: { a: [inboxOf('a'), folder('a', 'Spam', { role: 'junk' }), folder('a', 'Drafts', { role: 'drafts' })] } })
  return { bridge: installBridge(routes), routes }
}

const card = (from: string) => within(screen.getByText(from, { selector: 'span.font-semibold' }).closest('article')!)

describe('openLink and LinkedText', () => {
  it('opens the web in Mindeck’s browser, nothing else', () => {
    openLink('https://example.com/a')
    openLink('HTTP://example.com/b')
    openLink('mailto:max@example.com')
    openLink('javascript:alert(1)')
    expect(show.mock.calls).toEqual([['https://example.com/a'], ['HTTP://example.com/b']])
  })

  it('makes a text mail’s links clickable, without the punctuation after them', () => {
    const { container } = render(<LinkedText text={'Siehe https://example.com/a?x=1. Und (https://example.org/b), sonst nichts.'} />)
    const links = screen.getAllByRole('link')
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.com/a?x=1', 'https://example.org/b'])
    expect(container.textContent).toBe('Siehe https://example.com/a?x=1. Und (https://example.org/b), sonst nichts.')
    expect(fireEvent.click(links[1])).toBe(false) // not followed in the window
    expect(show).toHaveBeenCalledWith('https://example.org/b')
  })
})

describe('MailFrame', () => {
  it('shows the mail’s HTML without scripts, as tall as it is, its links in Mindeck’s browser', () => {
    const view = render(<MailFrame html="<p>Hallo</p>" />)
    const frame = screen.getByTitle('mail') as HTMLIFrameElement
    expect(frame).toHaveAttribute('sandbox', 'allow-same-origin')
    expect(frame.getAttribute('srcdoc')).toContain('<body><p>Hallo</p></body>')
    expect(frame).toHaveStyle({ height: '120px' })

    const doc = frame.contentDocument!
    Object.defineProperty(doc.documentElement, 'scrollHeight', { configurable: true, get: () => 340 })
    act(() => void frame.dispatchEvent(new Event('load')))
    expect(frame).toHaveStyle({ height: '340px' })
    const observer = Observers.instances.at(-1)!
    expect(observer.observe).toHaveBeenCalledWith(doc.body)
    Object.defineProperty(doc.documentElement, 'scrollHeight', { configurable: true, get: () => 10 })
    act(() => observer.trigger())
    expect(frame).toHaveStyle({ height: '60px' }) // never smaller than that

    doc.body.innerHTML = '<a href="https://example.com/x"><b>link</b></a><a name="top">anchor</a><span>text</span>'
    expect(fireEvent.click(doc.querySelector('b')!)).toBe(false)
    expect(show).toHaveBeenCalledWith('https://example.com/x')
    expect(fireEvent.click(doc.querySelector('a[name]')!)).toBe(false)
    expect(fireEvent.click(doc.querySelector('span')!)).toBe(true)
    doc.dispatchEvent(new (doc.defaultView as unknown as typeof window).MouseEvent('click', { bubbles: true }))
    expect(show).toHaveBeenCalledTimes(1)

    // Loaded again: a new observer, the old one gone; a frame without its page yet: nothing to measure.
    act(() => void frame.dispatchEvent(new Event('load')))
    expect(observer.disconnect).toHaveBeenCalled()
    Object.defineProperty(frame, 'contentDocument', { configurable: true, get: () => null })
    const count = Observers.instances.length
    act(() => void frame.dispatchEvent(new Event('load')))
    expect(Observers.instances).toHaveLength(count)
    view.rerender(<MailFrame html="<p>Neu</p>" />)
    view.unmount()
    expect(Observers.instances.at(-1)!.disconnect).toHaveBeenCalled()
    // Unmounted before it ever loaded: nothing to let go of.
    render(<MailFrame html="<p>x</p>" />).unmount()
  })
})

describe('MailReader', () => {
  it('shows the conversation: oldest first, the selected, the newest and the unread open — opened, it counts as read', async () => {
    const thread = [
      env({ id: 't1', from: { name: 'Anna Alt', address: 'anna@example.com' }, preview: 'Die erste Nachricht', date: 1000 }),
      env({ id: 't2', seen: false, from: { name: 'Erika Beispiel', address: 'erika@example.com' }, cc: [{ address: 'team@example.com' }, { name: 'Bob', address: 'bob@example.com' }], date: 2000 }),
      env({ id: 't3', from: { name: 'Max Beispiel', address: 'max@example.com' }, subject: '', date: 3000 })
    ]
    const { routes } = core(thread, { t2: { html: '<p>Hallo</p>' }, t3: { text: 'Siehe https://example.com/x' } })
    useMail.setState({ items: thread })
    render(<MailReader id="t2" />)
    await settle()
    expect(routes['mail:flag']).toHaveBeenCalledWith({ ids: ['t2'], seen: true })
    expect(screen.getByRole('heading', { name: '(no subject)' })).toBeInTheDocument() // the newest one's subject
    expect(screen.getByText('3 messages')).toBeInTheDocument()

    const first = card('Anna Alt')
    expect(first.getByRole('button', { expanded: false })).toHaveTextContent('Die erste Nachricht')
    expect(card('Erika Beispiel').getByText('To: Test · Cc: team@example.com, Bob')).toBeInTheDocument()
    expect(card('Erika Beispiel').getByTitle('mail')).toBeInTheDocument()
    expect(card('Max Beispiel').getByRole('link', { name: 'https://example.com/x' })).toBeInTheDocument()
    expect(card('Max Beispiel').getByText('To: Test')).toBeInTheDocument()
    expect(routes['mail:message'].mock.calls.map((c) => (c[0] as { id: string }).id).sort()).toEqual(['t2', 't3'])

    // Opened by a click, then closed again.
    fireEvent.click(first.getByRole('button', { expanded: false }))
    await settle()
    expect(routes['mail:message']).toHaveBeenCalledWith({ id: 't1', images: false })
    expect(first.getByRole('button', { expanded: true })).toBeInTheDocument()
    fireEvent.click(first.getByRole('button', { expanded: true }))
    expect(first.getByText('Die erste Nachricht')).toBeInTheDocument()
  })

  it('acts on the selected message from the toolbar', async () => {
    const one = env({ id: 'm1', seen: true, flagged: false })
    const { routes } = core([one])
    useMail.setState({ items: [one] })
    const view = render(<MailReader id="m1" />)
    await settle()
    expect(screen.queryByText('1 messages')).toBeNull()
    expect(routes['mail:flag']).not.toHaveBeenCalled() // read already

    // Reply, to all, forward: the core fills in the draft, the composer opens with it.
    for (const [name, kind] of [['Reply', 'reply'], ['Reply All', 'replyAll'], ['Forward', 'forward']] as const) {
      fireEvent.click(screen.getByRole('button', { name }))
      await settle()
      expect(routes['mail:compose']).toHaveBeenLastCalledWith({ reply: { id: 'm1', kind } })
    }
    expect(useMail.getState().compose).toMatchObject({ id: 'd1' })
    // Not in Drafts: nothing to edit.
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Mark as unread' }))
    expect(routes['mail:flag']).toHaveBeenLastCalledWith({ ids: ['m1'], seen: false })
    expect(screen.getByRole('button', { name: 'Mark as read' })).toBeInTheDocument() // the list's state, at once
    fireEvent.click(screen.getByRole('button', { name: 'Mark as read' }))
    fireEvent.click(screen.getByRole('button', { name: 'Flag' }))
    expect(routes['mail:flag']).toHaveBeenLastCalledWith({ ids: ['m1'], flagged: true })
    expect(screen.getByRole('button', { name: 'Unflag' })).toHaveClass('text-amber')
    fireEvent.click(screen.getByRole('button', { name: 'Unflag' }))
    expect(routes['mail:flag']).toHaveBeenLastCalledWith({ ids: ['m1'], flagged: false })
    fireEvent.click(screen.getByRole('button', { name: 'Junk' }))
    expect(routes['mail:move']).toHaveBeenLastCalledWith({ ids: ['m1'], to: 'junk' })
    view.unmount()

    // From the hits, in the junk folder: not junk; archived and deleted from there.
    const spam = env({ id: 'm2', folder: 'Spam' })
    useMail.setState({ items: [], results: [spam] })
    render(<MailReader id="m2" />)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Not junk' }))
    expect(routes['mail:move']).toHaveBeenLastCalledWith({ ids: ['m2'], to: 'inbox' })
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    expect(routes['mail:move']).toHaveBeenLastCalledWith({ ids: ['m2'], to: 'archive' })
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(routes['mail:move']).toHaveBeenLastCalledWith({ ids: ['m2'], to: 'trash' })
  })

  it('in the Trash, asks before a mail goes for good', async () => {
    const old = env({ id: 'm3', folder: 'Trash' })
    const remove = vi.fn()
    core([old], {}, { 'mail:delete': remove })
    useMail.setState((s) => ({ items: [old], folders: { a: [...s.folders.a, folder('a', 'Trash', { role: 'trash' })] } }))
    render(<MailReader id="m3" />)
    await settle()
    const ask = () => fireEvent.click(screen.getByRole('button', { name: 'Delete for good' }))
    ask()
    const question = () => within(screen.getByRole('alertdialog', { name: 'Delete for good' }))
    fireEvent.click(question().getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    ask()
    fireEvent.click(question().getByRole('button', { name: 'Delete for good' }))
    await settle()
    expect(remove).toHaveBeenCalledWith({ ids: ['m3'] })
  })

  it('a draft in Drafts opens in the composer to go on writing', async () => {
    const draft = env({ id: 'dr1', folder: 'Drafts' })
    const { routes } = core([draft])
    useMail.setState({ items: [draft] })
    render(<MailReader id="dr1" />)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    await settle()
    expect(routes['mail:compose']).toHaveBeenCalledWith({ draft: 'dr1' })
  })

  it('a message not in the cache (a hit on the server) shows alone; one that is gone says so', async () => {
    const hit = env({ id: 'h1', seen: false, accountId: 'x', subject: 'Steuer 2025' })
    const { routes } = core([], {}, {
      'mail:thread': vi.fn(() => fail('not cached', 'mail-not-found')),
      'mail:message': vi.fn(() => message(hit))
    })
    const view = render(<MailReader id="h1" />)
    await settle()
    expect(screen.getByRole('heading', { name: 'Steuer 2025' })).toBeInTheDocument()
    expect(routes['mail:flag']).toHaveBeenCalledWith({ ids: ['h1'], seen: true })
    // Not in the list: the toolbar goes by the message itself (its account's folders unknown: not junk).
    expect(screen.getByRole('button', { name: 'Junk' })).toBeInTheDocument()
    view.unmount()

    routes['mail:message'].mockImplementation(() => fail('gone', 'mail-gone'))
    render(<MailReader id="h2" />)
    await settle()
    expect(screen.getAllByText('This message is no longer there.')).toHaveLength(1)
    // Nothing known of it: read, unflagged, not junk.
    expect(screen.getByRole('button', { name: 'Mark as unread' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Flag' })).toBeInTheDocument()
  })

  it('says nothing once it is closed before the core answered', async () => {
    let thread!: (v: MailEnvelope[]) => void
    let alone!: () => void
    const { routes } = core([], {}, {
      'mail:thread': vi.fn(() => new Promise((r) => (thread = r))),
      'mail:message': vi.fn(() => new Promise((_, reject) => (alone = () => reject(new Error('late')))))
    })
    render(<MailReader id="x" />).unmount()
    await act(async () => thread([env({ id: 'x', seen: false })]))
    expect(routes['mail:flag']).not.toHaveBeenCalled()

    routes['mail:thread'].mockImplementation(() => fail('not cached'))
    const view = render(<MailReader id="y" />)
    await settle()
    view.unmount()
    await act(async () => alone())
    expect(screen.queryByText('late')).toBeNull()
  })

  it('in the web UI (a paired device): an attachment comes down to this browser, piece by piece — never opened in a tab', async () => {
    const one = env({ id: 'm1', from: { address: 'shop@example.com' } })
    const read = vi.fn(({ offset }: { offset: number }) =>
      offset === 0 ? { filename: 'rechnung.pdf', contentType: 'application/pdf', size: 6, data: btoa('%PDF'), eof: false } : { filename: 'rechnung.pdf', contentType: 'application/pdf', size: 6, data: btoa('-1'), eof: true }
    )
    installRemote({
      'mail:thread': () => [one],
      'mail:message': () => message({ ...one, attachments: [{ part: '1', filename: 'rechnung.pdf', contentType: 'application/pdf', size: 6, inline: false }] }),
      'mail:flag': vi.fn(),
      'mail:attachmentRead': read
    })
    useMail.setState({ accounts: [account({ id: 'a' })], folders: { a: [inboxOf('a')] }, items: [one] })
    const blobs: Blob[] = []
    URL.createObjectURL = vi.fn((b: Blob) => (blobs.push(b), 'blob:x'))
    URL.revokeObjectURL = vi.fn()
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const later = vi.spyOn(window, 'setTimeout')
    render(<MailReader id="m1" />)
    await settle()
    const m = card('shop@example.com')
    expect(m.queryByRole('button', { name: 'Open rechnung.pdf' })).toBeNull()
    fireEvent.click(m.getByRole('button', { name: 'Download rechnung.pdf' }))
    await settle()
    expect(read.mock.calls.map(([p]) => p)).toEqual([
      { id: 'm1', part: '1', offset: 0 },
      { id: 'm1', part: '1', offset: 4 }
    ])
    expect(blobs[0].type).toBe('application/octet-stream')
    const reader = new FileReader()
    const text = new Promise((resolve) => (reader.onload = () => resolve(reader.result)))
    reader.readAsText(blobs[0])
    expect(await text).toBe('%PDF-1')
    expect(click).toHaveBeenCalledTimes(1)
    expect(m.getByText('Downloaded: rechnung.pdf')).toBeInTheDocument()
    // The link lets go of the bytes a minute later.
    const revoke = later.mock.calls.find(([, ms]) => ms === 60_000)![0] as () => void
    revoke()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x')
    read.mockImplementation(() => fail('gone', 'mail-gone') as never)
    fireEvent.click(m.getByRole('button', { name: 'Download rechnung.pdf' }))
    await settle()
    expect(m.getByText('This message is no longer there.')).toBeInTheDocument()
  })

  it('a message’s images on request, its attachments, its unsubscribe — and what went wrong', async () => {
    const one = env({ id: 'm1', from: { address: 'shop@example.com' } })
    const { routes } = core([one], {
      m1: {
        html: '<p>Angebot</p>',
        images: 'blocked',
        unsubscribe: 'https://example.com/unsub',
        attachments: [
          { part: '0', filename: 'logo.png', contentType: 'image/png', size: 900, inline: true },
          { part: '1', filename: 'rechnung.pdf', contentType: 'application/pdf', size: 20_480, inline: false },
          { part: '2', filename: 'agb.txt', contentType: 'text/plain', size: 100, inline: false }
        ]
      }
    })
    useMail.setState({ items: [one] })
    render(<MailReader id="m1" />)
    await settle()
    const m = card('shop@example.com')
    expect(m.getByText('S')).toBeInTheDocument() // the address's first letter
    expect(m.getByText(/Remote images are not shown/)).toBeInTheDocument()
    expect(m.getByText('2 attachments')).toBeInTheDocument()
    expect(m.queryByText('logo.png')).toBeNull() // in the mail, not a file
    expect(m.getByText('20 KB')).toBeInTheDocument()
    expect(m.getByText('1 KB')).toBeInTheDocument()

    fireEvent.click(m.getByRole('button', { name: 'Open rechnung.pdf' }))
    await settle()
    expect(routes['mail:attachment']).toHaveBeenLastCalledWith({ id: 'm1', part: '1', action: 'open' })
    expect(m.queryByText(/Saved to Downloads/)).toBeNull()
    fireEvent.click(m.getByRole('button', { name: 'Save to Downloads rechnung.pdf' }))
    await settle()
    expect(m.getByText('Saved to Downloads: rechnung.pdf')).toBeInTheDocument()
    routes['mail:attachment'].mockImplementation(() => 'C:\\Users\\test\\Downloads\\agb (1).txt')
    fireEvent.click(m.getByRole('button', { name: 'Save to Downloads agb.txt' }))
    await settle()
    expect(m.getByText('Saved to Downloads: agb (1).txt')).toBeInTheDocument()
    routes['mail:attachment'].mockImplementation(() => '/code/shop/mail-attachments/agb.txt')
    fireEvent.click(m.getByRole('button', { name: 'File in the project agb.txt' }))
    await settle()
    expect(routes['mail:attachment']).toHaveBeenLastCalledWith({ id: 'm1', part: '2', action: 'project' })
    expect(m.getByText('Filed in the project: mail-attachments/agb.txt')).toBeInTheDocument()
    routes['mail:attachment'].mockImplementation(() => fail('none', 'mail-no-project'))
    fireEvent.click(m.getByRole('button', { name: 'File in the project agb.txt' }))
    await settle()
    expect(m.getByText(/has no project yet/)).toBeInTheDocument()
    routes['mail:attachment'].mockImplementation(() => fail('gone', 'mail-gone'))
    fireEvent.click(m.getByRole('button', { name: 'Open agb.txt' }))
    await settle()
    expect(m.getByText('This message is no longer there.')).toBeInTheDocument()

    fireEvent.click(m.getByRole('button', { name: 'Unsubscribe' }))
    expect(show).toHaveBeenCalledWith('https://example.com/unsub')

    // Always from this sender: refused, nothing changes; allowed, the images.
    routes['mail:allowImages'].mockImplementationOnce(() => fail('nope'))
    fireEvent.click(m.getByRole('button', { name: 'Always from this sender' }))
    await settle()
    expect(routes['mail:message']).not.toHaveBeenCalledWith({ id: 'm1', images: true })
    fireEvent.click(m.getByRole('button', { name: 'Always from this sender' }))
    await settle()
    expect(routes['mail:allowImages']).toHaveBeenLastCalledWith({ address: 'shop@example.com' })
    expect(routes['mail:message']).toHaveBeenLastCalledWith({ id: 'm1', images: true })
  })

  it('images once; a message too large to show; one without a sender; one that fails', async () => {
    const thread = [env({ id: 'a1', from: undefined, date: 1 }), env({ id: 'a2', from: { name: 'Big', address: 'big@example.com' }, date: 2 })]
    const { routes } = core(thread, { a1: { images: 'blocked', from: undefined, text: 'Ohne Absender' }, a2: { tooLarge: true, text: 'hidden' } })
    useMail.setState({ items: thread })
    render(<MailReader id="a1" />)
    await settle()
    const none = card('(unknown sender)')
    expect(none.getByText('?')).toBeInTheDocument()
    expect(none.queryByRole('button', { name: 'Always from this sender' })).toBeNull()
    fireEvent.click(none.getByRole('button', { name: 'Load images' }))
    await settle()
    expect(routes['mail:message']).toHaveBeenLastCalledWith({ id: 'a1', images: true })
    expect(card('Big').getByText(/too large to show here/)).toBeInTheDocument()
    expect(card('Big').queryByText('hidden')).toBeNull()

    // Closed before the core answered: its answer is dropped; failing: why, instead of the text.
    const answers: { resolve: (m: MailMessage) => void; reject: (e: Error) => void }[] = []
    routes['mail:message'].mockImplementation(() => new Promise<MailMessage>((resolve, reject) => answers.push({ resolve, reject })))
    const head = none.getByRole('button', { expanded: true })
    fireEvent.click(head) // closed
    fireEvent.click(head) // open: asks
    fireEvent.click(head) // closed again
    await act(async () => answers[0].resolve(message({ id: 'a1', text: 'Zu spät' })))
    fireEvent.click(head)
    fireEvent.click(head)
    await act(async () => answers[1].reject(new Error('Zu spät')))
    expect(none.queryByText('Zu spät')).toBeNull()
    fireEvent.click(head)
    await act(async () => answers[2].reject(new Error('Server weg')))
    expect(none.getByText('Server weg')).toBeInTheDocument()
  })
})
