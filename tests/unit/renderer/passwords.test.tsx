import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fail, installBridge, installRemote, settle } from './bridge'
import { setTransport } from '@shared/ipc/client'
import type { PasswordCode, PasswordEntry, PasswordStatus, PasswordSummary } from '@shared/types/passwords'
import { PasswordsView } from '@/features/passwords/components/PasswordsView'
import { LoginBar, SaveBar } from '@/features/passwords/components/PasswordBars'
import { usePasswords } from '@/features/passwords/store'

const OPEN: PasswordStatus = { available: true, locked: false, touchId: true, count: 2 }
const LOCKED: PasswordStatus = { ...OPEN, locked: true }
const now = Date.now()

const entry = (over: Partial<PasswordEntry> & { id: string; title: string }): PasswordEntry => ({
  urls: [],
  username: '',
  password: 'pw',
  notes: '',
  created: now,
  updated: now,
  ...over
})
const ENTRIES: PasswordEntry[] = [
  entry({ id: 'gh', title: 'GitHub', urls: ['https://github.com'], username: 'robin', password: 'kozdyj-3Hupxy-ribvih', otp: 'KEY', notes: 'work account' }),
  entry({ id: 'mail', title: 'Mail', urls: ['https://mail.example.com'], username: 'me@example.com', password: 'secret' }),
  entry({ id: 'old', title: '', deleted: now - 86_400_000 })
]
const summary = (e: PasswordEntry, over: Partial<PasswordSummary> = {}): PasswordSummary => ({
  id: e.id,
  title: e.title,
  urls: e.urls,
  username: e.username,
  hasOtp: !!e.otp,
  weak: e.id === 'mail',
  reused: e.id !== 'old',
  updated: e.updated,
  ...(e.deleted ? { deleted: e.deleted } : {}),
  ...over
})
const CODES: PasswordCode[] = [{ id: 'gh', code: '123456', period: 30, expires: now + 20_000 }]

/** A password manager behind the bridge: open, three logins, every call recorded. */
function manager(over: Record<string, (payload: never) => unknown> = {}) {
  const routes = {
    'passwords:status': () => OPEN,
    'passwords:list': vi.fn(() => ENTRIES.map((e) => summary(e))),
    'passwords:get': vi.fn(({ id }: { id: string }) => ENTRIES.find((e) => e.id === id)),
    'passwords:codes': vi.fn(() => CODES),
    'passwords:save': vi.fn((input: { id?: string }) => ({ ...ENTRIES[0], ...input, id: input.id ?? 'new' })),
    'passwords:remove': vi.fn(),
    'passwords:restore': vi.fn(),
    'passwords:purge': vi.fn(),
    'passwords:lock': vi.fn(() => LOCKED),
    'passwords:import': vi.fn(() => ({ added: 1, updated: 2, skipped: 0 })),
    'passwords:export': vi.fn(() => 'Title,URL\n'),
    ...over
  }
  return { bridge: installBridge(routes), routes }
}

const row = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) })
const section = (name: string) => within(screen.getByRole('navigation')).getByRole('button', { name: new RegExp(`^${name}`) })

beforeEach(() => usePasswords.setState({ status: null, prompts: { logins: [], offers: [] } }))
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  delete (window as { mindeck?: unknown }).mindeck
  setTransport(null)
})

