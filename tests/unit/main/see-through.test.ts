import { describe, expect, it, vi } from 'vitest'
import { applySeeThrough, seeThroughSupported, seeThroughWindowOptions } from '../../../electron/main/lib/seeThrough'

const fakeWindow = () => ({ setBackgroundColor: vi.fn(), setBackgroundMaterial: vi.fn() })
const mac = { platform: 'darwin' as const, release: '25.1.0', solid: '#04060b' }
const win11 = { platform: 'win32' as const, release: '10.0.22631', transparentWindow: false, solid: '#eef2f7' }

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

  it('a new window: transparent on macOS when chosen, else its own ground', () => {
    expect(seeThroughWindowOptions('darwin', true, '#04060b')).toEqual({ transparent: true, backgroundColor: '#00000000' })
    expect(seeThroughWindowOptions('darwin', false, '#04060b')).toEqual({ backgroundColor: '#04060b' })
    expect(seeThroughWindowOptions('win32', true, '#04060b')).toEqual({ backgroundColor: '#04060b' })
    expect(seeThroughWindowOptions('linux', true, '#04060b')).toEqual({ backgroundColor: '#04060b' })
  })

  it('macOS: shown by a transparent window, else after a restart — the window itself is never touched', () => {
    const win = fakeWindow()
    expect(applySeeThrough(win, true, { ...mac, transparentWindow: true })).toEqual({ active: true, restart: false })
    expect(applySeeThrough(win, true, { ...mac, transparentWindow: false })).toEqual({ active: false, restart: true })
    expect(applySeeThrough(win, false, { ...mac, transparentWindow: true })).toEqual({ active: false, restart: false })
    expect(applySeeThrough(win, false, { ...mac, transparentWindow: false })).toEqual({ active: false, restart: false })
    expect(win.setBackgroundColor).not.toHaveBeenCalled()
    expect(win.setBackgroundMaterial).not.toHaveBeenCalled()
  })

  it('Windows 11: Acrylic at once; an older Windows keeps its ground even when asked', () => {
    const win = fakeWindow()
    expect(applySeeThrough(win, true, win11)).toEqual({ active: true, restart: false })
    expect(win.setBackgroundMaterial).toHaveBeenLastCalledWith('acrylic')
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith('#00000000')
    expect(applySeeThrough(win, true, { ...win11, release: '10.0.19045' })).toEqual({ active: false, restart: false })
    expect(win.setBackgroundMaterial).toHaveBeenLastCalledWith('none')
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith('#eef2f7')
    // A window without the native call is fine too.
    const bare = { setBackgroundColor: vi.fn() }
    expect(applySeeThrough(bare, true, win11)).toEqual({ active: true, restart: false })
  })

  it('Linux: nothing to switch, nothing shown', () => {
    const win = fakeWindow()
    expect(applySeeThrough(win, true, { platform: 'linux', release: '6.8.0', transparentWindow: false, solid: '#04060b' })).toEqual({ active: false, restart: false })
    expect(win.setBackgroundColor).not.toHaveBeenCalled()
    expect(win.setBackgroundMaterial).not.toHaveBeenCalled()
  })
})
