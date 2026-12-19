/**
 * The Transparent background (Settings → Appearance): the desktop shows through the window.
 *
 * macOS: the window itself is transparent and the page paints only pale panels, so the
 * wallpaper shows through sharp, without the system's blur. macOS makes a window transparent
 * only when it is created, so turning Transparent on takes a restart of Mindeck; turning it off
 * does not (the page paints its ground again). Windows 11 (22H2 and later): Acrylic behind the
 * window, switched at once. Linux: a transparent window would have to give up resizing — not offered.
 */

/** The window calls this module needs (Electron's BrowserWindow has them all). */
export interface BackdropWindow {
  setBackgroundColor(color: string): void
  setBackgroundMaterial?(material: 'acrylic' | 'none'): void
}

/** The first Windows 11 build with Acrylic behind a window (22H2). */
const ACRYLIC_BUILD = 22621

const CLEAR = '#00000000'

/** Whether this system can show the desktop through the window. `release` is `os.release()`. */
export function seeThroughSupported(platform: NodeJS.Platform, release: string): boolean {
  if (platform === 'darwin') return true
  if (platform !== 'win32') return false
  const [major, , build] = release.split('.').map(Number)
  return major >= 10 && build >= ACRYLIC_BUILD
}

/** The options a new window takes: on macOS a transparent one when Transparent is chosen. */
export function seeThroughWindowOptions(platform: NodeJS.Platform, wanted: boolean, solid: string): { transparent?: true; backgroundColor: string } {
  return platform === 'darwin' && wanted ? { transparent: true, backgroundColor: CLEAR } : { backgroundColor: solid }
}

/** Where see-through stands: shown now, or (macOS) waiting for a restart of Mindeck. */
export interface SeeThroughState {
  active: boolean
  restart: boolean
}

/**
 * Turns see-through on or off for a window. `transparentWindow`: the window was created
 * transparent (macOS); `solid` is the window's own ground for when it is off (Windows).
 */
export function applySeeThrough(
  win: BackdropWindow,
  on: boolean,
  ctx: { platform: NodeJS.Platform; release: string; transparentWindow: boolean; solid: string }
): SeeThroughState {
  if (ctx.platform === 'darwin') return { active: on && ctx.transparentWindow, restart: on && !ctx.transparentWindow }
  const active = on && seeThroughSupported(ctx.platform, ctx.release)
  if (ctx.platform === 'win32') {
    win.setBackgroundMaterial?.(active ? 'acrylic' : 'none')
    win.setBackgroundColor(active ? CLEAR : ctx.solid)
  }
  return { active, restart: false }
}