describe('PasswordsView', () => {
  it('stays on the desktop: a phone or a web window sees why, a core without a keychain too', async () => {
    installRemote()
    const { unmount } = render(<PasswordsView />)
    expect(screen.getByText('Passwords stay on this Mac')).toBeInTheDocument()
    unmount()
    setTransport(null)
    installBridge({ 'passwords:status': () => ({ available: false, locked: true, touchId: false, count: 0 }) })
    render(<PasswordsView />)
    await act(settle)
    expect(screen.getByText('Passwords stay on this Mac')).toBeInTheDocument()
  })

  it('opens with Touch ID — says what went wrong, and offers the Mac’s password instead', async () => {
    let answer: () => unknown = () => fail('Touch ID did not confirm it', 'passwords-denied')
    const unlock = vi.fn((_: { password?: string }) => answer())
    installBridge({ 'passwords:status': () => LOCKED, 'passwords:unlock': unlock, 'passwords:list': () => fail('locked again', 'passwords-locked') })
    render(<PasswordsView />)
    await act(settle)
    expect(screen.getByText('Passwords are locked')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Unlock with Touch ID' }))
    await act(settle)
    expect(unlock).toHaveBeenLastCalledWith({})
    expect(screen.getByRole('alert')).toHaveTextContent('Not confirmed — try again.')
    // Touch ID went away (the lid closed): the Mac's password
    answer = () => fail('no sensor', 'passwords-touch-id')
    fireEvent.click(screen.getByRole('button', { name: 'Unlock with Touch ID' }))
    await act(settle)
    expect(screen.getByLabelText('Mac password')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Unlock' })).toBeDisabled()
    answer = () => fail('The keychain is busy')
    fireEvent.change(screen.getByLabelText('Mac password'), { target: { value: 'mac-pw' } })
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }))
    await act(settle)
    expect(unlock).toHaveBeenLastCalledWith({ password: 'mac-pw' })
    expect(screen.getByRole('alert')).toHaveTextContent('The keychain is busy') // the core's own words
    expect(screen.getByLabelText('Mac password')).toHaveValue('')
    answer = () => OPEN
    fireEvent.change(screen.getByLabelText('Mac password'), { target: { value: 'mac-pw' } })
    fireEvent.submit(screen.getByLabelText('Mac password'))
    await act(settle)
    expect(screen.getByText('No passwords yet')).toBeInTheDocument()
  })

  it('without Touch ID asks for the Mac’s password at once; with it, on request', async () => {
    installBridge({ 'passwords:status': () => ({ ...LOCKED, touchId: false }) })
    const { unmount } = render(<PasswordsView />)
    await act(settle)
    expect(screen.queryByRole('button', { name: 'Unlock with Touch ID' })).toBeNull()
    expect(screen.getByLabelText('Mac password')).toBeInTheDocument()
    unmount()
    usePasswords.setState({ status: LOCKED })
    render(<PasswordsView />)
    fireEvent.click(screen.getByRole('button', { name: 'Use the Mac’s password' }))
    expect(screen.getByLabelText('Mac password')).toBeInTheDocument()
  })

  it('lists the logins by category — counts, search, the security check, codes — and shows one in detail', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const { bridge, routes } = manager()
    render(<PasswordsView />)
    await act(settle)
    expect(section('All')).toHaveTextContent('2')
    expect(section('Codes')).toHaveTextContent('1')
    expect(section('Security')).toHaveTextContent('2')
    expect(section('Recently Deleted')).toHaveTextContent('1')
    expect(screen.getByText('Choose a password')).toBeInTheDocument()

    fireEvent.click(row('GitHub'))
    await act(settle)
    expect(screen.getByRole('heading', { name: 'GitHub' })).toBeInTheDocument()
    expect(screen.getByText('••••••••••••')).toBeInTheDocument() // hidden until asked
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(screen.getByText('kozdyj-3Hupxy-ribvih')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }))
    expect(screen.getByText('123456')).toBeInTheDocument()
    expect(screen.getByText('20 s')).toBeInTheDocument()
    expect(screen.getByText('https://github.com')).toBeInTheDocument()
    expect(screen.getByText('work account')).toBeInTheDocument()
    expect(screen.getByText('Reused password')).toBeInTheDocument()
    expect(screen.queryByText('Weak password')).toBeNull()
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    fireEvent.click(screen.getAllByRole('button', { name: 'Copy' })[0])
    expect(writeText).toHaveBeenCalledWith('robin')
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1500))
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull()
    vi.useRealTimers()

    fireEvent.click(row('Mail'))
    await act(settle)
    expect(screen.getByText('Weak password')).toBeInTheDocument()
    expect(screen.queryByText('Verification code')).toBeNull()

    fireEvent.click(section('Codes'))
    expect(row('GitHub')).toHaveTextContent('123456')
    expect(screen.queryByRole('button', { name: /^Mail/ })).toBeNull()
    expect(screen.getByText('Choose a password')).toBeInTheDocument() // Mail is not among them
    fireEvent.click(section('Security'))
    expect(row('Mail')).toBeInTheDocument()
    fireEvent.click(section('All'))
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'EXAMPLE' } })
    expect(screen.queryByRole('button', { name: /^GitHub/ })).toBeNull()
    expect(row('Mail')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'nothing like it' } })
    expect(screen.getByText('No results')).toBeInTheDocument()

    // a change elsewhere (the browser's "save"): the list follows
    routes['passwords:list'].mockClear()
    act(() => bridge.emit('passwords:changed', { ...OPEN, count: 3 }))
    await act(settle)
    expect(routes['passwords:list']).toHaveBeenCalled()
  })

  it('“Recently deleted”: restored, or deleted for good — and what failed is said', async () => {
    const { routes } = manager({ 'passwords:purge': vi.fn(() => fail('Only a deleted login can be removed for good', 'passwords-not-deleted')) })
    render(<PasswordsView />)
    await act(settle)
    fireEvent.click(section('Recently Deleted'))
    fireEvent.click(within(screen.getByRole('list')).getByRole('button')) // no title, no user name
    await act(settle)
    expect(screen.getByText(/^Deleted /)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.queryByText('Reused password')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await act(settle)
    expect(routes['passwords:restore']).toHaveBeenCalledWith({ id: 'old' })
    fireEvent.click(screen.getByRole('button', { name: 'Delete now' }))
    await act(settle)
    expect(screen.getByText('Only a deleted login can be removed for good')).toBeInTheDocument()
  })

  it('says what each empty category is for', async () => {
    manager({ 'passwords:list': vi.fn(() => []), 'passwords:status': () => ({ ...OPEN, count: 0 }) })
    render(<PasswordsView />)
    await act(settle)
    expect(screen.getByText('No passwords yet')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Export/ })).toBeDisabled()
    fireEvent.click(section('Codes'))
    expect(screen.getByText('No verification codes')).toBeInTheDocument()
    fireEvent.click(section('Security'))
    expect(screen.getByText('No security recommendations')).toBeInTheDocument()
    fireEvent.click(section('Recently Deleted'))
    expect(screen.getByText('Deleted passwords stay here for 30 days.')).toBeInTheDocument()
  })

  it('edits a login — a strong password at hand — adds one, deletes one, and says what failed', async () => {
    const { routes } = manager()
    render(<PasswordsView />)
    await act(settle)
    fireEvent.click(row('GitHub'))
    await act(settle)
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password') // a saved one stays hidden
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text')
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'GitHub (work)' } })
    fireEvent.change(screen.getByLabelText('Websites'), { target: { value: 'https://github.com\n\n https://gist.github.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await act(settle)
    expect(routes['passwords:save']).toHaveBeenLastCalledWith({
      id: 'gh',
      title: 'GitHub (work)',
      urls: ['https://github.com', ' https://gist.github.com'],
      username: 'robin',
      password: 'kozdyj-3Hupxy-ribvih',
      notes: 'work account',
      otp: 'KEY'
    })
    expect(screen.queryByLabelText('Title')).toBeNull()

    // a key that can't be read; then the key taken out
    routes['passwords:save'].mockImplementationOnce(() => fail('That is no verification-code setup key', 'passwords-otp'))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Setup key'), { target: { value: 'not a key!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await act(settle)
    expect(screen.getByRole('alert')).toHaveTextContent('That setup key can’t be read.')
    fireEvent.change(screen.getByLabelText('Setup key'), { target: { value: ' ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await act(settle)
    expect(routes['passwords:save'].mock.calls.at(-1)![0]).not.toHaveProperty('otp')

    // delete: into "Recently deleted"; a failed one says so
    routes['passwords:remove'].mockImplementationOnce(() => fail('disk full'))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await act(settle)
    expect(screen.getByRole('alert')).toHaveTextContent('disk full')
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await act(settle)
    expect(routes['passwords:remove']).toHaveBeenLastCalledWith({ id: 'gh' })
    expect(screen.queryByLabelText('Title')).toBeNull()

    // a new one: a strong password, shown; cancel leaves it
    fireEvent.click(screen.getByRole('button', { name: 'New password' }))
    expect(screen.getByRole('heading', { name: 'New Password' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Strong password/ }))
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toMatch(/^[\w]{6}-[\w]{6}-[\w]{6}$/)
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'New password' }))
    fireEvent.change(screen.getByLabelText('User name'), { target: { value: 'someone' } })
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'n' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await act(settle)
    expect(routes['passwords:save']).toHaveBeenLastCalledWith({ title: '', urls: [], username: 'someone', password: '', notes: 'n' })
  })

  it('imports a password export, exports with a warning, and locks', async () => {
    const { routes } = manager()
    const created = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
    Object.assign(URL, { revokeObjectURL: vi.fn() })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    render(<PasswordsView />)
    await act(settle)
    const input = screen.getByTestId('passwords-import') as HTMLInputElement
    const pick = vi.spyOn(input, 'click')
    fireEvent.click(screen.getByRole('button', { name: /Import/ }))
    expect(pick).toHaveBeenCalled()
    // (jsdom's File has no text(); Chromium's has)
    const csv = (text: string) => Object.assign(new File([text], 'Passwords.csv'), { text: async () => text })
    fireEvent.change(input, { target: { files: [csv('Title,URL')] } })
    await act(settle)
    expect(routes['passwords:import']).toHaveBeenCalledWith({ csv: 'Title,URL' })
    expect(screen.getByText('Imported: 1 new, 2 updated.')).toBeInTheDocument()
    fireEvent.change(input, { target: { files: [] } }) // nothing picked
    routes['passwords:import'].mockImplementationOnce(() => fail('That is not a password export'))
    fireEvent.change(input, { target: { files: [csv('x')] } })
    await act(settle)
    expect(screen.getByText('That is not a password export')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Export/ }))
    await act(settle)
    expect(created).toHaveBeenCalled()
    expect(click).toHaveBeenCalled()
    expect(screen.getByText(/holds every password in plain text/)).toBeInTheDocument()
    routes['passwords:export'].mockImplementationOnce(() => fail('locked', 'passwords-unreadable'))
    fireEvent.click(screen.getByRole('button', { name: /Export/ }))
    await act(settle)
    expect(screen.getByText('The passwords file can’t be opened with this Mac’s keychain.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Lock' }))
    await act(settle)
    expect(screen.getByText('Passwords are locked')).toBeInTheDocument()
  })

  it('lists the phones set up for the passwords, and takes a phone’s access back', async () => {
    const forget = vi.fn()
    manager({ 'passwords:devices': () => [{ id: 'p1', name: 'iPhone', added: now }], 'passwords:forgetDevice': forget })
    render(<PasswordsView />)
    await act(settle)
    expect(screen.getByText('On phones')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Take iPhone’s access back' }))
    await act(settle)
    expect(forget).toHaveBeenCalledWith({ id: 'p1' })
    expect(screen.queryByText('iPhone')).not.toBeInTheDocument()
    expect(screen.queryByText('On phones')).not.toBeInTheDocument()
    cleanup()
    manager({ 'passwords:devices': () => [{ id: 'p1', name: 'iPhone', added: now }], 'passwords:forgetDevice': () => fail('The passwords are locked', 'passwords-locked') })
    render(<PasswordsView />)
    await act(settle)
    fireEvent.click(screen.getByRole('button', { name: 'Take iPhone’s access back' }))
    await act(settle)
    expect(screen.getByText('iPhone')).toBeInTheDocument()
    // A list that can't be had (locked meanwhile): no phones shown.
    cleanup()
    manager({ 'passwords:devices': () => fail('The passwords are locked', 'passwords-locked') })
    render(<PasswordsView />)
    await act(settle)
    expect(screen.queryByText('On phones')).not.toBeInTheDocument()
  })

  it('fetches the codes again as they run out, the seconds ticking; none while no login has a key', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { bridge, routes } = manager({ 'passwords:codes': vi.fn(() => [{ id: 'gh', code: '111111', period: 30, expires: Date.now() + 10 }]) })
    const { unmount } = render(<PasswordsView />)
    await act(settle)
    fireEvent.click(section('Codes'))
    expect(row('GitHub')).toHaveTextContent('111111')
    act(() => vi.advanceTimersByTime(1000)) // the seconds tick
    // run out: fetched again (here it fails — locked meanwhile: no next fetch)
    routes['passwords:codes'].mockImplementation(() => fail('locked', 'passwords-locked'))
    await act(() => new Promise((r) => setTimeout(r, 300)))
    expect(routes['passwords:codes']).toHaveBeenCalledTimes(2)
    // a key that can't be read any more: no code, and no next fetch
    routes['passwords:codes'].mockImplementation(() => [])
    act(() => bridge.emit('passwords:changed', { ...OPEN }))
    await act(settle)
    expect(row('GitHub')).not.toHaveTextContent('111111')
    unmount()
    // no setup key anywhere: no codes asked for
    routes['passwords:codes'].mockClear()
    routes['passwords:list'].mockImplementation(() => ENTRIES.slice(1).map((e) => summary(e)))
    render(<PasswordsView />)
    await act(settle)
    expect(routes['passwords:codes']).not.toHaveBeenCalled()
  })
})

