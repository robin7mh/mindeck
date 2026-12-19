/**
 * See-through (Settings → Appearance, with Glass): the desktop shines through the window.
 *
 * macOS blurs what lies behind the window with its own vibrancy, Windows 11 (22H2 and later)
 * with Acrylic. The page then paints no ground of its own (index.css, `data-see-through`), only
 * a tint, so the panels float over the blurred desktop. Linux has no blur behind a window, and a
 * transparent window there must be created as one — so it is not offered there.
 */

/** The window calls this module needs (Electron's BrowserWindow has them all). */
export interface BackdropWindow {
  setBackgroundColor(color: string): void
  setVibrancy?(type: 'under-window' | null): void
  setBackgroundMaterial?(material: 'acrylic' | 'none'): void
}

/** The first Windows 11 build with Acrylic behind a window (22H2). */
const ACRYLIC_BUILD = 22621

/** Whether this system can show the desktop through the window. `release` is `os.release()`. */
export function seeThroughSupported(platform: NodeJS.Platform, release: string): boolean {
  if (platform === 'darwin') return true
  if (platform !== 'win32') return false
  const [major, , build] = release.split('.').map(Number)
  return major >= 10 && build >= ACRYLIC_BUILD
}

const CLEAR = '#00000000'

/**
 * Turns see-through on or off. `solid` is the window's own ground for when it is off.
 * Returns whether the window is see-through now — never on a system that can't.
 */
export function applySeeThrough(win: BackdropWindow, on: boolean, solid: string, platform: NodeJS.Platform, release: string): boolean {
  const active = on && seeThroughSupported(platform, release)
  if (platform === 'darwin') win.setVibrancy?.(active ? 'under-window' : null)
  else if (platform === 'win32') win.setBackgroundMaterial?.(active ? 'acrylic' : 'none')
  win.setBackgroundColor(active ? CLEAR : solid)
  return active
}
