import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppearanceCard } from '@/features/settings/components/AppearanceCard'
import { GeneralSection } from '@/features/settings/components/sections/GeneralSection'
import { resetSeeThroughForTests, startSeeThrough, useSeeThrough } from '@/lib/seeThrough'
import { useAppearance } from '@/lib/theme'

const flush = () => act(async () => {})

/** The two bridge calls see-through uses; `active` is what the window answers. */
function installBridge(opts: { supported?: boolean | 'fails'; active?: boolean | 'fails' } = {}) {
  const { supported = true, active = true } = opts
  const setSeeThrough = vi.fn(async (on: boolean) => {
    if (active === 'fails') throw new Error('older main process')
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
  useSeeThrough.setState({ wanted: false, supported: false })
  useAppearance.getState().reset()
})
afterEach(() => {
  stop?.()
  stop = undefined
  delete (window as { mindeck?: unknown }).mindeck
})

describe('see-through', () => {
  it('with Glass on a window that can: the desktop shows through, remembered on this device', async () => {
    const bridge = installBridge()
    stop = startSeeThrough()
    await flush()
    expect(useSeeThrough.getState().supported).toBe(true)
    render(<AppearanceCard />)
    // Only with Glass.
    expect(screen.queryByRole('switch', { name: 'Let the desktop show through' })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: 'Glass' }))
    const toggle = screen.getByRole('switch', { name: 'Let the desktop show through' })
    expect(screen.getByText('Your wallpaper shines through the window, blurred. Only in the desktop app on macOS and Windows 11.')).toBeInTheDocument()
    expect(toggle).not.toBeChecked()
    expect(bridge.setSeeThrough).not.toHaveBeenCalled()

    fireEvent.click(toggle)
    await flush()
    expect(bridge.setSeeThrough).toHaveBeenLastCalledWith(true)
    expect(root.dataset.seeThrough).toBe('')
    expect(localStorage.getItem('mindeck.seeThrough')).toBe('1')
    // An accent or a mode changes nothing about the window.
    fireEvent.click(screen.getByRole('radio', { name: 'Neon pink' }))
    await flush()
    expect(bridge.setSeeThrough).toHaveBeenCalledTimes(1)
    expect(root.dataset.seeThrough).toBe('')

    // Another background: the window gets its ground back, and the page its own at once.
    fireEvent.click(screen.getByRole('radio', { name: 'Graphite' }))
    expect(root.dataset.seeThrough).toBeUndefined()
    await flush()
    expect(bridge.setSeeThrough).toHaveBeenLastCalledWith(false)
    expect(screen.queryByRole('switch', { name: 'Let the desktop show through' })).toBeNull()

    // Back to Glass: still wanted, so see-through again; then switched off.
    fireEvent.click(screen.getByRole('radio', { name: 'Glass' }))
    await flush()
    expect(root.dataset.seeThrough).toBe('')
    fireEvent.click(screen.getByRole('switch', { name: 'Let the desktop show through' }))
    expect(root.dataset.seeThrough).toBeUndefined()
    await flush()
    expect(bridge.setSeeThrough).toHaveBeenLastCalledWith(false)
    expect(localStorage.getItem('mindeck.seeThrough')).toBe('0')
  })

  it('in Settings → General, right under the background — with Glass only', async () => {
    const bridge = installBridge()
    stop = startSeeThrough()
    await flush()
    render(<GeneralSection />)
    expect(screen.queryByRole('switch', { name: 'Let the desktop show through' })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: 'Glass' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Let the desktop show through' }))
    await flush()
    expect(bridge.setSeeThrough).toHaveBeenLastCalledWith(true)
    expect(root.dataset.seeThrough).toBe('')
    expect(screen.getByRole('switch', { name: 'Let the desktop show through' })).toBeChecked()
  })

  it('a window that stays solid, or answers too late, never loses the page’s ground', async () => {
    const bridge = installBridge({ active: false })
    useAppearance.getState().update({ surface: 'glass' })
    stop = startSeeThrough()
    await flush()
    act(() => useSeeThrough.getState().set(true))
    await flush()
    expect(bridge.setSeeThrough).toHaveBeenLastCalledWith(true)
    expect(root.dataset.seeThrough).toBeUndefined()

    // Turned off before the window answered: the late answer is ignored.
    resetSeeThroughForTests()
    let answer!: (v: boolean) => void
    bridge.setSeeThrough.mockImplementationOnce(() => new Promise<boolean>((r) => (answer = r)))
    act(() => useSeeThrough.getState().set(false))
    act(() => useSeeThrough.getState().set(true))
    act(() => useSeeThrough.getState().set(false))
    await act(async () => answer(true))
    expect(root.dataset.seeThrough).toBeUndefined()
  })

  it('not offered where the window can’t (Linux, the web UI, an older main process) — and nothing breaks', async () => {
    installBridge({ supported: false })
    stop = startSeeThrough()
    await flush()
    useAppearance.getState().update({ surface: 'glass' })
    render(<AppearanceCard />)
    expect(screen.queryByRole('switch', { name: 'Let the desktop show through' })).toBeNull()
    stop()

    installBridge({ supported: 'fails', active: 'fails' })
    stop = startSeeThrough()
    await flush()
    expect(useSeeThrough.getState().supported).toBe(false)
    // Even if asked: an older main process just keeps the window's ground.
    useSeeThrough.setState({ supported: true })
    act(() => useSeeThrough.getState().set(true))
    await flush()
    expect(root.dataset.seeThrough).toBeUndefined()
    stop()

    // A desktop bridge from before see-through: not offered, and asking breaks nothing.
    ;(window as { mindeck?: unknown }).mindeck = {}
    resetSeeThroughForTests()
    stop = startSeeThrough()
    act(() => useSeeThrough.getState().set(false))
    act(() => useSeeThrough.getState().set(true))
    await flush()
    expect(root.dataset.seeThrough).toBeUndefined()
    stop()

    // No bridge at all (the web UI): asked, nothing happens.
    delete (window as { mindeck?: unknown }).mindeck
    resetSeeThroughForTests()
    stop = startSeeThrough()
    act(() => useSeeThrough.getState().set(false))
    act(() => useSeeThrough.getState().set(true))
    await flush()
    expect(root.dataset.seeThrough).toBeUndefined()
  })

  it('remembers the choice, and survives storage that refuses', async () => {
    localStorage.setItem('mindeck.seeThrough', '1')
    vi.resetModules()
    const fresh = await import('@/lib/seeThrough')
    expect(fresh.useSeeThrough.getState().wanted).toBe(true)

    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.resetModules()
    const blocked = await import('@/lib/seeThrough')
    expect(blocked.useSeeThrough.getState().wanted).toBe(false)
    blocked.useSeeThrough.getState().set(true)
    expect(blocked.useSeeThrough.getState().wanted).toBe(true)
    get.mockRestore()
    set.mockRestore()
  })
})