describe('the browser’s password bars', () => {
  const login = { tabId: 't1', site: 'github.com', accounts: [{ id: 'a1', username: 'robin' }] }

  it('fills a saved login — choosing the account — and asks for the Mac’s password when locked without Touch ID', async () => {
    let fill: () => unknown = () => undefined
    const routes = { 'passwords:fill': vi.fn((_: unknown) => fill()), 'passwords:unlock': vi.fn((_: unknown) => OPEN), 'passwords:dismiss': vi.fn(() => fail('gone')) }
    installBridge(routes)
    const { rerender } = render(<LoginBar tabId="t1" />)
    expect(screen.queryByRole('region')).toBeNull()
    act(() => usePasswords.setState({ prompts: { logins: [login], offers: [] } }))
    expect(screen.getByRole('region', { name: 'Sign in to github.com with a saved password?' })).toHaveTextContent('robin')
    fireEvent.click(screen.getByRole('button', { name: 'Fill' }))
    await act(settle)
    expect(routes['passwords:fill']).toHaveBeenLastCalledWith({ tabId: 't1', id: 'a1' })

    act(() => usePasswords.setState({ prompts: { logins: [{ ...login, accounts: [...login.accounts, { id: 'a2', username: 'work' }] }], offers: [] } }))
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: 'a2' } })
    fill = () => fail('locked', 'passwords-locked')
    fireEvent.click(screen.getByRole('button', { name: 'Fill' }))
    await act(settle)
    expect(screen.getByRole('button', { name: 'Fill' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Mac password'), { target: { value: 'wrong' } })
    routes['passwords:unlock'].mockImplementationOnce(() => fail('nope', 'passwords-denied'))
    fireEvent.click(screen.getByRole('button', { name: 'Fill' }))
    await act(settle)
    expect(screen.getByRole('region')).toHaveTextContent('Not confirmed — try again.')
    expect(screen.getByLabelText('Mac password')).toHaveValue('')
    fill = () => undefined
    fireEvent.change(screen.getByLabelText('Mac password'), { target: { value: 'mac-pw' } })
    fireEvent.click(screen.getByRole('button', { name: 'Fill' }))
    await act(settle)
    expect(routes['passwords:unlock']).toHaveBeenLastCalledWith({ password: 'mac-pw' })
    expect(routes['passwords:fill']).toHaveBeenLastCalledWith({ tabId: 't1', id: 'a2' })
    expect(screen.queryByLabelText('Mac password')).toBeNull()

    fill = () => fail('no form', 'passwords-no-form')
    fireEvent.click(screen.getByRole('button', { name: 'Fill' }))
    await act(settle)
    expect(screen.getByRole('region')).toHaveTextContent('The page has no login form right now.')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await act(settle)
    expect(routes['passwords:dismiss']).toHaveBeenCalledWith({ tabId: 't1' })
    rerender(<LoginBar tabId="t2" />)
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('offers to save a new login or update a changed one: save, not now, never', async () => {
    const answer = vi.fn((_: unknown) => undefined)
    installBridge({ 'passwords:answer': answer })
    const offer = { id: 'o1', tabId: 't1', site: 'github.com', username: 'robin', update: false }
    render(<SaveBar tabId="t1" />)
    expect(screen.queryByRole('region')).toBeNull()
    act(() => usePasswords.setState({ prompts: { logins: [], offers: [offer] } }))
    expect(screen.getByRole('region', { name: 'Save password for github.com?' })).toHaveTextContent('robin')
    for (const [button, said] of [
      ['Never for this website', 'never'],
      ['Not now', 'dismiss'],
      ['Save', 'save']
    ]) {
      fireEvent.click(screen.getByRole('button', { name: button }))
      await act(settle)
      expect(answer).toHaveBeenLastCalledWith({ id: 'o1', answer: said })
    }
    answer.mockImplementationOnce(() => fail('The passwords file can’t be read', 'passwords-unreadable'))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await act(settle)
    expect(screen.getByRole('region')).toHaveTextContent('can’t be opened with this Mac’s keychain')
    act(() => usePasswords.setState({ prompts: { logins: [], offers: [{ ...offer, username: '', update: true }] } }))
    expect(screen.getByRole('region', { name: 'Update the saved password for github.com?' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Never for this website' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    await act(settle)
    expect(screen.getByRole('region')).toHaveTextContent('Update the saved password for github.com?')
  })

  it('follows the core: the status and the bars as they change — nothing off the desktop', async () => {
    installRemote()
    usePasswords.getState().connect()()
    expect(usePasswords.getState().status).toBeNull()
    setTransport(null)
    const bridge = installBridge({ 'passwords:status': () => fail('down'), 'passwords:prompts': () => fail('down') })
    const off = usePasswords.getState().connect()
    await act(settle)
    expect(usePasswords.getState().status).toBeNull()
    bridge.emit('passwords:changed', OPEN)
    bridge.emit('passwords:prompts', { logins: [login], offers: [] })
    expect(usePasswords.getState()).toMatchObject({ status: OPEN, prompts: { logins: [login] } })
    off()
    expect(bridge.listenerCount('passwords:changed')).toBe(0)
  })
})
