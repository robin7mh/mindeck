import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { offlineDaysLeft, OFFLINE_WARN_DAYS, type CloudStatus } from '@shared/types/cloud'
import { cloudError, formatDuration, useCloud } from '@/features/cloud/store'
import { CloudNotice, SignInForm } from '@/features/cloud/components/CloudForms'
import { CloudScreen, LicenseGate } from '@/features/cloud/components/LicenseGate'
import { OfflineChip } from '@/features/cloud/components/OfflineChip'
import { TrialChip } from '@/features/cloud/components/TrialChip'
import { useWorkspace } from '@/features/workspace/store'
import { AccountView } from '@/features/account/components/AccountView'
import { SideNavigation } from '@/components/nav/SideNavigation'
import { useLocale } from '@/lib/i18n'
import { TERMS_VERSION } from '@/lib/legal'
import { fail, installBridge, OPEN_CLOUD, settle } from './bridge'

const status = (over: Partial<CloudStatus> = {}): CloudStatus => ({ ...(OPEN_CLOUD as CloudStatus), ...over })
const ACCOUNT = { email: 'robin@mindeck.test', name: 'Robin' }
const TRIAL = { plan: 'trial' as const, trialLimitSeconds: 25_200, trialUsedSeconds: 3_600, trialRemainingSeconds: 21_600 }
const LIFETIME = { ...TRIAL, plan: 'lifetime' as const }
const locked = (state: CloudStatus['state'], over: Partial<CloudStatus> = {}) =>
  status({ enforced: true, allowed: false, state, account: state === 'signed_out' ? null : ACCOUNT, ...over })

beforeEach(() => {
  act(() => useLocale.setState({ locale: 'en' }))
  useCloud.setState({ status: null, loadError: null, busy: false, message: null, checkoutUrl: null, waiver: null })
})

describe('helpers', () => {
  it('translates cloud errors by code', () => {
    expect(cloudError(Object.assign(new Error('raw'), { code: 'invalid_credentials' }))).toBe('Email or password is wrong.')
    expect(cloudError(Object.assign(new Error('raw text'), { code: 'something_new' }))).toBe('raw text')
    expect(cloudError(new Error('plain'))).toBe('plain')
  })

  it('warns about the offline certificate in its last 30 days only', () => {
    const now = Date.parse('2026-10-17T12:00:00Z')
    const at = (days: number) => ({ offlineUntil: new Date(now + days * 86_400_000).toISOString() })
    expect(OFFLINE_WARN_DAYS).toBe(30)
    expect(offlineDaysLeft({ offlineUntil: null }, now)).toBeNull()
    expect(offlineDaysLeft(at(200), now)).toBeNull()
    expect(offlineDaysLeft(at(30), now)).toBeNull()
    expect(offlineDaysLeft(at(29.5), now)).toBe(29)
    expect(offlineDaysLeft(at(12.2), now)).toBe(12)
    expect(offlineDaysLeft(at(0.5), now)).toBe(0)
    expect(offlineDaysLeft(at(-3), now)).toBe(0)
    expect(offlineDaysLeft({ offlineUntil: new Date(Date.now() + 5.5 * 86_400_000).toISOString() })).toBe(5) // the clock by default
  })

  it('formats trial time', () => {
    expect(formatDuration(6 * 3600 + 12 * 60 + 59)).toBe('6 h 12 min')
    expect(formatDuration(45 * 60)).toBe('45 min')
    expect(formatDuration(-5)).toBe('0 min')
  })
})

