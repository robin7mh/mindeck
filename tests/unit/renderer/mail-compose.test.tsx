import { act, cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fail, installBridge, settle } from './bridge'
import { MAIL_CHUNK, type MailDraft, type MailDraftAttachment, type MailOutgoing } from '@shared/types/mail'
import { MAX_ATTACHMENTS, MailCompose, fileSize, parseAddresses, readBase64 } from '@/features/mail/components/MailCompose'
import { Outbox } from '@/features/mail/components/Outbox'
import { useMail } from '@/features/mail/store'
import { useEditor } from '@/features/editor/store'
import { useProjects } from '@/features/projects/store'
import { useLocale } from '@/lib/i18n'
import { account } from './mailFixtures'

const initial = useMail.getState()
const editor = useEditor.getState()
const projects = useProjects.getState()
beforeEach(() => {
  useMail.setState(initial, true)
  useMail.setState({ accounts: [account({ id: 'a' })] })
  vi.useFakeTimers({ shouldAdvanceTime: true })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  useEditor.setState(editor, true)
  useProjects.setState(projects, true)
  act(() => useLocale.setState({ locale: 'en' }))
})

const draft = (over: Partial<MailDraft> = {}): MailDraft => ({
  id: 'd1',
  accountId: 'a',
  kind: 'new',
  to: [],
  cc: [],
  bcc: [],
  subject: '',
  text: '',
  attachments: [],
  saved: 1,
  onServer: false,
  ...over
})

type Routes = Record<string, (payload: never) => unknown>

/** A core that keeps drafts: saves, suggestions, files, sending. */
function core(over: Routes = {}) {
  const routes = {
    'mail:saveDraft': vi.fn((_: Record<string, unknown>) => draft()),
    'mail:contacts': vi.fn(({ query }: { query: string }) =>
      [{ name: 'Lena Berger', address: 'lena@example.com' }, { address: 'lea@example.com' }, { name: 'Zora', address: 'zz@example.com' }].filter(
        (a) => (a.name ?? '').toLowerCase().includes(query) || a.address.includes(query)
      )
    ),
    'mail:attachFile': vi.fn(({ path }: { path: string }): MailDraftAttachment | Promise<MailDraftAttachment> => ({ id: `f-${path}`, filename: path.split('/').pop()!, contentType: 'application/pdf', size: 2048 })),
    'mail:attachPiece': vi.fn((_p: unknown) => undefined),
    'mail:attach': vi.fn(({ filename }: { filename: string }) => ({ id: `b-${filename}`, filename, contentType: 'text/plain', size: 5 })),
    'mail:discardDraft': vi.fn(),
    'mail:send': vi.fn((_: Record<string, unknown>): MailOutgoing | Promise<MailOutgoing> => ({ id: 'd1', accountId: 'a', subject: 'Hallo', to: [], state: 'waiting', undoMs: 10_000 })),
    ...over
  }
  return { bridge: installBridge(routes), routes }
}

