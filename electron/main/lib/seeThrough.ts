/**
 * The Transparent background (Settings → Appearance): the desktop shows through the window.
 *
 * macOS: every window is created transparent (macOS can make a window transparent only when it
 * is created), and the page paints its own ground — so the other backgrounds look as before and
 * Transparent switches at once: the page then paints only pale panels, and the wallpaper shows
 * through sharp, without the system's blur. Windows 11 (22H2 and later): Acrylic behind the
 * window, switched at once. Linux: a transparent window would have to give up resizing — not offered.
 */

/** The window calls this module needs (Electron's BrowserWindow has them all). */
export interface BackdropWindow {
  setBackgroundColor(color: string): void
  setBackgroundMaterial?(material: 'acrylic' | 'none'): void
  setHasShadow?(shadow: boolean): void
  invalidateShadow?(): void
  isDestroyed?(): boolean
}

/** The first Windows 11 build with Acrylic behind a window (22H2). */
const ACRYLIC_BUILD = 22621

const CLEAR = '#00000000'

/** How long the page takes to paint its new ground — then macOS draws the shadow from it again. */
export const SHADOW_AFTER_MS = 250

/** Whether this system can show the desktop through the window. `release` is `os.release()`. */
export function seeThroughSupported(platform: NodeJS.Platform, release: string): boolean {
  if (platform === 'darwin') return true
  if (platform !== 'win32') return false
  const [major, , build] = release.split('.').map(Number)
  return major >= 10 && build >= ACRYLIC_BUILD
}

/**
 * The options a new window takes. macOS: transparent, with the system's shadow kept (Electron
 * drops it for transparent windows) — the page paints the ground. Elsewhere: the solid ground.
 * Transparent then goes without that shadow (applySeeThrough).
 */
export function seeThroughWindowOptions(platform: NodeJS.Platform, solid: string): { transparent?: true; hasShadow?: true; backgroundColor: string } {
  return platform === 'darwin' ? { transparent: true, hasShadow: true, backgroundColor: CLEAR } : { backgroundColor: solid }
}

/**
 * Turns see-through on or off for a window; returns whether it is see-through now. `solid` is
 * the window's own ground for when it is off (Windows).
 */
export function applySeeThrough(win: BackdropWindow, on: boolean, ctx: { platform: NodeJS.Platform; release: string; solid: string }): boolean {
  const active = on && seeThroughSupported(ctx.platform, ctx.release)
  if (ctx.platform === 'darwin') {
    // macOS draws a transparent window's shadow from what the page paints. Over a see-through
    // ground that is the letters and lines alone: the shadow fell around each of them as a dark
    // outline (plainest on a 1x display) — so none while see-through; the panels draw their own.
    win.setHasShadow?.(!active)
    // A solid ground again: the shadow drawn from it once the page has painted it.
    if (!active)
      setTimeout(() => {
        if (!win.isDestroyed?.()) win.invalidateShadow?.()
      }, SHADOW_AFTER_MS)
  } else if (ctx.platform === 'win32') {
    win.setBackgroundMaterial?.(active ? 'acrylic' : 'none')
    win.setBackgroundColor(active ? CLEAR : ctx.solid)
  }
  return active
}
