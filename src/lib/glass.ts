/**
 * Glass: floating, translucent panels over a soft gradient, in light and dark mode.
 *
 * Pure data and color math (no DOM): the theme (theme.ts) puts these values on <html>,
 * index.css draws the panels from them, and a test samples every gradient the way CSS
 * paints it, so each one keeps the text readable (WCAG 4.5:1).
 */
import type { SharedBackdrop } from '@shared/types/appearance'

/** Space-separated RGB channels, the format of every token in index.css. */
type Rgb = string
type Theme = 'dark' | 'light'
export type Backdrop = SharedBackdrop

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

/** The three gradients of their own; `accent` is made from the accent color (backdropColors). */
const FIXED: Record<Exclude<Backdrop, 'accent'>, Record<Theme, BackdropColors>> = {
  // Northern lights: teal, a breath of green, violet.
  aurora: {
    dark: { base: '6 11 20', lights: [{ rgb: '20 160 150', alpha: 0.4 }, { rgb: '124 84 230', alpha: 0.34 }, { rgb: '40 150 110', alpha: 0.3 }] },
    light: { base: '238 245 246', lights: [{ rgb: '110 225 205', alpha: 0.5 }, { rgb: '196 178 252', alpha: 0.55 }, { rgb: '170 236 205', alpha: 0.5 }] }
  },
  // Dusk: indigo, rose, a warm glow low down.
  dusk: {
    dark: { base: '13 9 24', lights: [{ rgb: '92 84 220', alpha: 0.4 }, { rgb: '210 70 140', alpha: 0.3 }, { rgb: '230 120 60', alpha: 0.26 }] },
    light: { base: '247 242 248', lights: [{ rgb: '178 184 252', alpha: 0.55 }, { rgb: '248 176 214', alpha: 0.5 }, { rgb: '253 196 140', alpha: 0.5 }] }
  },
  // Deep sea: navy, petrol, a little cyan.
  deepsea: {
    dark: { base: '4 10 22', lights: [{ rgb: '20 104 150', alpha: 0.42 }, { rgb: '40 80 200', alpha: 0.32 }, { rgb: '10 150 170', alpha: 0.26 }] },
    light: { base: '236 243 250', lights: [{ rgb: '140 205 250', alpha: 0.5 }, { rgb: '160 190 252', alpha: 0.5 }, { rgb: '150 232 240', alpha: 0.45 }] }
  }
}

/** How strong the accent's three colors shine in the `accent` gradient (they are vivid; the fixed ones are mixed softer). */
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
 * A gradient's colors. `accent` is the accent's own three colors over a base in its hue
 * (`hue` null: neutral, like the mono accent).
 */
export function backdropColors(backdrop: Backdrop, theme: Theme, accent: { colors: [Rgb, Rgb, Rgb]; hue: number | null }): BackdropColors {
  if (backdrop !== 'accent') return FIXED[backdrop][theme]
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

/** The custom properties Glass sets on <html> (theme.ts removes them again for the other backgrounds). */
export const GLASS_PROPERTIES = [...Object.keys(GLASS.dark), '--bg-void', '--glass-backdrop']

/** The properties of Glass for one theme and gradient: the surfaces, the base color as `--bg-void` and the gradient. */
export function glassTokens(theme: Theme, colors: BackdropColors): Record<string, string> {
  return { ...GLASS[theme], '--bg-void': colors.base, '--glass-backdrop': backdropCss(colors) }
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
 */
export function worstContrast(theme: Theme, colors: BackdropColors, text: Rgb, raised = false): number {
  const t = GLASS[theme]
  const fill = (name: string): [Px, number] => [channels(t[`--fill-${name}`]), Number(t[`--fill-${name}-a`])]
  const [panel, panelA] = fill('panel')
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