describe('cloud store', () => {
  it('loads the status, follows updates and unsubscribes', async () => {
    const bridge = installBridge({ 'cloud:status': () => locked('signed_out') })
    const off = useCloud.getState().connect()
    await settle()
    expect(useCloud.getState().status?.state).toBe('signed_out')
    act(() => bridge.emit('cloud:status', locked('trial_expired')))
    expect(useCloud.getState().status?.state).toBe('trial_expired')
    off()
    expect(bridge.listenerCount('cloud:status')).toBe(0)
  })

  it('remembers a failed load', async () => {
    installBridge({ 'cloud:status': () => fail('core gone') })
    await useCloud.getState().load()
    expect(useCloud.getState().loadError).toBe('core gone')
  })

  it('runs account actions with their payloads and results', async () => {
    const bridge = installBridge({
      'cloud:login': () => locked('checking'),
      'cloud:register': () => locked('email_unverified'),
      'cloud:logout': () => locked('signed_out'),
      'cloud:refresh': () => status({ state: 'active', account: ACCOUNT }),
      'cloud:checkout': () => ({ url: 'https://checkout.stripe.test/1' }),
      'cloud:waiver': () => fail('an older cloud: no words')
    })
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const s = useCloud.getState()

    expect(await s.login(' robin@mindeck.test ', 'pw')).toBe(true)
    expect(bridge.invoke).toHaveBeenLastCalledWith('cloud:login', { email: 'robin@mindeck.test', password: 'pw' })
    expect(useCloud.getState().status?.state).toBe('checking')

    act(() => useLocale.setState({ locale: 'de' }))
    // Signing up carries the consent to the terms the form showed (it can't be sent without the tick).
    const consent = { acceptTerms: true, termsVersion: TERMS_VERSION }
    await s.register('new@mindeck.test', 'long enough!', '  Robin ')
    expect(bridge.invoke).toHaveBeenLastCalledWith('cloud:register', { email: 'new@mindeck.test', password: 'long enough!', name: 'Robin', locale: 'de', ...consent })
    await s.register('new@mindeck.test', 'long enough!', '   ')
    expect(bridge.invoke).toHaveBeenLastCalledWith('cloud:register', { email: 'new@mindeck.test', password: 'long enough!', locale: 'de', ...consent })

    await s.forgot(' a@b.de ')
    expect(bridge.invoke).toHaveBeenLastCalledWith('cloud:forgotPassword', { email: 'a@b.de' })
    expect(useCloud.getState().message).toEqual({ kind: 'info', text: expect.stringContaining('Falls es ein Konto') })
    act(() => useLocale.setState({ locale: 'en' }))

    await s.resend()
    expect(useCloud.getState().message?.text).toContain('Sent.')
    await s.refresh()
    expect(useCloud.getState()).toMatchObject({ status: { state: 'active' }, message: null })
    await s.buy(true)
    expect(bridge.invoke).toHaveBeenLastCalledWith('cloud:checkout', { waiver: true })
    expect(open).toHaveBeenCalledWith('https://checkout.stripe.test/1', '_blank', 'noopener,noreferrer')
    await s.buy(false) // without the waiver: a purchase with 14 days to withdraw
    expect(bridge.invoke).toHaveBeenLastCalledWith('cloud:checkout', {})
    // The waiver's words: asked once, kept; a cloud that has none leaves the UI's copy.
    bridge.invoke.mockClear()
    await s.loadWaiver()
    expect(useCloud.getState().waiver).toBeNull()
    act(() => useCloud.setState({ waiver: { de: 'd', en: 'e' } }))
    await s.loadWaiver()
    expect(bridge.invoke).toHaveBeenCalledTimes(1)
    expect(useCloud.getState()).toMatchObject({ checkoutUrl: 'https://checkout.stripe.test/1', message: { kind: 'info' } })
    await s.logout()
    expect(useCloud.getState().status?.state).toBe('signed_out')
    s.clearMessage()
    expect(useCloud.getState().message).toBeNull()
  })

  it('shows what went wrong and stays usable', async () => {
    installBridge({ 'cloud:login': () => fail('nope', 'invalid_credentials') })
    expect(await useCloud.getState().login('a@b.de', 'x')).toBe(false)
    expect(useCloud.getState()).toMatchObject({ busy: false, message: { kind: 'error', text: 'Email or password is wrong.', code: 'invalid_credentials' } })
  })

  it('too many devices: says so in the UI language', async () => {
    installBridge({ 'cloud:login': () => fail('Signed in on 3 computers already', 'device_limit') })
    await useCloud.getState().login('a@b.de', 'x')
    expect(useCloud.getState().message).toMatchObject({ code: 'device_limit', text: expect.stringContaining('Remove one under Devices') })
    act(() => useLocale.setState({ locale: 'de' }))
    await useCloud.getState().login('a@b.de', 'x')
    expect(useCloud.getState().message!.text).toContain('Entferne eines unter „Geräte“')
  })
})

