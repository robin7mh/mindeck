import { describe, expect, it, vi } from 'vitest'
import { applySeeThrough, seeThroughSupported } from '../../../electron/main/lib/seeThrough'

const fakeWindow = () => ({ setBackgroundColor: vi.fn(), setVibrancy: vi.fn(), setBackgroundMaterial: vi.fn() })

describe('see-through', () => {
  it('is offered on macOS and on Windows 11 22H2 and later — not on older Windows or Linux', () => {
    expect(seeThroughSupported('darwin', '25.1.0')).toBe(true)
    expect(seeThroughSupported('win32', '10.0.22621')).toBe(true)
    expect(seeThroughSupported('win32', '10.0.26100')).toBe(true)
    expect(seeThroughSupported('win32', '10.0.22000')).toBe(false) // Windows 11 21H2: no Acrylic behind a window
    expect(seeThroughSupported('win32', '10.0.19045')).toBe(false) // Windows 10
    expect(seeThroughSupported('win32', '6.3.9600')).toBe(false)
    expect(seeThroughSupported('linux', '6.8.0')).toBe(false)
  })

  it('macOS: vibrancy behind a clear window, and its ground back when off', () => {
    const win = fakeWindow()
    expect(applySeeThrough(win, true, '#04060b', 'darwin', '25.1.0')).toBe(true)
    expect(win.setVibrancy).toHaveBeenLastCalledWith('under-window')
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith('#00000000')
    expect(applySeeThrough(win, false, '#04060b', 'darwin', '25.1.0')).toBe(false)
    expect(win.setVibrancy).toHaveBeenLastCalledWith(null)
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith('#04060b')
    expect(win.setBackgroundMaterial).not.toHaveBeenCalled()
  })

  it('Windows 11: Acrylic; an older Windows keeps its ground even when asked', () => {
    const win = fakeWindow()
    expect(applySeeThrough(win, true, '#eef2f7', 'win32', '10.0.22631')).toBe(true)
    expect(win.setBackgroundMaterial).toHaveBeenLastCalledWith('acrylic')
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith('#00000000')
    expect(applySeeThrough(win, true, '#eef2f7', 'win32', '10.0.19045')).toBe(false)
    expect(win.setBackgroundMaterial).toHaveBeenLastCalledWith('none')
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith('#eef2f7')
    expect(win.setVibrancy).not.toHaveBeenCalled()
  })

  it('Linux: nothing to switch, the ground stays; a window without the native calls is fine too', () => {
    const win = fakeWindow()
    expect(applySeeThrough(win, true, '#04060b', 'linux', '6.8.0')).toBe(false)
    expect(win.setVibrancy).not.toHaveBeenCalled()
    expect(win.setBackgroundMaterial).not.toHaveBeenCalled()
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith('#04060b')
    const bare = { setBackgroundColor: vi.fn() }
    expect(applySeeThrough(bare, true, '#04060b', 'darwin', '25.1.0')).toBe(true)
    expect(applySeeThrough(bare, true, '#04060b', 'win32', '10.0.22631')).toBe(true)
  })
})
