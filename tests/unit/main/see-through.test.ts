import { afterEach, describe, expect, it, vi } from 'vitest'
import { SHADOW_AFTER_MS, applySeeThrough, seeThroughSupported, seeThroughWindowOptions } from '../../../electron/main/lib/seeThrough'

const fakeWindow = (destroyed = false) => ({ setBackgroundColor: vi.fn(), setBackgroundMaterial: vi.fn(), setHasShadow: vi.fn(), invalidateShadow: vi.fn(), isDestroyed: () => destroyed })
const mac = { platform: 'darwin' as const, release: '25.1.0', solid: '#04060b' }
const win11 = { platform: 'win32' as const, release: '10.0.22631', solid: '#eef2f7' }

afterEach(() => vi.useRealTimers())

describe('Transparent: the desktop through the window', () => {
  it('is offered on macOS and on Windows 11 22H2 and later — not on older Windows or Linux', () => {
    expect(seeThroughSupported('darwin', '25.1.0')).toBe(true)
    expect(seeThroughSupported('win32', '10.0.22621')).toBe(true)
    expect(seeThroughSupported('win32', '10.0.26100')).toBe(true)
    expect(seeThroughSupported('win32', '10.0.22000')).toBe(false) // Windows 11 21H2: no Acrylic behind a window
    expect(seeThroughSupported('win32', '10.0.19045')).toBe(false) // Windows 10
    expect(seeThroughSupported('win32', '6.3.9600')).toBe(false)
    expect(seeThroughSupported('linux', '6.8.0')).toBe(false)
  })

  it('a new window: always transparent on macOS (with its shadow), else its own ground', () => {
    expect(seeThroughWindowOptions('darwin', '#04060b')).toEqual({ transparent: true, hasShadow: true, backgroundColor: '#00000000' })
    expect(seeThroughWindowOptions('win32', '#04060b')).toEqual({ backgroundColor: '#04060b' })
    expect(seeThroughWindowOptions('linux', '#04060b')).toEqual({ backgroundColor: '#04060b' })
  })

  it('macOS: shown at once and without the system shadow — which a see-through ground would cast around every letter and line', () => {
    vi.useFakeTimers()
    const win = fakeWindow()
    expect(applySeeThrough(win, true, mac)).toBe(true)
    expect(win.setHasShadow).toHaveBeenLastCalledWith(false)
    vi.advanceTimersByTime(SHADOW_AFTER_MS)
    expect(win.invalidateShadow).not.toHaveBeenCalled()
    // Back to a solid ground: the shadow again, drawn once the page has painted it.
    expect(applySeeThrough(win, false, mac)).toBe(false)
    expect(win.setHasShadow).toHaveBeenLastCalledWith(true)
    expect(win.invalidateShadow).not.toHaveBeenCalled()
    vi.advanceTimersByTime(SHADOW_AFTER_MS)
    expect(win.invalidateShadow).toHaveBeenCalledTimes(1)
    expect(win.setBackgroundColor).not.toHaveBeenCalled()
    expect(win.setBackgroundMaterial).not.toHaveBeenCalled()
    // A window closed in the meantime is left alone; one without the calls is fine too.
    const gone = fakeWindow(true)
    applySeeThrough(gone, false, mac)
    applySeeThrough({ setBackgroundColor: vi.fn() }, false, mac)
    vi.runAllTimers()
    expect(gone.invalidateShadow).not.toHaveBeenCalled()
  })

  it('Windows 11: Acrylic at once; an older Windows keeps its ground even when asked', () => {
    const win = fakeWindow()
    expect(applySeeThrough(win, true, win11)).toBe(true)
    expect(win.setBackgroundMaterial).toHaveBeenLastCalledWith('acrylic')
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith('#00000000')
    expect(applySeeThrough(win, true, { ...win11, release: '10.0.19045' })).toBe(false)
    expect(win.setBackgroundMaterial).toHaveBeenLastCalledWith('none')
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith('#eef2f7')
    // A window without the native call is fine too.
    const bare = { setBackgroundColor: vi.fn() }
    expect(applySeeThrough(bare, true, win11)).toBe(true)
  })

  it('Linux: nothing to switch, nothing shown', () => {
    const win = fakeWindow()
    expect(applySeeThrough(win, true, { platform: 'linux', release: '6.8.0', solid: '#04060b' })).toBe(false)
    expect(win.setBackgroundColor).not.toHaveBeenCalled()
    expect(win.setBackgroundMaterial).not.toHaveBeenCalled()
    expect(win.setHasShadow).not.toHaveBeenCalled()
    expect(win.invalidateShadow).not.toHaveBeenCalled()
  })
})
