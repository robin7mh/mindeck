import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { backdropAt, backdropColors, backdropCss, CLEAR, CLEAR_PROPERTIES, clearTokens, contrast, GLASS, GLASS_FLOAT, GLASS_PROPERTIES, glassTokens, hsl, SPOTS, TRANSPARENCY, worstContrast } from '@shared/types/glass'
import { ACCENTS, surfaceTokens, type Accent } from '@/lib/theme'

const THEMES = ['dark', 'light'] as const
const TEXT = ['--text-primary', '--text-secondary', '--text-muted'] as const

/** Every gradient Glass can show: one per accent color and theme. */
function everyGradient() {
  return THEMES.flatMap((theme) =>
    (Object.keys(ACCENTS) as Accent[]).map((accent) => ({
      theme,
      name: `${theme} ${accent}`,
      colors: backdropColors(theme, { colors: ACCENTS[accent][theme], hue: ACCENTS[accent].hue })
    }))
  )
}

describe('Glass', () => {
  it('keeps every text color at 4.5:1 or more on every gradient, on a panel and on a chip or hovered row in it', () => {
    const failing: string[] = []
    for (const { theme, name, colors } of everyGradient()) {
      for (const token of TEXT) {
        for (const raised of [false, true]) {
          const ratio = worstContrast(theme, colors, GLASS[theme][token], raised)
          if (ratio < 4.5) failing.push(`${name} ${token}${raised ? ' raised' : ''}: ${ratio.toFixed(2)}`)
        }
      }
    }
    expect(failing).toEqual([])
  })

  it('keeps them at 4.5:1 right on the gradient too (the title bar has no panel)', () => {
    const failing: string[] = []
    for (const { theme, name, colors } of everyGradient()) {
      for (const token of TEXT) {
        const ratio = worstContrast(theme, colors, GLASS[theme][token], false, 0)
        if (ratio < 4.5) failing.push(`${name} ${token}: ${ratio.toFixed(2)}`)
      }
    }
    expect(failing).toEqual([])
  })

  it('draws the gradient CSS paints: three lights over the base, fading out to their ellipse', () => {
    const colors = backdropColors('dark', { colors: ACCENTS.violet.dark, hue: ACCENTS.violet.hue })
    const css = backdropCss(colors)
    expect(css.match(/radial-gradient\(/g)).toHaveLength(3)
    expect(css).toContain(`${SPOTS[0].w}% ${SPOTS[0].h}% at ${SPOTS[0].x}% ${SPOTS[0].y}%, rgb(${colors.lights[0].rgb} / ${colors.lights[0].alpha}), rgb(${colors.lights[0].rgb} / 0)`)
    expect(css.endsWith(`rgb(${colors.base})`)).toBe(true)
    // Far from every light, the base shows as it is; at a light's center, its color comes through.
    const lone = { base: '10 20 30', lights: [{ rgb: '255 0 0', alpha: 0.5 }, { rgb: '0 0 0', alpha: 0 }, { rgb: '0 0 0', alpha: 0 }] } as const
    expect(backdropAt({ ...lone, lights: [...lone.lights] }, 100, 100)).toEqual([10, 20, 30])
    expect(backdropAt({ ...lone, lights: [...lone.lights] }, SPOTS[0].x, SPOTS[0].y)).toEqual([132.5, 10, 15])
  })

  it('makes the gradient from the accent: its three colors over a base in its hue (mono: grey)', () => {
    const red = backdropColors('dark', { colors: ACCENTS.red.dark, hue: ACCENTS.red.hue })
    expect(red.lights.map((l) => l.rgb)).toEqual(ACCENTS.red.dark)
    expect(red.base).toBe(hsl(0, 0.45, 0.045))
    expect(backdropColors('light', { colors: ACCENTS.red.light, hue: 0 }).base).toBe(hsl(0, 0.4, 0.955))
    const mono = backdropColors('light', { colors: ACCENTS.mono.light, hue: ACCENTS.mono.hue })
    const [r, g, b] = mono.base.split(' ')
    expect(r === g && g === b).toBe(true)
  })

  it('sets its surfaces, the base as the ground and the gradient — every property theme.ts may have to take away again', () => {
    const colors = backdropColors('light', { colors: ACCENTS.cyan.light, hue: 215 })
    const tokens = glassTokens('light', colors)
    expect(tokens['--bg-void']).toBe(colors.base)
    expect(tokens['--glass-backdrop']).toBe(backdropCss(colors))
    expect(tokens['--fill-panel-a']).toBe(GLASS.light['--fill-panel-a'])
    expect(Object.keys(tokens).sort()).toEqual([...GLASS_PROPERTIES].sort())
    expect(Object.keys(GLASS.dark).sort()).toEqual(Object.keys(GLASS.light).sort())
  })

  it("holds the floating surfaces' color as index.css does (the phone reads it from here)", () => {
    const css = readFileSync('src/index.css', 'utf8')
    const floats = [...css.matchAll(/--glass-float: (\d+ \d+ \d+);\s*--glass-float-a: ([\d.]+);/g)].map((m) => ({ rgb: m[1], alpha: Number(m[2]) }))
    expect(floats).toEqual([GLASS_FLOAT.dark, GLASS_FLOAT.light])
  })

  it('measures contrast like WCAG', () => {
    expect(contrast([255, 255, 255], [0, 0, 0])).toBeCloseTo(21, 5)
    expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5)
    expect(contrast([118, 118, 118], [255, 255, 255])).toBeCloseTo(4.54, 2)
    expect(contrast([5, 5, 5], [5, 5, 5])).toBe(1)
  })
})

