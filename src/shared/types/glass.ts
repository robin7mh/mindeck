/**
 * Glass: floating, translucent panels over a soft gradient in the accent's colors, in light and dark mode.
 *
 * Pure data and color math (no DOM/Node/Electron), shared with the phone app (its
 * `sync:shared` copies it): the desktop's theme puts these values on <html> and index.css
 * draws the panels from them; the phone paints the same tokens natively. A test samples
 * every gradient the way it is painted, so each one keeps the text readable (WCAG 4.5:1).
 */
/** Space-separated RGB channels, the format of every token in index.css. */
type Rgb = string
type Theme = 'dark' | 'light'

/** One soft light of a gradient: its color and strength at the center; it fades out to its ellipse's edge. */
export interface Light {
  rgb: Rgb
  alpha: number
}

export interface BackdropColors {
  base: Rgb
  lights: [Light, Light, Light]
}

/** Where the three lights sit, in % of the window: the center and the ellipse's radii. */
export const SPOTS = [
  { x: 8, y: -4, w: 78, h: 88 },
  { x: 96, y: 18, w: 62, h: 78 },
  { x: 56, y: 108, w: 88, h: 74 }
] as const

/** How strong the accent's three colors shine in the gradient, per theme. */
const ACCENT_ALPHA: Record<Theme, [number, number, number]> = { dark: [0.3, 0.22, 0.19], light: [0.2, 0.16, 0.16] }

/** HSL (degrees, 0–1, 0–1) → RGB channels. */
export function hsl(h: number, s: number, l: number): Rgb {
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
  }
  return `${f(0)} ${f(8)} ${f(4)}`
}

/**
 * The gradient's colors: the accent's own three colors over a base in its hue
 * (`hue` null: neutral, like the mono accent).
 */
export function backdropColors(theme: Theme, accent: { colors: [Rgb, Rgb, Rgb]; hue: number | null }): BackdropColors {
  const hue = accent.hue ?? 0
  const sat = accent.hue === null ? 0 : theme === 'dark' ? 0.45 : 0.4
  const base = theme === 'dark' ? hsl(hue, sat, 0.045) : hsl(hue, sat, 0.955)
  const [a, b, c] = ACCENT_ALPHA[theme]
  const [one, two, three] = accent.colors
  return { base, lights: [{ rgb: one, alpha: a }, { rgb: two, alpha: b }, { rgb: three, alpha: c }] }
}

/** The CSS background of a gradient: the lights, the first on top, over the base color. */
export function backdropCss(c: BackdropColors): string {
  const lights = c.lights.map(({ rgb, alpha }, i) => {
    const { x, y, w, h } = SPOTS[i]
    return `radial-gradient(${w}% ${h}% at ${x}% ${y}%, rgb(${rgb} / ${alpha}), rgb(${rgb} / 0))`
  })
  return [...lights, `rgb(${c.base})`].join(', ')
}

/**
 * The surfaces of Glass, per theme. `--fill-*` is what the panels are painted with and
 * `--fill-*-a` how much of it (tailwind.config.ts multiplies every `bg-panel/60` by it);
 * `--bg-*` stay solid colors for what paints its own ground (the editor, the terminal's
 * black, the graph) and for the near-solid surfaces of long text (`data-solid`).
 */
