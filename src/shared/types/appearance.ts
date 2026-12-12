// The look every device of a core shares: the desktop, its web UI and the paired phones.
// Accent and background only — light or dark stays each device's own (a phone at night,
// the desktop by day). Pure module (no DOM/Node/Electron) so it compiles under every tsconfig.

export const SHARED_ACCENTS = ['cyan', 'blue', 'violet', 'pink', 'red', 'green', 'amber', 'mono'] as const
export const SHARED_SURFACES = ['cyber', 'black', 'graphite'] as const

export type SharedAccent = (typeof SHARED_ACCENTS)[number]
export type SharedSurface = (typeof SHARED_SURFACES)[number]

export interface SharedAppearance {
  accent: SharedAccent
  /** The dark theme's background: tinted in the accent's hue (`cyber`), or neutral. */
  surface: SharedSurface
}
