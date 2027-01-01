import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fail, installBridge, settle } from './bridge'
import type { MailDiscovery } from '@shared/types/mail'
import { AccountSetup, ProviderHint } from '@/features/mail/components/AccountSetup'
import { useMail } from '@/features/mail/store'
import { useBrowser } from '@/features/browser/store'
import { account, inboxOf } from './mailFixtures'

const initial = useMail.getState()
let show: ReturnType<typeof vi.fn>
beforeEach(() => {
  useMail.setState(initial, true)
  show = vi.fn(async () => {})
  useBrowser.setState({ show } as never)
})
afterEach(() => vi.restoreAllMocks())

type Routes = Record<string, (payload: never) => unknown>

const GMAIL: MailDiscovery = {
  email: 'test.user@gmail.com',
  username: 'test.user@gmail.com',
  imap: { host: 'imap.gmail.com', port: 993, security: 'tls' },
  smtp: { host: 'smtp.gmail.com', port: 465, security: 'tls' },
  source: 'known',
  provider: 'gmail',
  providerName: 'Gmail',
  hint: 'gmail-app-password',
  help: 'https://myaccount.google.com/apppasswords'
}

function core(over: Routes = {}) {
  const routes = {
    'mail:discover': vi.fn(() => GMAIL),
    'mail:addAccount': vi.fn(() => account({ id: 'new' })),
    'mail:updateAccount': vi.fn((_: Record<string, unknown>) => account({ id: 'a' })),
    'mail:removeAccount': vi.fn(),
    'mail:accounts': vi.fn(() => [account({ id: 'a' })]),
    'mail:folders': vi.fn(() => [inboxOf('a')]),
    'mail:list': vi.fn(() => ({ items: [], more: false })),
    ...over
  }
  return { bridge: installBridge(routes), routes }
}

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const type = (label: string, value: string) => fireEvent.change(input(label), { target: { value } })
const submit = () => screen.getByRole('button', { name: /Continue|Sign in|Save|Looking|Signing/ })

describe('ProviderHint', () => {
  it('says what the provider needs, its page in Mindeck’s browser', () => {
    const { rerender } = render(<ProviderHint hint="webde-imap" />)
    expect(screen.getByText(/First allow IMAP in WEB.DE/)).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
    rerender(<ProviderHint hint="gmail-app-password" help="https://myaccount.google.com/apppasswords" />)
    fireEvent.click(screen.getByRole('button', { name: /Open the provider’s page/ }))
    expect(show).toHaveBeenCalledWith('https://myaccount.google.com/apppasswords')
  })
})