export const GLASS: Record<Theme, Record<string, string>> = {
  // Smoked glass: white frost would wash the text out over the gradient's lights (under 4.5:1 for muted text),
  // so dark panels are tinted dark, with a light edge; chips and hovered rows are lifted with white.
  dark: {
    '--bg-surface': '20 23 32',
    '--bg-panel': '24 27 37',
    '--bg-elevated': '36 40 52',
    '--fill-surface': '12 14 26',
    '--fill-surface-a': '0.2',
    '--fill-panel': '12 14 26',
    '--fill-panel-a': '0.32',
    '--fill-elevated': '255 255 255',
    '--fill-elevated-a': '0.07',
    '--border-hud': '255 255 255',
    '--border-hud-a': '0.31',
    '--border-hud-strong': '255 255 255',
    '--border-hud-strong-a': '0.5',
    '--text-primary': '246 247 251',
    '--text-secondary': '214 219 232',
    '--text-muted': '180 188 205'
  },
  // Frosted glass: white frost over a pale gradient, a dark hairline, chips darkened a touch.
  light: {
    '--bg-surface': '244 246 250',
    '--bg-panel': '250 251 253',
    '--bg-elevated': '236 239 245',
    '--fill-surface': '255 255 255',
    '--fill-surface-a': '0.4',
    '--fill-panel': '255 255 255',
    '--fill-panel-a': '0.58',
    '--fill-elevated': '15 23 42',
    '--fill-elevated-a': '0.06',
    '--border-hud': '15 23 42',
    '--border-hud-a': '0.24',
    '--border-hud-strong': '15 23 42',
    '--border-hud-strong-a': '0.42',
    '--text-primary': '13 18 30',
    '--text-secondary': '46 55 74',
    '--text-muted': '74 84 104'
  }
}

/**
 * Menus, popovers and sheets over content: nearly solid, since text lies beneath them
 * (index.css holds the same values as `--glass-float`; a test keeps the two equal).
 */
export const GLASS_FLOAT: Record<Theme, Light> = { dark: { rgb: '16 18 30', alpha: 0.9 }, light: { rgb: '252 253 255', alpha: 0.92 } }

/** The custom properties Glass sets on <html> (theme.ts removes them again for the other backgrounds). */
export const GLASS_PROPERTIES = [...Object.keys(GLASS.dark), '--bg-void', '--glass-backdrop']

/** The properties of Glass for one theme: the surfaces, the gradient's base color as `--bg-void` and the gradient. */
export function glassTokens(theme: Theme, colors: BackdropColors): Record<string, string> {
  return { ...GLASS[theme], '--bg-void': colors.base, '--glass-backdrop': backdropCss(colors) }
}

/**
 * Transparent (the desktop app on macOS and Windows 11): pale, neutral panels — no gradient,
 * no tint in the accent's hue — and the desktop showing through the window around and under
 * them. `--clear-veil` is the thin film over the whole window that makes the app look pale;
 * the `--bg-*` stay solid colors for what paints its own ground, and for the window that
 * isn't see-through yet (it shows `--bg-void` then).
 */
export const CLEAR: Record<Theme, Record<string, string>> = {
  dark: {
    '--bg-void': '14 14 17',
    '--bg-surface': '22 22 26',
    '--bg-panel': '27 27 31',
    '--bg-elevated': '40 40 46',
    '--fill-surface': '14 14 18',
    '--fill-surface-a': '0.24',
    '--fill-panel': '14 14 18',
    '--fill-panel-a': '0.4',
    '--fill-elevated': '255 255 255',
    '--fill-elevated-a': '0.09',
    '--border-hud': '255 255 255',
    '--border-hud-a': '0.2',
    '--border-hud-strong': '255 255 255',
    '--border-hud-strong-a': '0.34',
    '--text-primary': '250 250 252',
    '--text-secondary': '226 228 234',
    '--text-muted': '196 200 208',
    '--clear-solid-a': '0.86',
    '--clear-veil': 'rgb(0 0 0 / 0.22)'
  },
  light: {
    '--bg-void': '238 239 242',
    '--bg-surface': '245 246 248',
    '--bg-panel': '251 251 252',
    '--bg-elevated': '234 235 239',
    '--fill-surface': '255 255 255',
    '--fill-surface-a': '0.4',
    '--fill-panel': '255 255 255',
    '--fill-panel-a': '0.56',
    '--fill-elevated': '0 0 0',
    '--fill-elevated-a': '0.05',
    '--border-hud': '0 0 0',
    '--border-hud-a': '0.14',
    '--border-hud-strong': '0 0 0',
    '--border-hud-strong-a': '0.26',
    '--text-primary': '10 12 16',
    '--text-secondary': '34 38 46',
    '--text-muted': '58 62 72',
    '--clear-solid-a': '0.86',
    '--clear-veil': 'rgb(255 255 255 / 0.55)'
  }
}