const open = (d: MailDraft = draft()) => {
  useMail.setState({ compose: d })
  return render(<MailCompose draft={d} />)
}
const box = (name: string) => screen.getByRole('combobox', { name }) as HTMLInputElement
const later = async (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const chips = (name: string) =>
  within(box(name).parentElement!)
    .queryAllByRole('button', { name: /^Remove: / })
    .map((b) => b.getAttribute('aria-label')!.replace('Remove: ', ''))
const typeIn = (name: string, value: string) => fireEvent.change(box(name), { target: { value } })
const key = (name: string, k: string, init: object = {}) => fireEvent.keyDown(box(name), { key: k, ...init })

describe('composer helpers', () => {
  it('reads typed and pasted recipients: names, quotes, separators; marks the ones the core would refuse', () => {
    expect(parseAddresses('lena@example.com')).toEqual([{ address: 'lena@example.com' }])
    expect(parseAddresses('Lena Berger <lena@example.com>; "Berger, Max" <max@example.com>\n , tom@example.com')).toEqual([
      { name: 'Lena Berger', address: 'lena@example.com' },
      { name: 'Berger, Max', address: 'max@example.com' },
      { address: 'tom@example.com' }
    ])
    expect(parseAddresses('<lena@example.com>, nobody, ')).toEqual([{ address: 'lena@example.com' }, { address: 'nobody', bad: true }])
    expect(parseAddresses('  ')).toEqual([])
  })

  it('says a file’s size; reads a file as base64 — or why it could not', async () => {
    expect(fileSize(10)).toBe('1 KB')
    expect(fileSize(300 * 1024)).toBe('300 KB')
    expect(fileSize(1.5 * 1024 * 1024)).toBe('1.5 MB')
    act(() => useLocale.setState({ locale: 'de' }))
    expect(fileSize(1.5 * 1024 * 1024)).toBe('1,5 MB')
    expect(await readBase64(new Blob(['Hallo']))).toBe('SGFsbG8=')
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
      this.onerror?.(new ProgressEvent('error') as ProgressEvent<FileReader>)
    })
    await expect(readBase64(new Blob(['x']))).rejects.toMatchObject({ code: 'mail-file' })
  })
})