describe('AccountSetup', () => {
  it('adds an account: the address, the servers found, what Gmail needs, then the password', async () => {
    const { routes } = core()
    const done = vi.fn()
    render(<AccountSetup onDone={done} />)
    expect(screen.getByRole('heading', { name: 'Add a mail account' })).toBeInTheDocument()
    expect(submit()).toBeDisabled() // no address yet
    expect(screen.getByText(/goes only to your mail provider/)).toBeInTheDocument()
    type('Email address', ' test.user@gmail.com ')
    expect(submit()).toHaveTextContent('Continue')
    fireEvent.click(submit())
    expect(submit()).toHaveTextContent('Looking for the servers…')
    await settle()
    expect(routes['mail:discover']).toHaveBeenCalledWith({ email: 'test.user@gmail.com' })
    expect(screen.getByText('Known provider · Gmail')).toBeInTheDocument()
    expect(screen.getByText(/Gmail needs an app password/)).toBeInTheDocument()
    expect(submit()).toHaveTextContent('Sign in')
    expect(submit()).toBeDisabled() // no password yet
    // Found: the servers stay out of sight until asked for.
    expect(screen.queryByLabelText('Incoming (IMAP) Server')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Enter servers yourself' }))
    expect(input('Incoming (IMAP) Server').value).toBe('imap.gmail.com')
    expect(input('Outgoing (SMTP) Port').value).toBe('465')

    type('Password', 'abcd efgh ijkl mnop')
    type('Your name', '  ')
    fireEvent.click(submit())
    expect(submit()).toHaveTextContent('Signing in…')
    await settle()
    expect(routes['mail:addAccount']).toHaveBeenCalledWith({
      email: 'test.user@gmail.com',
      password: 'abcd efgh ijkl mnop',
      name: undefined,
      imap: GMAIL.imap,
      smtp: GMAIL.smtp,
      username: 'test.user@gmail.com'
    })
    expect(routes['mail:accounts']).toHaveBeenCalled()
    expect(done).toHaveBeenCalled()
  })

  it('Google and Microsoft: signed in on their own page — no password asked for; it can be cancelled, or an app password used', async () => {
    let answer!: { ok: () => void; fail: (code: string) => void }
    const signIn = vi.fn(() => new Promise((resolve, reject) => (answer = { ok: () => resolve(account({ id: 'g' })), fail: (code) => reject(Object.assign(new Error(code), { code })) })))
    const cancel = vi.fn()
    const { routes } = core({ 'mail:discover': vi.fn(() => ({ ...GMAIL, oauth: 'google' })), 'mail:signIn': signIn, 'mail:cancelSignIn': cancel })
    const done = vi.fn()
    const view = render(<AccountSetup onDone={done} />)
    type('Email address', 'test.user@gmail.com')
    fireEvent.click(submit())
    await settle()
    expect(screen.queryByLabelText('Password')).toBeNull()
    expect(screen.queryByText(/Gmail needs an app password/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Enter servers yourself' })).toBeNull()
    expect(screen.getByText(/You type your password only at Google/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }))
    expect(signIn).toHaveBeenCalledWith({ provider: 'google', email: 'test.user@gmail.com' })
    expect(screen.getByRole('status')).toHaveTextContent('Sign in to Google in your browser')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel sign-in' }))
    expect(cancel).toHaveBeenCalledTimes(1)
    await act(async () => answer.fail('mail-signin-cancelled'))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()

    type('Your name', ' Test ')
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }))
    expect(signIn).toHaveBeenLastCalledWith({ provider: 'google', email: 'test.user@gmail.com', name: 'Test' })
    await act(async () => answer.fail('mail-timeout'))
    expect(screen.getByRole('alert')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }))
    await act(async () => answer.ok())
    await settle()
    expect(routes['mail:accounts']).toHaveBeenCalled()
    expect(done).toHaveBeenCalledTimes(1)
    view.unmount()
    expect(cancel).toHaveBeenCalledTimes(1)

    // Left while the browser is open: nobody waits any more — also when the core is gone.
    cancel.mockImplementationOnce(() => fail('gone'))
    const left = render(<AccountSetup onDone={done} />)
    type('Email address', 'test.user@gmail.com')
    fireEvent.click(submit())
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }))
    left.unmount()
    await settle()
    expect(cancel).toHaveBeenCalledTimes(2)

    // Rather an app password: the form as it was.
    render(<AccountSetup onDone={done} />)
    type('Email address', 'test.user@gmail.com')
    fireEvent.click(submit())
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Use an app password instead' }))
    expect(input('Password')).toBeInTheDocument()
    expect(screen.getByText(/Gmail needs an app password/)).toBeInTheDocument()
  })

  it('an account signed in with Microsoft: signs in again, its name still changes', async () => {
    const signIn = vi.fn(() => account({ id: 'a' }))
    const cancel = vi.fn(() => fail('gone'))
    const { routes } = core({ 'mail:signIn': signIn, 'mail:cancelSignIn': cancel })
    const mine = account({ id: 'a', email: 'max@outlook.com', name: 'Max', oauth: 'microsoft' })
    render(<AccountSetup account={mine} onDone={vi.fn()} />)
    expect(screen.queryByLabelText('Password')).toBeNull()
    expect(screen.queryByLabelText('Incoming (IMAP) Server')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Microsoft' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel sign-in' }))
    await settle()
    expect(signIn).toHaveBeenCalledWith({ provider: 'microsoft', email: 'max@outlook.com', name: 'Max', accountId: 'a' })
    cleanup()
    render(<AccountSetup account={mine} onDone={vi.fn()} />)
    type('Your name', 'Maxi')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await settle()
    expect(routes['mail:updateAccount']).toHaveBeenCalledWith({ id: 'a', name: 'Maxi' })
  })

  it('servers not found: entered by hand — and what is not complete is not sent', async () => {
    const { routes } = core({ 'mail:discover': vi.fn(() => ({ email: 'me@own.example', username: 'me@own.example', source: 'none' })) })
    render(<AccountSetup onDone={vi.fn()} />)
    type('Email address', 'me@own.example')
    fireEvent.submit(submit().closest('form')!)
    await settle()
    expect(screen.getByText('Not found — enter the servers')).toBeInTheDocument()
    expect(input('Incoming (IMAP) Server').value).toBe('')
    expect(input('Incoming (IMAP) Port').value).toBe('993')
    expect(input('Outgoing (SMTP) Port').value).toBe('587')
    expect(screen.queryByRole('button', { name: 'Enter servers yourself' })).toBeNull()
    type('Password', 'geheim')
    expect(submit()).toBeDisabled()
    // Enter pressed anyway: nothing sent while a server is missing.
    fireEvent.submit(submit().closest('form')!)
    expect(routes['mail:addAccount']).not.toHaveBeenCalled()

    type('Incoming (IMAP) Server', ' mail.own.example ')
    type('Incoming (IMAP) Port', '99x3')
    expect(input('Incoming (IMAP) Port').value).toBe('993')
    type('Outgoing (SMTP) Server', 'mail.own.example')
    type('Outgoing (SMTP) Port', 'abc')
    expect(input('Outgoing (SMTP) Port').value).toBe('') // no port
    expect(submit()).toBeDisabled()
    type('Outgoing (SMTP) Port', '465')
    fireEvent.change(screen.getByLabelText('Outgoing (SMTP) SSL/TLS'), { target: { value: 'tls' } })
    fireEvent.change(screen.getByLabelText('Incoming (IMAP) SSL/TLS'), { target: { value: 'starttls' } })
    type('User name', '  ')
    type('Your name', ' Test Person ')
    // Without the password: nothing either.
    type('Password', '')
    fireEvent.submit(submit().closest('form')!)
    expect(routes['mail:addAccount']).not.toHaveBeenCalled()
    type('Password', 'geheim')

    // Refused: why, and it can be tried again.
    routes['mail:addAccount'].mockImplementationOnce(() => fail('auth', 'mail-auth'))
    fireEvent.click(submit())
    await settle()
    expect(screen.getByRole('alert')).toHaveTextContent('Sign-in refused: check the user name and password.')
    expect(submit()).toHaveTextContent('Sign in')
    fireEvent.click(submit())
    await settle()
    expect(routes['mail:addAccount']).toHaveBeenLastCalledWith({
      email: 'me@own.example',
      password: 'geheim',
      name: 'Test Person',
      imap: { host: 'mail.own.example', port: 993, security: 'starttls' },
      smtp: { host: 'mail.own.example', port: 465, security: 'tls' },
      username: undefined
    })
  })

  it('finds only the incoming server: the outgoing one by hand; a changed address looks again; a failed search says why', async () => {
    let answer!: (d: MailDiscovery) => void
    const { routes } = core({ 'mail:discover': vi.fn(() => new Promise((r) => (answer = r))) })
    render(<AccountSetup onDone={vi.fn()} />)
    type('Email address', 'me@half.example')
    fireEvent.click(submit())
    // Enter again while it looks: once.
    fireEvent.submit(submit().closest('form')!)
    expect(routes['mail:discover']).toHaveBeenCalledTimes(1)
    await act(async () => answer({ email: 'me@half.example', username: 'me', imap: { host: 'imap.half.example', port: 993, security: 'tls' }, source: 'srv' }))
    expect(screen.getByText('From your domain’s DNS')).toBeInTheDocument()
    expect(input('Incoming (IMAP) Server').value).toBe('imap.half.example')
    expect(input('Outgoing (SMTP) Server').value).toBe('')
    expect(input('User name').value).toBe('me')

    // Another address: the servers found are forgotten — Continue looks again.
    type('Email address', 'me@other.example')
    expect(screen.queryByText('From your domain’s DNS')).toBeNull()
    expect(submit()).toHaveTextContent('Continue')
    routes['mail:discover'].mockImplementation(() => fail('offline', 'mail-unreachable'))
    fireEvent.click(submit())
    await settle()
    expect(screen.getByRole('alert')).toHaveTextContent('The server can’t be reached')
    expect(submit()).toHaveTextContent('Continue')
  })

  it('changes an account: its servers in sight, only what changed is sent — the password kept unless a new one is typed', async () => {
    const { routes } = core()
    const done = vi.fn()
    const a = account({ id: 'a', name: 'Test', hint: 'webde-imap', help: 'https://example.com/help' })
    render(<AccountSetup account={a} onDone={done} />)
    expect(screen.getByRole('heading', { name: 'Account settings' })).toBeInTheDocument()
    expect(input('Email address')).toBeDisabled()
    expect(input('Password').placeholder).toBe('Unchanged')
    expect(screen.getByText(/First allow IMAP in WEB.DE/)).toBeInTheDocument()
    expect(input('Incoming (IMAP) Server').value).toBe('imap.example.com')
    expect(submit()).toHaveTextContent('Save')
    expect(submit()).toBeEnabled() // no password needed

    // Saved, the form is done (it closes): each change below in a form of its own.
    const save = async (changes: [string, string][]) => {
      const view = render(<AccountSetup account={a} onDone={done} />)
      for (const [label, value] of changes) type(label, value)
      fireEvent.click(submit())
      await settle()
      view.unmount()
      return routes['mail:updateAccount'].mock.lastCall![0]
    }
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(done).toHaveBeenCalledTimes(1)
    cleanup()
    // Only the name: no new sign-in.
    expect(await save([['Your name', 'Neuer Name']])).toEqual({ id: 'a', name: 'Neuer Name' })
    // A new password, another IMAP port, the same user name (spaces around it): those two.
    expect(await save([['Your name', ''], ['Password', 'neu'], ['Incoming (IMAP) Port', '143'], ['User name', ` ${a.username} `]])).toEqual({ id: 'a', name: undefined, password: 'neu', imap: { ...a.imap, port: 143 } })
    // Another outgoing server and user name.
    expect(await save([['Outgoing (SMTP) Server', 'smtp2.example.com'], ['User name', 'other']])).toEqual({ id: 'a', name: 'Test', smtp: { ...a.smtp, host: 'smtp2.example.com' }, username: 'other' })
    // No user name: the one it has.
    expect(await save([['User name', '']])).toEqual({ id: 'a', name: 'Test' })
    // A signature (no new sign-in either).
    expect(await save([['Signature', 'Viele Grüße\nTest']])).toEqual({ id: 'a', name: 'Test', signature: 'Viele Grüße\nTest' })
    expect(done).toHaveBeenCalledTimes(6)
    // One it has: kept as it is, or taken away ('').
    const signed = { ...a, signature: 'Gruß' }
    const view = render(<AccountSetup account={signed} onDone={done} />)
    expect(input('Signature').value).toBe('Gruß')
    fireEvent.click(submit())
    await settle()
    expect(routes['mail:updateAccount'].mock.lastCall![0]).toEqual({ id: 'a', name: 'Test' })
    view.unmount()
    render(<AccountSetup account={signed} onDone={done} />)
    type('Signature', '')
    fireEvent.click(submit())
    await settle()
    expect(routes['mail:updateAccount'].mock.lastCall![0]).toEqual({ id: 'a', name: 'Test', signature: '' })
  })

  it('removes an account after asking — and says why when it can’t', async () => {
    const { routes } = core({ 'mail:removeAccount': vi.fn(() => fail('busy')) })
    const done = vi.fn()
    useMail.setState({ accounts: [account({ id: 'a' })] })
    render(<AccountSetup account={account({ id: 'a' })} onDone={done} />)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Remove account' }))
    const ask = screen.getByRole('alertdialog')
    expect(ask).toHaveTextContent('The mail on the server stays.')
    expect(screen.getAllByRole('button', { name: 'Remove account' })).toHaveLength(1) // the one in the question
    fireEvent.click(screen.getByRole('button', { name: 'Remove account' }))
    await settle()
    expect(screen.getByRole('alert')).toHaveTextContent('busy')
    expect(done).not.toHaveBeenCalled()

    routes['mail:removeAccount'].mockImplementation(() => undefined)
    routes['mail:accounts'].mockImplementation(() => [])
    fireEvent.click(screen.getByRole('button', { name: 'Remove account' }))
    await settle()
    expect(routes['mail:removeAccount']).toHaveBeenLastCalledWith({ id: 'a' })
    expect(useMail.getState().accounts).toEqual([])
    expect(done).toHaveBeenCalled()
  })
})
