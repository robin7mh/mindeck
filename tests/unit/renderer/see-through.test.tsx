import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppearanceCard } from '@/features/settings/components/AppearanceCard'
import { GeneralSection } from '@/features/settings/components/sections/GeneralSection'
import { relaunchForSeeThrough, resetSeeThroughForTests, startSeeThrough, useSeeThrough } from '@/lib/seeThrough'
import { useAppearance } from '@/lib/theme'

const flush = () => act(async () => {})

/** The bridge calls Transparent uses; `active`/`restart` are what the window answers when asked to show the desktop. */
function installBridge(opts: { supported?: boolean | 'fails'; active?: boolean; restart?: boolean; fails?: boolean } = {}) {
  const { supported = true, active = true, restart = false, fails = false } = opts
  const setSeeThrough = vi.fn(async (on: boolean) => {
    if (fails) throw new Error('older main process')
    return { active: on && active, restart: on && restart }
  })
  const seeThroughSupported = vi.fn(async () => {
    if (supported === 'fails') throw new Error('older main process')
    return supported
  })
  const relaunch = vi.fn()
  ;(window as { mindeck?: unknown }).mindeck = { setSeeThrough, seeThroughSupported, relaunch }
  return { setSeeThrough, seeThroughSupported, relaunch }
}

const root = document.documentElement
let stop: (() => void) | undefined

beforeEach(() => {
  localStorage.clear()
  resetSeeThroughForTests()
  useAppearance.getState().reset()
})
afterEach(() => {
  stop?.()
  stop = undefined
  delete (window as { mindeck?: unknown }).mindeck
})

describe('Transparent', () => {
  it('a background of its own in Settings → General: neutral and pale, the desktop through the window', async () => {
    const bridge = installBridge()
    stop = startSeeThrough()
    await flush()
    render(<GeneralSection />)
    expect(screen.queryByRole('switch')).toBeNull() // no extra switch any more
    fireEvent.click(screen.getByRole('radio', { name: 'Transparent' }))
    expect(root.dataset.surface).toBe('clear')
    expect(screen.getByText('Pale, neutral panels with your desktop wallpaper showing through. Only in the desktop app on macOS and Windows 11.')).toBeInTheDocument()
    // No gradient and no accent tint: Glass's properties are gone, Transparent's neutral ones are set.
    expect(root.style.getPropertyValue('--glass-backdrop')).toBe('')
    expect(root.style.getPropertyValue('--clear-veil')).toBe('rgb(0 0 0 / 0.22)')
    await flush()
    expect(bridge.setSeeThrough).toHaveBeenLastCalledWith(true)
    expect(root.dataset.seeThrough).toBe('')
    expect(screen.queryByRole('button', { name: 'Restart now' })).toBeNull()

    // An accent or a mode changes nothing about the window.
    fireEvent.click(screen.getByRole('radio', { name: 'Neon pink' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Light' }))
    await flush()
    expect(bridge.setSeeThrough).toHaveBeenCalledTimes(1)
    expect(root.style.getPropertyValue('--clear-veil')).toBe('rgb(255 255 255 / 0.3)')

    // Another background: the page takes its ground back at once, and the window is told.
    fireEvent.click(screen.getByRole('radio', { name: 'Glass' }))
    expect(root.dataset.seeThrough).toBeUndefined()
    expect(root.style.getPropertyValue('--clear-veil')).toBe('')
    await flush()
    expect(bridge.setSeeThrough).toHaveBeenLastCalledWith(false)
  })

  it('macOS before the restart: says so, and restarts Mindeck on request — in the onboarding card too', async () => {
    const bridge = installBridge({ active: false, restart: true })
    stop = startSeeThrough()
    await flush()
    const { unmount } = render(<GeneralSection />)
    fireEvent.click(screen.getByRole('radio', { name: 'Transparent' }))
    await flush()
    expect(root.dataset.seeThrough).toBeUndefined() // the window isn't transparent yet: the page keeps its ground
    expect(screen.getByText('Transparent shows after Mindeck restarts.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Restart now' }))
    expect(bridge.relaunch).toHaveBeenCalledTimes(1)
    unmount()

    render(<AppearanceCard />)
    expect(screen.getByText('Pale, neutral panels with your desktop wallpaper showing through. Only in the desktop app on macOS and Windows 11.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Restart now' }))
    expect(bridge.relaunch).toHaveBeenCalledTimes(2)
    // Another background: no restart needed any more.
    fireEvent.click(screen.getByRole('radio', { name: 'Graphite' }))
    await flush()
    expect(screen.queryByRole('button', { name: 'Restart now' })).toBeNull()
    expect(useSeeThrough.getState().restart).toBe(false)
  })

  it('not offered where the window can’t (Linux, the web UI, an older main process) — unless already chosen', async () => {
    installBridge({ supported: false })
    stop = startSeeThrough()
    await flush()
    const { unmount } = render(<GeneralSection />)
    expect(screen.queryByRole('radio', { name: 'Transparent' })).toBeNull()
    unmount()
    render(<AppearanceCard />)
    expect(screen.queryByRole('radio', { name: 'Transparent' })).toBeNull()
    // Chosen on another machine (Settings Sync): still shown, so it can be changed here — the page keeps its ground.
    act(() => useAppearance.getState().update({ surface: 'clear' }))
    expect(screen.getByRole('radio', { name: 'Transparent' })).toHaveAttribute('aria-checked', 'true')
    await flush()
    expect(root.dataset.seeThrough).toBeUndefined()
    stop()

    installBridge({ supported: 'fails', fails: true })
    resetSeeThroughForTests()
    stop = startSeeThrough()
    await flush()
    expect(useSeeThrough.getState().supported).toBe(false)
    // Even if asked: an older main process just keeps the window's ground.
    act(() => useSeeThrough.setState({ supported: true }))
    await flush()
    expect(root.dataset.seeThrough).toBeUndefined()
    stop()

    // A desktop bridge from before Transparent: not offered, and asking breaks nothing.
    ;(window as { mindeck?: unknown }).mindeck = {}
    resetSeeThroughForTests()
    stop = startSeeThrough()
    act(() => useSeeThrough.setState({ supported: true }))
    await flush()
    expect(root.dataset.seeThrough).toBeUndefined()
    relaunchForSeeThrough()
    stop()

    // No bridge at all (the web UI).
    delete (window as { mindeck?: unknown }).mindeck
    resetSeeThroughForTests()
    stop = startSeeThrough()
    act(() => useSeeThrough.setState({ supported: true }))
    await flush()
    expect(root.dataset.seeThrough).toBeUndefined()
    relaunchForSeeThrough()
  })

  it('an answer that comes too late, after another background was picked, is ignored', async () => {
    const bridge = installBridge()
    useAppearance.getState().update({ surface: 'clear' })
    let answer!: (v: { active: boolean; restart: boolean }) => void
    bridge.setSeeThrough.mockImplementationOnce(() => new Promise((r) => (answer = r)))
    stop = startSeeThrough()
    await flush()
    expect(bridge.setSeeThrough).toHaveBeenLastCalledWith(true)
    act(() => useAppearance.getState().update({ surface: 'black' }))
    await act(async () => answer({ active: true, restart: true }))
    expect(root.dataset.seeThrough).toBeUndefined()
    expect(useSeeThrough.getState().restart).toBe(false)
    // A change that isn't about support asks nothing.
    act(() => useSeeThrough.setState({ restart: false }))
    expect(bridge.setSeeThrough).toHaveBeenCalledTimes(2)
  })
})
