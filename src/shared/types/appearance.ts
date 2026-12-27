// The look every device of a core shares: the desktop, its web UI and the paired phones.
// Accent and background only — light or dark stays each device's own (a phone at night,
// the desktop by day). Pure module (no DOM/Node/Electron) so it compiles under every tsconfig.

export const SHARED_ACCENTS = ['cyan', 'blue', 'violet', 'pink', 'red', 'green', 'amber', 'mono'] as const
export const SHARED_SURFACES = ['cyber', 'black', 'graphite', 'glass', 'clear'] as const

export type SharedAccent = (typeof SHARED_ACCENTS)[number]
export type SharedSurface = (typeof SHARED_SURFACES)[number]

export interface SharedAppearance {
  accent: SharedAccent
  /**
   * The background: in dark mode tinted in the accent's hue (`cyber`) or neutral; `glass`
   * (floating panels over a gradient in the accent's colors) and `clear` (Transparent: pale,
   * neutral panels over the desktop's wallpaper) in light and dark mode alike. A desktop window
   * shows the wallpaper through itself, a phone gets it from the core (`wallpaper:get`); what
   * has neither shows Glass's gradient under the pale panels.
   */
  surface: SharedSurface
}

/**
 * The core's desktop wallpaper as the phones show it behind Transparent: phone-sized JPEGs,
 * base64. `dark` only where the wallpaper has a picture of its own for dark mode (macOS's
 * dynamic wallpapers, GNOME's dark one); otherwise `light` is the picture in both modes.
 */
export interface SharedWallpaper {
  /** Changes whenever the picture does — what a phone keeps it under. */
  id: string
  light: string
  dark?: string
}

/**
 * What `wallpaper:get` answers: the picture; `{ id, unchanged }` alone when the caller has
 * this one already (`have`); null when the core has none to show (a server, a wallpaper that is
 * a video or a plain color, a picture it cannot read).
 */
export type WallpaperReply = SharedWallpaper | { id: string; unchanged: true } | null