describe('Transparent', () => {
  const OPACITIES = ['--fill-surface-a', '--fill-panel-a', '--clear-solid-a', '--clear-veil'] as const
  const opacities = (t: Record<string, string>) => OPACITIES.map((name) => Number(/([\d.]+)\)?$/.exec(t[name])![1]))

  it('at the default it is the look as designed; 0 % is solid; the more, the thinner everything is', () => {
    for (const theme of THEMES) {
      expect(clearTokens(theme, TRANSPARENCY.default)).toEqual(CLEAR[theme])
      expect(opacities(clearTokens(theme, TRANSPARENCY.min))).toEqual([1, 1, 1, 1])
      let before = [Infinity, Infinity, Infinity, Infinity]
      for (let v = TRANSPARENCY.min; v <= TRANSPARENCY.max; v += TRANSPARENCY.step) {
        const tokens = clearTokens(theme, v)
        const now = opacities(tokens)
        now.forEach((a, i) => expect(a).toBeLessThan(before[i]))
        before = now
        // Nothing but the opacities moves: colors, lines and text stay.
        expect(Object.keys(tokens)).toEqual(CLEAR_PROPERTIES)
        expect(CLEAR_PROPERTIES.filter((name) => tokens[name] !== CLEAR[theme][name]).every((name) => (OPACITIES as readonly string[]).includes(name))).toBe(true)
      }
      // At the end the veil is gone, and the panels still tell themselves apart.
      expect(before[3]).toBe(0)
      expect(Math.min(...before.slice(0, 3))).toBeGreaterThan(0.09)
    }
  })
})

describe('Red', () => {
  const px = (rgb: string) => rgb.split(' ').map(Number) as [number, number, number]
  const tokens = (rgb: Record<string, string>) => ['--bg-surface', '--bg-panel', '--bg-elevated'].map((n) => rgb[n])
  // Every ground red text can stand on: the dark backgrounds (cyber in red's hue) and the light theme (index.css).
  const darkGrounds = [...tokens(surfaceTokens('cyber', 'red')), ...tokens(surfaceTokens('cyber', 'cyan')), ...tokens(surfaceTokens('black', 'red')), ...tokens(surfaceTokens('graphite', 'red'))]
  const lightGrounds = ['255 255 255', '246 248 251', '232 237 244']
  const css = readFileSync('src/index.css', 'utf8')
  const danger = [...css.matchAll(/--accent-danger: (\d+ \d+ \d+);/g)].map((m) => m[1])
  const worst = (ink: string, grounds: string[]) => Math.min(...grounds.map((g) => contrast(px(ink), px(g))))

  it('the red accent and the danger color are as vivid as 4.5:1 text allows, on every surface of their mode', () => {
    expect(danger).toEqual([ACCENTS.red.dark[0], ACCENTS.red.light[0]])
    expect(worst(ACCENTS.red.dark[0], darkGrounds)).toBeGreaterThanOrEqual(4.5)
    expect(worst(ACCENTS.red.light[0], lightGrounds)).toBeGreaterThanOrEqual(4.5)
    // A primary button: the ground's color as its text, on red.
    expect(contrast(px(surfaceTokens('cyber', 'red')['--bg-void']), px(ACCENTS.red.dark[0]))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(px('238 242 247'), px(ACCENTS.red.light[0]))).toBeGreaterThanOrEqual(4.5)
  })
})