describe('MailCompose', () => {
  it('turns typed text into recipients, with suggestions to pick from', async () => {
    const { routes } = core()
    open(draft({ to: [{ address: 'lea@example.com' }] }))
    expect(screen.getByRole('region', { name: 'New Message' })).toBeInTheDocument()
    // One account: no From to choose.
    expect(screen.queryByRole('combobox', { name: 'From' })).toBeNull()
    expect(document.activeElement).toBe(box('To'))

    typeIn('To', 'le')
    await later(250)
    expect(routes['mail:contacts']).toHaveBeenLastCalledWith({ query: 'le', limit: 8 })
    // The one chosen already isn't suggested again.
    const options = () => screen.getAllByRole('option')
    expect(options().map((o) => o.textContent)).toEqual(['Lena Bergerlena@example.com', 'Zorazz@example.com'])
    expect(box('To')).toHaveAttribute('aria-expanded', 'true')
    key('To', 'ArrowDown')
    expect(options()[0]).toHaveAttribute('aria-selected', 'true')
    key('To', 'ArrowDown')
    key('To', 'ArrowDown') // past the last: the first again
    expect(options()[0]).toHaveAttribute('aria-selected', 'true')
    key('To', 'ArrowUp')
    expect(options()[1]).toHaveAttribute('aria-selected', 'true')
    key('To', 'ArrowUp')
    expect(options()[0]).toHaveAttribute('aria-selected', 'true')
    key('To', 'Enter')
    expect(chips('To')).toEqual(['lea@example.com', 'lena@example.com'])
    expect(screen.queryByRole('listbox')).toBeNull()
    // Typed on at once (no suggestions yet): Enter takes what is typed, not the last pick.
    typeIn('To', 'neu@example.com')
    key('To', 'Enter')
    expect(chips('To')).toEqual(['lea@example.com', 'lena@example.com', 'neu@example.com'])
    key('To', 'Backspace')

    // Typed: Enter, comma, semicolon and Tab make a chip; Tab with nothing typed moves on.
    for (const [k, address] of [['Enter', 'a@example.com'], [',', 'b@example.com'], [';', 'c@example.com'], ['Tab', 'd@example.com']]) {
      typeIn('To', address)
      key('To', k)
    }
    expect(chips('To')).toEqual(['lea@example.com', 'lena@example.com', 'a@example.com', 'b@example.com', 'c@example.com', 'd@example.com'])
    expect(key('To', 'Tab')).toBe(true) // not taken
    expect(key('To', 'Enter')).toBe(true)
    // Backspace on an empty field takes the last one; the ×, any one.
    typeIn('To', '')
    key('To', 'Backspace')
    expect(chips('To')).toHaveLength(5)
    fireEvent.click(screen.getByRole('button', { name: 'Remove: lea@example.com' }))
    expect(chips('To')).toEqual(['lena@example.com', 'a@example.com', 'b@example.com', 'c@example.com'])

    // Pasted with separators: all at once; leaving the field keeps what was typed; a bad one shows red.
    typeIn('To', 'x@example.com, y@example.com')
    typeIn('To', 'kaputt')
    fireEvent.blur(box('To'))
    expect(chips('To').slice(-3)).toEqual(['x@example.com', 'y@example.com', 'kaputt'])
    expect(screen.getByTitle('kaputt')).toHaveAttribute('data-bad', 'true')
    fireEvent.blur(box('To')) // nothing typed: nothing
    typeIn('To', ' ; ') // only separators: nothing either
    expect(chips('To')).toHaveLength(7)
    expect(box('To').value).toBe('')

    // A suggestion clicked; Esc closes the suggestions first (the composer stays open).
    typeIn('To', 'lea')
    await later(250)
    fireEvent.mouseDown(screen.getByRole('option', { name: /lea@example.com/ }))
    fireEvent.click(screen.getByRole('option', { name: /lea@example.com/ }))
    expect(chips('To')).toContain('lea@example.com')
    typeIn('To', 'zz')
    await later(250)
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    key('To', 'ArrowUp')
    key('To', 'Escape')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(useMail.getState().compose).toBeDefined()
  })

  it('shows suggestions only for what is still typed; none when the core can’t give any', async () => {
    let answer!: (v: unknown) => void
    let refuse!: (e: unknown) => void
    const contacts = vi.fn(() => new Promise((res, rej) => ((answer = res), (refuse = rej))))
    core({ 'mail:contacts': contacts })
    open()
    typeIn('To', 'a')
    await later(250)
    typeIn('To', 'ab') // the answer for "a" comes too late
    await act(async () => answer([{ address: 'a@example.com' }]))
    expect(screen.queryByRole('listbox')).toBeNull()
    await later(250)
    await act(async () => refuse(new Error('down')))
    expect(screen.queryByRole('listbox')).toBeNull()
    typeIn('To', 'abc')
    await later(250)
    typeIn('To', '')
    await act(async () => refuse(new Error('late')))
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('saves what changed a moment after the last edit; keeps it for the next save when that fails', async () => {
    useMail.setState({ accounts: [account({ id: 'a', name: 'Test' }), account({ id: 'b', name: 'b@example.com' })] })
    let refuse = true
    const { routes } = core({ 'mail:saveDraft': vi.fn(() => (refuse ? fail('disk full') : draft())) })
    open(draft({ kind: 'reply', subject: 'Re: Hallo', quote: { header: 'On Dec 23, Lena wrote:', text: 'Hallo du' } }))
    expect(screen.getByRole('region', { name: 'Reply' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Re: Hallo' })).toBeInTheDocument()
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message' }))
    // From: both accounts (a name, or just the address).
    const from = screen.getByRole('combobox', { name: 'From' }) as HTMLSelectElement
    expect([...from.options].map((o) => o.textContent)).toEqual(['Test <a@example.com>', 'b@example.com'])
    fireEvent.change(from, { target: { value: 'b' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Subject' }), { target: { value: 'Re: Hallo!' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Danke!' } })
    expect(routes['mail:saveDraft']).not.toHaveBeenCalled()
    await later(800)
    expect(routes['mail:saveDraft']).toHaveBeenCalledTimes(1)
    expect(routes['mail:saveDraft']).toHaveBeenLastCalledWith({ id: 'd1', accountId: 'b', subject: 'Re: Hallo!', text: 'Danke!' })
    expect(screen.getByRole('alert')).toHaveTextContent('disk full')

    // The quote: shown on request, read-only; taken out, it goes from the draft.
    expect(screen.queryByText('Hallo du')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Quoted message', expanded: false }))
    expect(screen.getByText('On Dec 23, Lena wrote:')).toBeInTheDocument()
    expect(screen.getByText('Hallo du')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Quoted message', expanded: true }))
    expect(screen.queryByText('Hallo du')).toBeNull()
    refuse = false
    fireEvent.click(screen.getByRole('button', { name: 'Leave out the quoted message' }))
    expect(screen.queryByRole('button', { name: /Quoted message/ })).toBeNull()
    await later(800)
    expect(routes['mail:saveDraft']).toHaveBeenLastCalledWith({ id: 'd1', accountId: 'b', subject: 'Re: Hallo!', text: 'Danke!', quote: null })
    expect(screen.getByText('Draft saved')).toBeInTheDocument()

    // Cc and Bcc on request; a recipient there is saved too.
    expect(screen.queryByRole('combobox', { name: 'Cc' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cc/Bcc' }))
    typeIn('Bcc', 'chef@example.com')
    key('Bcc', 'Enter')
    await later(800)
    expect(routes['mail:saveDraft']).toHaveBeenLastCalledWith({ id: 'd1', bcc: [{ address: 'chef@example.com' }] })
  })

  it('shows Cc and Bcc at once when the draft has them; says it is saving while it is', async () => {
    let done!: () => void
    const { routes } = core({ 'mail:saveDraft': vi.fn(() => new Promise<void>((r) => (done = r))) })
    open(draft({ kind: 'replyAll', cc: [{ name: 'Max', address: 'max@example.com' }] }))
    expect(screen.queryByRole('button', { name: 'Cc/Bcc' })).toBeNull()
    expect(screen.getByTitle('max@example.com')).toHaveTextContent('Max')
    // The sender's address while nothing is saving.
    expect(screen.getByText('a@example.com')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'x' } })
    await later(800)
    expect(screen.getByText('Saving…')).toBeInTheDocument()
    await act(async () => done())
    expect(routes['mail:saveDraft']).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Draft saved')).toBeInTheDocument()
    // Removing a recipient the draft came with: saved with its name.
    fireEvent.click(screen.getByRole('button', { name: 'Remove: max@example.com' }))
    await later(800)
    expect(routes['mail:saveDraft']).toHaveBeenLastCalledWith({ id: 'd1', cc: [] })
  })

  it('closes with Esc or ×: saved now (Drafts too); gone another way while open, it comes back as it was', async () => {
    const { routes } = core()
    open()
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Entwurf' } })
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message' }), { key: 'Escape' })
    await settle()
    expect(useMail.getState().compose).toBeUndefined()
    expect(routes['mail:saveDraft']).toHaveBeenCalledWith({ id: 'd1', text: 'Entwurf', close: true })
    cleanup()

    routes['mail:saveDraft'].mockClear()
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Close (the draft stays)' }))
    await settle()
    expect(routes['mail:saveDraft']).toHaveBeenCalledWith({ id: 'd1', close: true })
    expect(routes['mail:saveDraft']).toHaveBeenCalledTimes(1) // not again when it goes
    cleanup()

    // Mail left with the composer open: the store keeps it as it is now.
    routes['mail:saveDraft'].mockClear()
    const view = open(draft({ to: [{ address: 'lena@example.com' }] }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Subject' }), { target: { value: 'Neu' } })
    view.unmount()
    await settle()
    expect(useMail.getState().compose).toMatchObject({ id: 'd1', subject: 'Neu', to: [{ address: 'lena@example.com' }] })
    expect(routes['mail:saveDraft']).toHaveBeenCalledWith({ id: 'd1', subject: 'Neu', close: true })

    // Another draft took its place: this one only saves itself.
    const other = open()
    useMail.setState({ compose: draft({ id: 'd2' }) })
    other.unmount()
    expect(useMail.getState().compose).toMatchObject({ id: 'd2' })
  })

  it('a draft of an account that went shows no sender address', () => {
    core()
    open(draft({ accountId: 'gone' }))
    expect(screen.queryByText('a@example.com')).toBeNull()
  })

  it('discards the draft — here and in Drafts; says so when it can’t', async () => {
    const { routes } = core({ 'mail:discardDraft': vi.fn(() => fail('locked')) })
    const view = open()
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'weg' } })
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }))
    await settle()
    expect(routes['mail:discardDraft']).toHaveBeenCalledWith({ id: 'd1' })
    expect(useMail.getState()).toMatchObject({ compose: undefined, error: 'locked' })
    view.unmount()
    await later(1000)
    expect(routes['mail:saveDraft']).not.toHaveBeenCalled()

    routes['mail:discardDraft'].mockImplementation(() => undefined)
    useMail.setState({ error: undefined })
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }))
    await settle()
    expect(useMail.getState().error).toBeUndefined()
  })

  it('sends with ⌘⏎ or the button: what is typed counts, a bad address stops it, the core’s refusal shows', async () => {
    const { routes } = core({ 'mail:send': vi.fn(() => fail('no one', 'mail-no-recipient')) })
    open(draft({ subject: 'Hallo' }))
    typeIn('To', 'kaputt')
    fireEvent.keyDown(box('To'), { key: 'Enter', metaKey: true })
    await settle()
    expect(screen.getByRole('alert')).toHaveTextContent('Check the addresses marked in red.')
    expect(routes['mail:send']).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Remove: kaputt' }))

    // Refused: the composer stays, with why; what was meant to be saved goes with the next save.
    fireEvent.click(screen.getByRole('button', { name: 'Cc/Bcc' }))
    typeIn('Cc', 'max@example.com')
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Text' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await settle()
    expect(routes['mail:send']).toHaveBeenLastCalledWith({ id: 'd1', text: 'Text', to: [], cc: [{ address: 'max@example.com' }], bcc: [] })
    expect(screen.getByRole('alert')).toHaveTextContent('Who is it for? Add at least one recipient.')
    expect(chips('Cc')).toEqual(['max@example.com'])
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
    await later(800)
    expect(routes['mail:saveDraft']).not.toHaveBeenCalled() // nothing new typed
    fireEvent.change(screen.getByRole('textbox', { name: 'Subject' }), { target: { value: 'Hallo!' } })
    await later(800)
    expect(routes['mail:saveDraft']).toHaveBeenLastCalledWith({ id: 'd1', text: 'Text', to: [], cc: [{ address: 'max@example.com' }], bcc: [], subject: 'Hallo!' })

    // Sent: the composer closes, the mail shows on its way (undo possible); one click sends once.
    let answer!: (v: MailOutgoing) => void
    routes['mail:send'].mockImplementation(() => new Promise<MailOutgoing>((r) => (answer = r)))
    typeIn('To', 'lena@example.com')
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message' }), { key: 'Enter', ctrlKey: true })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(routes['mail:send']).toHaveBeenCalledTimes(2)
    await act(async () => answer({ id: 'd1', accountId: 'a', subject: 'Hallo!', to: [{ address: 'lena@example.com' }], state: 'waiting', undoMs: 10_000 }))
    expect(useMail.getState().compose).toBeUndefined()
    expect(useMail.getState().outgoing).toMatchObject([{ id: 'd1', state: 'waiting' }])
    await later(1000)
    expect(routes['mail:saveDraft']).toHaveBeenCalledTimes(1) // gone after sending: nothing saved
  })

  it('attaches picked files: by path when it has one, else their bytes; too large ones not at all', async () => {
    let finish!: () => void
    const { routes, bridge } = core()
    open(draft({ attachments: [{ id: 'old', filename: 'alt.pdf', contentType: 'application/pdf', size: 3 * 1024 * 1024 }] }))
    expect(screen.getByText('3 MB')).toBeInTheDocument()
    const picker = screen.getByTestId('mail-attach') as HTMLInputElement
    const click = vi.spyOn(picker, 'click').mockImplementation(() => {})
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }))
    expect(click).toHaveBeenCalled()

    // From Finder: a path.
    ;(bridge as unknown as { pathForFile: (f: File) => string }).pathForFile = (f) => (f.name === 'rechnung.pdf' ? '/Users/test/rechnung.pdf' : '')
    const pdf = new File(['%PDF'], 'rechnung.pdf', { type: 'application/pdf' })
    const note = new File(['Hallo'], 'notiz.txt', { type: 'text/plain' })
    const raw = new File(['x'], 'ohne-typ', { type: '' })
    const huge = new File(['x'], 'riesig.mov')
    Object.defineProperty(huge, 'size', { value: MAX_ATTACHMENTS })
    fireEvent.change(picker, { target: { files: [pdf, note, raw, huge] } })
    await settle(10)
    expect(routes['mail:attachFile']).toHaveBeenCalledWith({ draftId: 'd1', path: '/Users/test/rechnung.pdf' })
    expect(routes['mail:attach']).toHaveBeenCalledWith({ draftId: 'd1', filename: 'notiz.txt', contentType: 'text/plain', data: 'SGFsbG8=' })
    expect(routes['mail:attach']).toHaveBeenCalledWith({ draftId: 'd1', filename: 'ohne-typ', data: 'eA==' })
    expect(routes['mail:attach']).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('alert')).toHaveTextContent('The message is too large for the server')
    expect(screen.getByText('rechnung.pdf')).toBeInTheDocument()
    expect(screen.getByText('2 KB')).toBeInTheDocument()

    // Without a path (the web UI) a big one goes over in pieces.
    const big = new File([new Uint8Array(MAIL_CHUNK * 2 + 3)], 'gross.zip', { type: '' })
    fireEvent.change(picker, { target: { files: [big] } })
    await vi.waitFor(() => expect(routes['mail:attach']).toHaveBeenCalledTimes(3), 5000)
    const pieces = routes['mail:attachPiece'].mock.calls.map(([p]) => p as { upload: string; offset: number; data: string })
    expect(pieces.map((p) => [p.offset, atob(p.data).length])).toEqual([[0, MAIL_CHUNK], [MAIL_CHUNK, MAIL_CHUNK]])
    expect(routes['mail:attach']).toHaveBeenLastCalledWith({ draftId: 'd1', filename: 'gross.zip', data: 'AAAA', upload: pieces[0].upload })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Remove gross.zip' }))

    // Taken off again: the draft keeps the rest.
    fireEvent.click(screen.getByRole('button', { name: 'Remove alt.pdf' }))
    await later(800)
    expect(routes['mail:saveDraft']).toHaveBeenLastCalledWith({ id: 'd1', attachments: ['f-/Users/test/rechnung.pdf', 'b-notiz.txt', 'b-ohne-typ'] })

    // While a file goes up: it says so, and sending waits.
    routes['mail:attachFile'].mockImplementation(() => new Promise((r) => (finish = () => r({ id: 'n', filename: 'neu.pdf', contentType: 'application/pdf', size: 1 }))))
    fireEvent.change(picker, { target: { files: [pdf] } })
    await settle()
    expect(screen.getByText('Attaching…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message' }), { key: 'Enter', metaKey: true })
    expect(routes['mail:send']).not.toHaveBeenCalled()
    await act(async () => finish())
    expect(screen.queryByText('Attaching…')).toBeNull()
    expect(screen.getByText('neu.pdf')).toBeInTheDocument()

    // One the core refuses: why. A picker without files: nothing.
    routes['mail:attachFile'].mockImplementation(() => fail('too big', 'mail-too-large'))
    fireEvent.change(picker, { target: { files: [pdf] } })
    await settle()
    expect(screen.getByRole('alert')).toHaveTextContent('The message is too large for the server')
    Object.defineProperty(picker, 'files', { value: null, configurable: true })
    fireEvent.change(picker)
    await settle()
    expect(routes['mail:attachFile']).toHaveBeenCalledTimes(3)
  })

  it('takes files dropped on it: from Finder, from Files, from the editor', async () => {
    const { routes } = core()
    open()
    const zone = screen.getByRole('region', { name: 'New Message' })
    const transfer = (types: string[], data: Record<string, string> = {}, files: File[] = []) => ({ types, getData: (k: string) => data[k] ?? '', files })

    // Something else (text): no drop zone.
    fireEvent.dragOver(zone, { dataTransfer: transfer(['text/plain']) })
    expect(screen.queryByText('Drop files to attach them')).toBeNull()
    fireEvent.dragOver(zone, { dataTransfer: transfer(['Files']) })
    expect(screen.getByText('Drop files to attach them')).toBeInTheDocument()
    // Over a part of it: still there; out of it: gone.
    const leave = (to: Element) => {
      const event = createEvent.dragLeave(zone)
      Object.defineProperty(event, 'relatedTarget', { value: to })
      fireEvent(zone, event)
    }
    leave(screen.getByRole('textbox', { name: 'Message' }))
    expect(screen.getByText('Drop files to attach them')).toBeInTheDocument()
    leave(document.body)
    expect(screen.queryByText('Drop files to attach them')).toBeNull()

    // From Files: their paths (anything else in the list skipped).
    fireEvent.dragOver(zone, { dataTransfer: transfer(['application/x-mindeck-files']) })
    fireEvent.drop(zone, { dataTransfer: transfer(['application/x-mindeck-files'], { 'application/x-mindeck-files': JSON.stringify(['/Users/test/a.pdf', 7, '/Users/test/b.png']) }) })
    await settle()
    expect(screen.queryByText('Drop files to attach them')).toBeNull()
    expect(routes['mail:attachFile'].mock.calls.map((c) => c[0].path)).toEqual(['/Users/test/a.pdf', '/Users/test/b.png'])
    // Not a list, not JSON: nothing.
    for (const raw of ['{"a":1}', 'kaputt']) fireEvent.drop(zone, { dataTransfer: transfer(['application/x-mindeck-files'], { 'application/x-mindeck-files': raw }) })
    await settle()
    expect(routes['mail:attachFile']).toHaveBeenCalledTimes(2)

    // From the editor: the tab's file, in its project's folder.
    useEditor.setState({ tabs: [{ id: 'p:src/a.ts', projectId: 'p', path: 'src/a.ts' }, { id: 'q:x.ts', projectId: 'q', path: 'x.ts' }] } as never)
    useProjects.setState({ projects: [{ id: 'p', path: '/Users/test/proj' }] } as never)
    const tab = (id: string) => transfer(['application/x-mindeck-editor-tab'], { 'application/x-mindeck-editor-tab': JSON.stringify({ id, group: 'g' }) })
    fireEvent.drop(zone, { dataTransfer: tab('p:src/a.ts') })
    fireEvent.drop(zone, { dataTransfer: tab('q:x.ts') }) // its project unknown
    fireEvent.drop(zone, { dataTransfer: tab('gone') })
    await settle()
    expect(routes['mail:attachFile']).toHaveBeenCalledTimes(3)
    expect(routes['mail:attachFile']).toHaveBeenLastCalledWith({ draftId: 'd1', path: '/Users/test/proj/src/a.ts' })

    // From Finder: the files themselves.
    fireEvent.drop(zone, { dataTransfer: transfer(['Files'], {}, [new File(['Hallo'], 'notiz.txt', { type: 'text/plain' })]) })
    await settle(10)
    expect(routes['mail:attach']).toHaveBeenCalledWith({ draftId: 'd1', filename: 'notiz.txt', contentType: 'text/plain', data: 'SGFsbG8=' })
  })
})