describe('CloudNotice', () => {
  it('shows the last message, else why the cloud signed the user out', () => {
    const { container, rerender } = render(<CloudNotice />)
    expect(container).toBeEmptyDOMElement()
    act(() => useCloud.setState({ status: locked('signed_out', { error: 'session_expired' }) }))
    rerender(<CloudNotice />)
    expect(screen.getByRole('alert')).toHaveTextContent('You were signed out')
    act(() => useCloud.setState({ status: locked('signed_out', { error: 'weird_code' }) }))
    expect(container).toBeEmptyDOMElement()
    act(() => useCloud.setState({ message: { kind: 'info', text: 'Sent.' } }))
    expect(screen.getByRole('status')).toHaveTextContent('Sent.')
    act(() => useCloud.setState({ message: { kind: 'error', text: 'Bad.' } }))
    expect(screen.getByRole('alert')).toHaveTextContent('Bad.')
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('device limit: links the website’s device list once the core knows where it is', () => {
    act(() => useCloud.setState({ status: locked('signed_out'), message: { kind: 'error', text: 'Too many.', code: 'device_limit' } }))
    const { rerender } = render(<CloudNotice />)
    expect(screen.getByRole('alert')).toHaveTextContent('Too many.')
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    act(() => useCloud.setState({ status: locked('signed_out', { webUrl: 'https://mindeck.test' }) }))
    rerender(<CloudNotice />)
    expect(screen.getByRole('link', { name: 'Manage devices' })).toHaveAttribute('href', 'https://mindeck.test/account')
  })
})

describe('SignInForm', () => {
  it('signs in, creates an account, or asks for a reset link', async () => {
    const bridge = installBridge({ 'cloud:login': () => locked('checking'), 'cloud:register': () => locked('email_unverified') })
    render(<SignInForm />)
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'robin@mindeck.test' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await settle()
    expect(bridge.invoke).toHaveBeenLastCalledWith('cloud:login', { email: 'robin@mindeck.test', password: 'pw' })

    act(() => useCloud.setState({ message: { kind: 'error', text: 'old' } }))
    fireEvent.click(screen.getByRole('button', { name: 'No account yet? Create one' }))
    expect(useCloud.getState().message).toBeNull()
    expect(screen.getByRole('form', { name: 'Create account' })).toBeInTheDocument()
    expect(screen.getByLabelText('Password')).toHaveAttribute('minLength', '10')
    fireEvent.change(screen.getByLabelText('Name (optional)'), { target: { value: 'Robin' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'long enough!' } })
    // The terms and privacy consent: required, never ticked for the user, its links to the website's pages.
    const consent = screen.getByRole('checkbox')
    expect(consent).toBeRequired()
    expect(consent).not.toBeChecked()
    expect(screen.getByRole('link', { name: 'terms' })).toHaveAttribute('href', 'https://mindeck.de/en/terms')
    expect(screen.getByRole('link', { name: 'privacy policy' })).toHaveAttribute('href', 'https://mindeck.de/en/privacy')
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
    fireEvent.submit(screen.getByRole('form', { name: 'Create account' })) // past the browser's own check, too
    await settle()
    expect(bridge.invoke).not.toHaveBeenCalledWith('cloud:register', expect.anything()) // not without the tick
    fireEvent.click(consent)
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
    await settle()
    expect(bridge.invoke).toHaveBeenLastCalledWith('cloud:register', expect.objectContaining({ name: 'Robin', password: 'long enough!', acceptTerms: true, termsVersion: TERMS_VERSION }))
    // German: the cloud's website, and the pages at its root.
    act(() => {
      useLocale.setState({ locale: 'de' })
      useCloud.setState({ status: locked('signed_out', { webUrl: 'https://staging.mindeck.test/' }) })
    })
    expect(screen.getByRole('link', { name: 'AGB' })).toHaveAttribute('href', 'https://staging.mindeck.test/terms')
    expect(screen.getByLabelText(/Ich akzeptiere die/)).toBeChecked()
    act(() => useLocale.setState({ locale: 'en' }))

    fireEvent.click(screen.getByRole('button', { name: 'Back to sign in' }))
    fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }))
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Send link' }))
    await settle()
    expect(bridge.invoke).toHaveBeenLastCalledWith('cloud:forgotPassword', { email: 'robin@mindeck.test' })
    expect(screen.getByRole('status')).toHaveTextContent('a link is on its way')
  })

  it('is disabled while busy', () => {
    useCloud.setState({ busy: true })
    render(<SignInForm />)
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled()
  })
})

