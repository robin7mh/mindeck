import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppearanceCard } from '@/features/settings/components/AppearanceCard'
import { GeneralSection } from '@/features/settings/components/sections/GeneralSection'
import { resetSeeThroughForTests, startSeeThrough, useSeeThrough } from '@/lib/seeThrough'
import { useAppearance } from '@/lib/theme'

const flush = () => act(async () => {})

/** The bridge calls Transparent uses; `active` is what the window answers when asked to show the desktop. */
function installBridge(opts: { supported?: boolean | 'fails'; active?: boolean; fails?: boolean } = {}) {
  const { supported = true, active = true, fails = false } = opts
  const setSeeThrough = vi.fn(async (on: boolean) => {
    if (fails) throw new Error('older main process')
    return on && active
  })
  const seeThroughSupported = vi.fn(async () => {
    if (supported === 'fails') throw new Error('older main process')
    return supported
  })
  ;(window as { mindeck?: unknown }).mindeck = { setSeeThrough, seeThroughSupported }
  return { setSeeThrough, seeThroughSupported }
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
    expect(screen.getByText('Pale, neutral panels with your desktop wallpaper showing through — and the same one behind them on your phone. Only in the desktop app on macOS and Windows 11.')).toBeInTheDocument()
    // No accent tint: Transparent's neutral panels; Glass's gradient only stands by for a window that can't see through.
    expect(root.style.getPropertyValue('--fill-panel')).toBe('14 14 18')
    expect(root.style.getPropertyValue('--glass-backdrop')).toContain('radial-gradient')
    expect(root.style.getPropertyValue('--clear-veil')).toBe('rgb(0 0 0 / 0.22)')
    await flush()
    expect(bridge.setSeeThrough).toHaveBeenLastCalledWith(true)
    expect(root.dataset.seeThrough).toBe('') // at once: no restart
    expect(root.dataset.solidWindow).toBeUndefined() // this window can: no gradient under the panels

    // An accent or a mode changes nothing about the window.
    fireEvent.click(screen.getByRole('radio', { name: 'Neon pink' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Light' }))
    await flush()
    expect(bridge.setSeeThrough).toHaveBeenCalledTimes(1)
    expect(root.style.getPropertyValue('--clear-veil')).toBe('rgb(255 255 255 / 0.55)')

    // Another background: the page takes its ground back at once, and the window is told.
    fireEvent.click(screen.getByRole('radio', { name: 'Black' }))
    expect(root.dataset.seeThrough).toBeUndefined()
    expect(root.style.getPropertyValue('--clear-veil')).toBe('')
    expect(root.style.getPropertyValue('--glass-backdrop')).toBe('')
    await flush()
    expect(bridge.setSeeThrough).toHaveBeenLastCalledWith(false)
  })

  it('its transparency: a slider under the backgrounds, there with Transparent alone — at once, and back with the defaults', () => {
    const { rerender } = render(<GeneralSection />)
    expect(screen.queryByRole('slider')).toBeNull()
    act(() => useAppearance.getState().update({ mode: 'dark', surface: 'clear' }))
    rerender(<GeneralSection />)
    const slider = screen.getByRole('slider', { name: 'Transparency' })
    expect(slider).toHaveValue('50')
    expect(slider).toHaveAttribute('aria-valuetext', '50%')
    expect(root.style.getPropertyValue('--fill-panel-a')).toBe('0.4')

    fireEvent.change(slider, { target: { value: '100' } })
    expect(screen.getByText('100%')).toBeInTheDocument()
    expect(root.style.getPropertyValue('--clear-veil')).toBe('rgb(0 0 0 / 0)')
    expect(root.style.getPropertyValue('--fill-panel-a')).toBe('0.16')
    fireEvent.change(slider, { target: { value: '0' } })
    expect(root.style.getPropertyValue('--clear-veil')).toBe('rgb(0 0 0 / 1)')
    expect(root.style.getPropertyValue('--clear-solid-a')).toBe('1')
    expect(JSON.parse(localStorage.getItem('mindeck.appearance')!)).toMatchObject({ surface: 'clear', transparency: 0 })

    // Another background takes its properties away, and the value waits for the next time.
    fireEvent.click(screen.getByRole('radio', { name: 'Black' }))
    expect(screen.queryByRole('slider')).toBeNull()
    expect(root.style.getPropertyValue('--clear-solid-a')).toBe('')
    expect(useAppearance.getState().appearance.transparency).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }))
    expect(useAppearance.getState().appearance.transparency).toBe(50)
  })

  it('a window that stays solid keeps the page’s ground — in the onboarding card too', async () => {
    const bridge = installBridge({ active: false })
    stop = startSeeThrough()
    await flush()
    render(<AppearanceCard />)
    expect(screen.getByRole('radio', { name: 'Transparent' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Transparent' }))
    expect(screen.getByText('Pale, neutral panels with your desktop wallpaper showing through — and the same one behind them on your phone. Only in the desktop app on macOS and Windows 11.')).toBeInTheDocument()
    await flush()
    expect(bridge.setSeeThrough).toHaveBeenLastCalledWith(true)
    expect(root.dataset.seeThrough).toBeUndefined()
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
    // Chosen on another device (a phone, Settings Sync): still shown, so it can be changed here — and
    // this window, which can't see through, lays Glass's gradient under the pale panels.
    act(() => useAppearance.getState().update({ surface: 'clear' }))
    expect(screen.getByRole('radio', { name: 'Transparent' })).toHaveAttribute('aria-checked', 'true')
    await flush()
    expect(root.dataset.seeThrough).toBeUndefined()
    expect(root.dataset.solidWindow).toBe('')
    stop()

    installBridge({ supported: 'fails', fails: true })
    resetSeeThroughForTests()
    stop = startSeeThrough()
    await flush()
    expect(useSeeThrough.getState().supported).toBe(false)
    expect(root.dataset.solidWindow).toBe('')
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
    stop()

    // No bridge at all (the web UI): solid from the start — Glass's gradient under the panels.
    delete (window as { mindeck?: unknown }).mindeck
    resetSeeThroughForTests()
    stop = startSeeThrough()
    expect(root.dataset.solidWindow).toBe('')
    act(() => useSeeThrough.setState({ supported: true }))
    await flush()
    expect(root.dataset.seeThrough).toBeUndefined()
  })

  it('an answer that comes too late, after another background was picked, is ignored', async () => {
    const bridge = installBridge()
    useAppearance.getState().update({ surface: 'clear' })
    let answer!: (active: boolean) => void
    bridge.setSeeThrough.mockImplementationOnce(() => new Promise((r) => (answer = r)))
    stop = startSeeThrough()
    await flush()
    expect(bridge.setSeeThrough).toHaveBeenLastCalledWith(true)
    act(() => useAppearance.getState().update({ surface: 'black' }))
    await act(async () => answer(true))
    expect(root.dataset.seeThrough).toBeUndefined()
    // A change that isn't about support asks nothing.
    act(() => useSeeThrough.setState({ supported: true }))
    expect(bridge.setSeeThrough).toHaveBeenCalledTimes(2)
  })
})