describe('Outbox', () => {
  const out = (over: Partial<MailOutgoing> = {}): MailOutgoing => ({ id: 'o1', accountId: 'a', subject: 'Angebot', to: [], state: 'waiting', undoMs: 3000, ...over })
  const show = (list: MailOutgoing[]) => {
    useMail.setState({ outgoing: list })
    return render(<Outbox />)
  }

  it('sent, but not to everyone: who is missing stays on screen until it is dismissed', () => {
    vi.useFakeTimers()
    show([out({ state: 'sent', refused: ['weg@example.org', 'auch@example.org'] })])
    act(() => void vi.advanceTimersByTime(60_000))
    expect(screen.getByText(/weg@example\.org, auch@example\.org/)).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Dismiss'))
    expect(useMail.getState().outgoing).toEqual([])
    vi.useRealTimers()
  })

  it('counts down the undo time by its own timer, then says it is going; Undo takes it back', async () => {
    const undoSend = vi.fn((_: { id: string }) => draft({ id: 'o1' }))
    core({ 'mail:undoSend': undoSend })
    expect(show([]).container).toBeEmptyDOMElement()
    cleanup()
    show([out()])
    expect(screen.getByRole('status')).toHaveTextContent('Sending in 3 s… · Angebot')
    // A wrong clock changes nothing: only the timer counts.
    vi.setSystemTime(new Date(2000, 0, 1))
    await later(1000)
    expect(screen.getByRole('status')).toHaveTextContent('Sending in 2 s…')
    await later(2000)
    expect(screen.getByRole('status')).toHaveTextContent('Sending…')
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    cleanup()

    useMail.setState({ outgoing: [] })
    show([out({ undoMs: undefined, subject: '' })])
    expect(screen.getByRole('status')).toHaveTextContent('Sending… · (no subject)')
    cleanup()
    show([out()])
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await settle()
    expect(undoSend).toHaveBeenCalledWith({ id: 'o1' })
    expect(useMail.getState()).toMatchObject({ compose: { id: 'o1' }, outgoing: [] })
  })

  it('too late to undo, going, sent (gone after a moment), not sent — with why and a way back', async () => {
    const undoSend = vi.fn(() => draft({ id: 'f1' }))
    core({ 'mail:undoSend': undoSend })
    show([
      out({ id: 'late', error: 'mail-sent-already', undoMs: 0 }),
      out({ id: 'going', state: 'sending' }),
      out({ id: 'sent', state: 'sent' }),
      out({ id: 'f1', state: 'failed', error: 'mail-rejected', message: '550 no such user' }),
      out({ id: 'f2', state: 'failed', error: 'mail-new', message: 'Something new' }),
      out({ id: 'f3', state: 'failed' })
    ])
    const toast = (i: number) => within(screen.getAllByRole('status')[i])
    expect(toast(0).getByText('Too late — the message is already on its way.')).toBeInTheDocument()
    expect(toast(0).queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(toast(1).getByText('Sending…')).toBeInTheDocument()
    expect(toast(1).queryByRole('button')).toBeNull()
    expect(toast(2).getByText('Sent')).toBeInTheDocument()
    expect(toast(3).getByText('The server refused a recipient or the message.')).toBeInTheDocument()
    expect(toast(3).getByText('(550 no such user)')).toBeInTheDocument()
    expect(toast(4).getByText('Something new')).toBeInTheDocument()
    expect(toast(4).queryByText('(Something new)')).toBeNull()
    expect(toast(5).getByText('Not sent')).toBeInTheDocument()

    await later(3000)
    expect(useMail.getState().outgoing.map((o) => o.id)).toEqual(['late', 'going', 'f1', 'f2', 'f3'])
    fireEvent.click(within(screen.getAllByRole('status')[0]).getByRole('button', { name: 'Dismiss' }))
    expect(useMail.getState().outgoing.map((o) => o.id)).toEqual(['going', 'f1', 'f2', 'f3'])
    fireEvent.click(within(screen.getAllByRole('status')[1]).getByRole('button', { name: 'Open' }))
    await settle()
    expect(undoSend).toHaveBeenCalledWith({ id: 'f1' })
    expect(useMail.getState().compose).toMatchObject({ id: 'f1' })
    expect(useMail.getState().outgoing.map((o) => o.id)).toEqual(['going', 'f2', 'f3'])
  })
})