describe('LicenseGate', () => {
  it('shows the app when Mindeck may run, a check while loading, and a retry when the core does not answer', async () => {
    const bridge = installBridge({ 'cloud:status': () => fail('no core') })
    render(
      <LicenseGate>
        <div>app</div>
      </LicenseGate>
    )
    expect(screen.getByText('Checking your license…')).toBeInTheDocument()
    await settle()
    expect(screen.getByText('no core')).toBeInTheDocument()
    bridge.routes['cloud:status'] = () => status()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('app')).toBeInTheDocument()
  })

  it('asks a signed-out user to sign in before anything else', async () => {
    installBridge({ 'cloud:status': () => locked('signed_out') })
    render(
      <LicenseGate>
        <div>app</div>
      </LicenseGate>
    )
    expect(await screen.findByRole('form', { name: 'Sign in' })).toBeInTheDocument()
    expect(screen.queryByText('app')).not.toBeInTheDocument()
  })

  it('covers the open app when the license ends — the app stays mounted with its state', async () => {
    installBridge({ 'cloud:status': () => status({ enforced: true, allowed: true, state: 'active', account: ACCOUNT }) })
    const mounts = vi.fn()
    function App() {
      const [n, setN] = useState(0)
      useEffect(() => mounts(), [])
      return <button onClick={() => setN(n + 1)}>clicked {n}</button>
    }
    render(
      <LicenseGate>
        <App />
      </LicenseGate>
    )
    fireEvent.click(await screen.findByRole('button', { name: 'clicked 0' }))
    act(() => useCloud.setState({ status: locked('trial_expired') }))
    expect(screen.getByText('Your trial is over')).toBeInTheDocument()
    expect(screen.getByText('clicked 1').closest('[inert]')).not.toBeNull()
    act(() => useCloud.setState({ status: status({ enforced: true, allowed: true, state: 'active', account: ACCOUNT }) }))
    expect(screen.queryByText('Your trial is over')).not.toBeInTheDocument()
    expect(screen.getByText('clicked 1').closest('[inert]')).toBeNull()
    expect(mounts).toHaveBeenCalledTimes(1)
  })
})