/** The custom properties Transparent sets on <html> (theme.ts removes them again for the other backgrounds). */
export const CLEAR_PROPERTIES = Object.keys(CLEAR.dark)

/** How see-through Transparent is, in %: 0 is solid, 50 its look as designed (CLEAR), 100 nearly bare. */
export const TRANSPARENCY = { min: 0, max: 100, step: 5, default: 50 } as const

/** What 100 % leaves of each opacity: nothing of the veil, and enough of the panels to tell them apart and to read on. */
const LEFT: Record<string, number> = { '--fill-surface-a': 0.4, '--fill-panel-a': 0.4, '--clear-solid-a': 0.6, '--clear-veil': 0 }

/** Transparent's properties at a transparency: from 50 % down every opacity grows to solid, up it thins out. */
export function clearTokens(theme: Theme, transparency: number): Record<string, string> {
  const at = (opacity: number, left: number) => {
    const a = transparency <= 50 ? 1 - (1 - opacity) * (transparency / 50) : opacity * (1 - (1 - left) * ((transparency - 50) / 50))
    return String(Number(a.toFixed(3)))
  }
  const tokens = { ...CLEAR[theme] }
  // The opacity is the whole value, or (the veil) the last number of a color.
  for (const [name, left] of Object.entries(LEFT)) tokens[name] = tokens[name].replace(/[\d.]+(?=\)?$)/, (a) => at(Number(a), left))
  return tokens
}

// ——— Color math: what the gradient and the panels over it paint, and how readable text is there. ———

type Px = [number, number, number]

const channels = (rgb: Rgb): Px => rgb.split(' ').map(Number) as Px

/** `top` with opacity `alpha` over `under` — the browser blends in sRGB. */
function over(top: Px, alpha: number, under: Px): Px {
  return under.map((u, i) => top[i] * alpha + u * (1 - alpha)) as Px
}

/** What the gradient paints at (x, y), in % of the window: the base, then the lights from the lowest up. */
export function backdropAt(c: BackdropColors, x: number, y: number): Px {
  let px = channels(c.base)
  for (let i = c.lights.length - 1; i >= 0; i--) {
    const { x: cx, y: cy, w, h } = SPOTS[i]
    const reach = Math.max(0, 1 - Math.hypot((x - cx) / w, (y - cy) / h))
    px = over(channels(c.lights[i].rgb), c.lights[i].alpha * reach, px)
  }
  return px
}

/** WCAG relative luminance. */
function luminance(px: Px): number {
  const [r, g, b] = px.map((v) => {
    const s = v / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast ratio of two colors. */
export function contrast(a: Px, b: Px): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/**
 * The lowest contrast a text color gets anywhere on the window: on a panel (`raised`: on
 * a chip or a hovered row in it too) over every point of the gradient, sampled every 2 %.
 * `share` scales the panel's fill: 0 is text right on the gradient (the desktop's title
 * bar, the phone's headings), 0.9 a phone card at 90 % of the fill.
 */
export function worstContrast(theme: Theme, colors: BackdropColors, text: Rgb, raised = false, share = 1): number {
  const t = GLASS[theme]
  const fill = (name: string): [Px, number] => [channels(t[`--fill-${name}`]), Number(t[`--fill-${name}-a`])]
  const [panel, fullA] = fill('panel')
  const panelA = fullA * share
  const [raise, raiseA] = fill('elevated')
  const ink = channels(text)
  let worst = Infinity
  for (let x = 0; x <= 100; x += 2) {
    for (let y = 0; y <= 100; y += 2) {
      let ground = over(panel, panelA, backdropAt(colors, x, y))
      if (raised) ground = over(raise, raiseA, ground)
      worst = Math.min(worst, contrast(ink, ground))
    }
  }
  return worst
}
