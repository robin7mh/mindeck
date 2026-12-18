// The look every device of a core shares: the desktop, its web UI and the paired phones.
// Accent and background only — light or dark stays each device's own (a phone at night,
// the desktop by day). Pure module (no DOM/Node/Electron) so it compiles under every tsconfig.

export const SHARED_ACCENTS = ['cyan', 'blue', 'violet', 'pink', 'red', 'green', 'amber', 'mono'] as const
export const SHARED_SURFACES = ['cyber', 'black', 'graphite', 'glass'] as const
/** Glass's gradient behind the panels: one in the accent's colors, three of its own. */
export const SHARED_BACKDROPS = ['accent', 'aurora', 'dusk', 'deepsea'] as const

export type SharedAccent = (typeof SHARED_ACCENTS)[number]
export type SharedSurface = (typeof SHARED_SURFACES)[number]
export type SharedBackdrop = (typeof SHARED_BACKDROPS)[number]

export const DEFAULT_BACKDROP: SharedBackdrop = 'accent'

export interface SharedAppearance {
  accent: SharedAccent
  /**
   * The background: in dark mode tinted in the accent's hue (`cyber`) or neutral; `glass`
   * (floating panels over a gradient) in light and dark mode alike.
   */
  surface: SharedSurface
  /** Glass's gradient. Devices from before Glass send none; the core keeps the one it has. */
  backdrop?: SharedBackdrop
}