describe('CloudScreen', () => {
  const show = (s: CloudStatus) => render(<CloudScreen status={s} />)

  it('offline: check again or sign out', async () => {
    const bridge = installBridge({ 'cloud:refresh': () => locked('offline'), 'cloud:logout': () => locked('signed_out') })
    useCloud.setState({ checkoutUrl: 'https://checkout.stripe.test/1' })
    show(locked('offline'))
    expect(screen.getByText('Mindeck Cloud unreachable')).toBeInTheDocument()
    expect(screen.queryByText('Open checkout')).not.toBeInTheDocument()
    expect(screen.getByText('robin@mindeck.test')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await settle()
    expect(bridge.invoke).toHaveBeenCalledWith('cloud:refresh', undefined)
    expect(bridge.invoke).toHaveBeenCalledWith('cloud:logout', undefined)
  })

  it('a remote window: the license comes from the desktop, so no talk of the internet, no sign-in, no sign-out', async () => {
    const bridge = installBridge({ 'cloud:refresh': () => locked('offline', { follower: true }) })
    const { rerender } = show(locked('offline', { follower: true }))
    expect(screen.getByText('Waiting for your computer')).toBeInTheDocument()
    expect(screen.getByText(/runs on the license of Mindeck on your computer.*comes back by itself when you are at your computer again/)).toBeInTheDocument()
    expect(screen.queryByText('Mindeck Cloud unreachable')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await settle()
    expect(bridge.invoke).toHaveBeenCalledWith('cloud:refresh', undefined)
    // Not handed anything yet: the same, not a sign-in form.
    rerender(<CloudScreen status={locked('signed_out', { follower: true })} />)
    expect(screen.getByText('Waiting for your computer')).toBeInTheDocument()
    expect(screen.queryByLabelText(/email/i)).not.toBeInTheDocument()
    act(() => useLocale.setState({ locale: 'de' }))
    expect(screen.getByText('Wartet auf deinen Computer')).toBeInTheDocument()
    expect(screen.getByText(/läuft mit der Lizenz von Mindeck auf deinem Computer.*kommt von selbst zurück, sobald du wieder an deinem Computer bist/)).toBeInTheDocument()
  })

  it('unconfirmed email: names the address, resends, checks again', async () => {
    const bridge = installBridge()
    show(locked('email_unverified'))
    expect(screen.getByText(/We sent a link to robin@mindeck.test/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Send again' }))
    await settle()
    expect(bridge.invoke).toHaveBeenCalledWith('cloud:resendVerification', undefined)
  })

  it('trial over: buy — once the waiver of the right of withdrawal is ticked — (with a fallback link to the checkout) or check again', async () => {
    const words = { de: 'Ich verzichte (Wortlaut der Cloud).', en: 'I waive it (the cloud’s words).' }
    const bridge = installBridge({ 'cloud:checkout': () => ({ url: 'https://checkout.stripe.test/9' }), 'cloud:waiver': () => words })
    vi.spyOn(window, 'open').mockReturnValue(null)
    show(locked('trial_expired'))
    // The UI's own copy until the cloud's words are here, then those — word for word, as the cloud stores them.
    expect(screen.getByLabelText(/I expressly agree that performance of the contract begins/)).not.toBeChecked()
    const waiver = await screen.findByLabelText(words.en)
    const buy = screen.getByRole('button', { name: 'Buy lifetime license' })
    expect(buy).toBeDisabled()
    expect(screen.getByRole('link', { name: 'Right of withdrawal' })).toHaveAttribute('href', 'https://mindeck.de/en/withdrawal')
    expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', 'https://mindeck.de/en/terms')
    fireEvent.click(waiver)
    fireEvent.click(buy)
    expect(await screen.findByRole('link', { name: 'Open checkout' })).toHaveAttribute('href', 'https://checkout.stripe.test/9')
    expect(bridge.invoke).toHaveBeenCalledWith('cloud:checkout', { waiver: true })
    // Asked once.
    act(() => useLocale.setState({ locale: 'de' }))
    expect(screen.getByLabelText(words.de)).toBeChecked()
    expect(bridge.invoke.mock.calls.filter(([channel]) => channel === 'cloud:waiver')).toHaveLength(1)
    act(() => useLocale.setState({ locale: 'en' }))
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await settle()
    expect(bridge.invoke).toHaveBeenCalledWith('cloud:refresh', undefined)
  })

  it('a disputed payment: the license is paused — nothing to buy, check again or sign out', async () => {
    const bridge = installBridge()
    show(locked('license_suspended', { license: LIFETIME }))
    expect(screen.getByText('Payment disputed — license paused')).toBeInTheDocument()
    expect(screen.getByText(/was disputed \(a chargeback\)/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Buy lifetime license' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await settle()
    expect(bridge.invoke).toHaveBeenCalledWith('cloud:refresh', undefined)
    act(() => useLocale.setState({ locale: 'de' }))
    expect(screen.getByText('Zahlung angefochten – Lizenz pausiert')).toBeInTheDocument()
  })

  it('offers a way on when no answer about the license comes', async () => {
    vi.useFakeTimers()
    try {
      const bridge = installBridge({ 'cloud:refresh': () => locked('checking'), 'cloud:logout': () => locked('signed_out') })
      show(locked('checking'))
      act(() => void vi.advanceTimersByTime(9_900))
      expect(screen.queryByRole('button')).not.toBeInTheDocument()
      act(() => void vi.advanceTimersByTime(200))
      expect(screen.getByText('No answer about your license')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
      expect(bridge.invoke).toHaveBeenCalledWith('cloud:refresh', undefined)
      await act(async () => {})
      fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
      expect(bridge.invoke).toHaveBeenCalledWith('cloud:logout', undefined)
      await act(async () => {})
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits while checking; keeps buttons off while busy; works without a known account', () => {
    installBridge()
    const { rerender } = show(locked('checking'))
    expect(screen.getByText('Checking your license…')).toBeInTheDocument()
    useCloud.setState({ busy: true })
    rerender(<CloudScreen status={locked('offline', { account: null })} />)
    for (const b of screen.getAllByRole('button')) expect(b).toBeDisabled()
    expect(screen.queryByText('robin@mindeck.test')).not.toBeInTheDocument()
    rerender(<CloudScreen status={locked('email_unverified', { account: null })} />)
    expect(screen.getByText(/We sent a link to \./)).toBeInTheDocument()
  })
})

describe('AccountView account card', () => {
  const card = () => within(screen.getByText('Mindeck account').closest('section')!)

  it('a trial account: name, email, time left, buy / check again / sign out', async () => {
    const bridge = installBridge({ 'cloud:checkout': () => ({ url: 'https://x' }) })
    vi.spyOn(window, 'open').mockReturnValue(null)
    useCloud.setState({ status: status({ enforced: true, state: 'active', account: ACCOUNT, license: TRIAL }) })
    render(<AccountView />)
    expect(card().getByText('Robin')).toBeInTheDocument()
    expect(card().getByText('robin@mindeck.test')).toBeInTheDocument()
    expect(card().getByText('Trial')).toBeInTheDocument()
    expect(card().getByText('6 h 0 min of trial left')).toBeInTheDocument()
    expect(card().getByRole('progressbar')).toHaveAttribute('aria-valuenow', '14')
    expect(card().queryByText(/Developer build/)).not.toBeInTheDocument()
    // The cloud doesn't answer for the waiver's words: the UI's own copy of them stays.
    await settle()
    fireEvent.click(card().getByLabelText(/I expressly agree that performance of the contract begins/))
    for (const name of ['Buy lifetime license', 'Check again', 'Sign out']) {
      fireEvent.click(card().getByRole('button', { name }))
      await settle() // one action at a time: the others wait while it runs
    }
    expect(bridge.invoke).toHaveBeenCalledWith('cloud:checkout', { waiver: true })
    expect(bridge.invoke).toHaveBeenCalledWith('cloud:refresh', undefined)
    expect(bridge.invoke).toHaveBeenCalledWith('cloud:logout', undefined)
  })

  it('a lifetime account: offline window instead of trial time, no buy button', () => {
    act(() => useLocale.setState({ locale: 'de' }))
    useCloud.setState({
      status: status({ state: 'active', account: { ...ACCOUNT, name: null }, license: LIFETIME, validUntil: '2026-10-24T10:00:00.000Z' })
    })
    render(<AccountView />)
    expect(screen.getAllByText('robin@mindeck.test')).toHaveLength(1)
    expect(screen.getByText('Lifetime')).toBeInTheDocument()
    expect(screen.getByText('Funktioniert offline bis 24.10.2026')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Lifetime-Lizenz kaufen' })).not.toBeInTheDocument()
    expect(screen.getByText(/Entwickler-Build/)).toBeInTheDocument()
  })

  it('a lifetime account on its offline certificate: how long it holds — and a warning in its last 30 days', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-17T12:00:00Z'))
    useCloud.setState({
      status: status({ state: 'active', account: ACCOUNT, license: LIFETIME, validUntil: '2026-10-31T12:00:00.000Z', offlineUntil: '2027-09-01T12:00:00.000Z' })
    })
    const { unmount } = render(<AccountView />)
    expect(screen.getByText('Works offline until Sep 1, 2027')).toBeInTheDocument()
    expect(screen.queryByText(/offline certificate runs out/)).not.toBeInTheDocument()
    unmount()
    for (const [until, when] of [['2026-11-03T12:00:00.000Z', 'in 17 days'], ['2026-10-18T13:00:00.000Z', 'in 1 day'], ['2026-10-17T13:00:00.000Z', 'within a day']]) {
      useCloud.setState({ status: status({ state: 'active', account: ACCOUNT, license: LIFETIME, validUntil: null, offlineUntil: until }) })
      const view = render(<AccountView />)
      expect(screen.getByRole('status')).toHaveTextContent(`The offline certificate runs out ${when}`)
      view.unmount()
    }
    act(() => useLocale.setState({ locale: 'de' }))
    render(<AccountView />)
    expect(screen.getByRole('status')).toHaveTextContent('Das Offline-Zertifikat läuft in weniger als einem Tag ab')
    vi.useRealTimers()
  })

  it('a paused lifetime license (disputed payment) says so on the card', () => {
    useCloud.setState({ status: status({ state: 'license_suspended', account: ACCOUNT, license: LIFETIME }) })
    render(<AccountView />)
    expect(screen.getByRole('status')).toHaveTextContent('Payment disputed — license paused.')
  })

  it('without a license yet, or a lifetime license not yet confirmed offline', () => {
    useCloud.setState({ status: status({ state: 'checking', account: ACCOUNT, license: null }) })
    const { unmount } = render(<AccountView />)
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    expect(screen.queryByText('Trial')).not.toBeInTheDocument()
    unmount()
    useCloud.setState({ status: status({ state: 'active', account: ACCOUNT, license: LIFETIME, validUntil: null }), busy: true })
    render(<AccountView />)
    expect(screen.queryByText(/Works offline/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeDisabled()
  })

  it('signed out: the sign-in form (plus the dev-build hint where no license is needed)', () => {
    useCloud.setState({ status: status() })
    const { unmount } = render(<AccountView />)
    expect(screen.getByRole('form', { name: 'Sign in' })).toBeInTheDocument()
    expect(screen.getByText(/Developer build/)).toBeInTheDocument()
    unmount()
    useCloud.setState({ status: locked('signed_out') })
    render(<AccountView />)
    expect(screen.queryByText(/Developer build/)).not.toBeInTheDocument()
  })
})

describe('OfflineChip', () => {
  it('shows in the top bar in the certificate’s last 30 days and opens the profile', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-17T12:00:00Z'))
    const { container, rerender } = render(<OfflineChip />)
    expect(container).toBeEmptyDOMElement() // no status yet
    act(() => useCloud.setState({ status: status({ offlineUntil: '2027-10-17T12:00:00.000Z' }) }))
    expect(container).toBeEmptyDOMElement()
    act(() => useCloud.setState({ status: status({ offlineUntil: '2026-10-27T12:00:00.000Z' }) }))
    rerender(<OfflineChip />)
    const show = vi.spyOn(useWorkspace.getState(), 'show')
    fireEvent.click(screen.getByRole('button', { name: 'Offline license ends in 10 days' }))
    expect(show).toHaveBeenCalledWith('account')
    act(() => useCloud.setState({ status: status({ offlineUntil: '2026-10-18T13:00:00.000Z' }) }))
    expect(screen.getByRole('button', { name: 'Offline license ends in 1 day' })).toBeInTheDocument()
    act(() => useCloud.setState({ status: status({ offlineUntil: '2026-10-17T13:00:00.000Z' }) }))
    expect(screen.getByRole('button', { name: 'Offline license ends within a day' })).toBeInTheDocument()
    act(() => useLocale.setState({ locale: 'de' }))
    expect(screen.getByRole('button', { name: 'Offline-Lizenz endet in weniger als einem Tag' })).toBeInTheDocument()
    act(() => useCloud.setState({ status: status({ offlineUntil: '2026-10-18T13:00:00.000Z' }) }))
    expect(screen.getByRole('button', { name: 'Offline-Lizenz endet in 1 Tag' })).toBeInTheDocument()
    act(() => useCloud.setState({ status: status({ offlineUntil: '2026-10-27T12:00:00.000Z' }) }))
    expect(screen.getByRole('button', { name: 'Offline-Lizenz endet in 10 Tagen' })).toBeInTheDocument()
    vi.useRealTimers()
  })
})

describe('TrialChip', () => {
  it('counts down the trial’s last hour, the last 15 minutes in red, and opens the profile', () => {
    const left = (trialRemainingSeconds: number, over: Partial<CloudStatus> = {}) =>
      act(() => useCloud.setState({ status: status({ enforced: true, allowed: true, state: 'active', license: { ...TRIAL, trialRemainingSeconds }, ...over }) }))
    const { container } = render(<TrialChip />)
    expect(container).toBeEmptyDOMElement()
    left(3_601)
    expect(container).toBeEmptyDOMElement()
    left(3_600)
    const chip = screen.getByRole('button', { name: '1 h 0 min of trial left' })
    expect(chip.className).toContain('text-amber')
    const show = vi.spyOn(useWorkspace.getState(), 'show')
    fireEvent.click(chip)
    expect(show).toHaveBeenCalledWith('account')
    left(900)
    expect(screen.getByRole('button').className).toContain('text-danger')
    left(900, { license: { ...LIFETIME, trialRemainingSeconds: 0 } })
    expect(container).toBeEmptyDOMElement()
    left(0, { allowed: false }) // the gate says it
    expect(container).toBeEmptyDOMElement()
    left(60, { enforced: false }) // a dev build
    expect(container).toBeEmptyDOMElement()
  })
})

describe('SideNavigation profile tab', () => {
  it('shows who is signed in', () => {
    const { rerender } = render(<SideNavigation active="core" onSelect={() => {}} />)
    expect(screen.getByText('Not signed in')).toBeInTheDocument()
    act(() => useCloud.setState({ status: status({ account: ACCOUNT }) }))
    rerender(<SideNavigation active="core" onSelect={() => {}} />)
    expect(screen.getByText('Robin')).toBeInTheDocument()
    expect(screen.getByText('robin@mindeck.test')).toBeInTheDocument()
    act(() => useCloud.setState({ status: status({ account: { ...ACCOUNT, name: null } }) }))
    expect(screen.getByText('Profile')).toBeInTheDocument()
  })
})

describe('AccountView website link', () => {
  it('leads to the account page the cloud names, signed out', () => {
    act(() => useCloud.setState({ status: locked('signed_out', { webUrl: 'https://mindeck.test/' }) }))
    render(<AccountView />)
    expect(screen.getByRole('link', { name: /^(Account|Konto)$/ })).toHaveAttribute('href', expect.stringMatching(/^https:\/\/mindeck\.test(\/en)?\/account$/))
  })

  it('falls back to mindeck.de', () => {
    act(() => useCloud.setState({ status: locked('signed_out', { webUrl: null }) }))
    render(<AccountView />)
    expect(screen.getByRole('link', { name: /^(Account|Konto)$/ })).toHaveAttribute('href', expect.stringMatching(/^https:\/\/mindeck\.de(\/en)?\/account$/))
  })
})
