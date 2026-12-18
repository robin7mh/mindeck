import { describe, expect, it } from 'vitest'
import { backdropAt, backdropColors, backdropCss, contrast, GLASS, GLASS_PROPERTIES, glassTokens, hsl, SPOTS, worstContrast } from '@/lib/glass'
import { ACCENTS, BACKDROPS, type Accent } from '@/lib/theme'

const THEMES = ['dark', 'light'] as const
const TEXT = ['--text-primary', '--text-secondary', '--text-muted'] as const

/** Every gradient Glass can show: the three of its own, and the accent one in each accent color. */
function everyGradient() {
  return THEMES.flatMap((theme) =>
    BACKDROPS.flatMap((backdrop) =>
      (backdrop === 'accent' ? (Object.keys(ACCENTS) as Accent[]) : (['cyan'] as Accent[])).map((accent) => ({
        theme,
        name: backdrop === 'accent' ? `${theme} accent/${accent}` : `${theme} ${backdrop}`,
        colors: backdropColors(backdrop, theme, { colors: ACCENTS[accent][theme], hue: ACCENTS[accent].hue })
      }))
    )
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

  it('draws the gradient CSS paints: three lights over the base, fading out to their ellipse', () => {
    const colors = backdropColors('dusk', 'dark', { colors: ACCENTS.cyan.dark, hue: ACCENTS.cyan.hue })
    const css = backdropCss(colors)
    expect(css.match(/radial-gradient\(/g)).toHaveLength(3)
    expect(css).toContain(`${SPOTS[0].w}% ${SPOTS[0].h}% at ${SPOTS[0].x}% ${SPOTS[0].y}%, rgb(${colors.lights[0].rgb} / ${colors.lights[0].alpha}), rgb(${colors.lights[0].rgb} / 0)`)
    expect(css.endsWith(`rgb(${colors.base})`)).toBe(true)
    // Far from every light, the base shows as it is; at a light's center, its color comes through.
    const lone = { base: '10 20 30', lights: [{ rgb: '255 0 0', alpha: 0.5 }, { rgb: '0 0 0', alpha: 0 }, { rgb: '0 0 0', alpha: 0 }] } as const
    expect(backdropAt({ ...lone, lights: [...lone.lights] }, 100, 100)).toEqual([10, 20, 30])
    expect(backdropAt({ ...lone, lights: [...lone.lights] }, SPOTS[0].x, SPOTS[0].y)).toEqual([132.5, 10, 15])
  })

  it('makes the accent gradient from the accent: its three colors over a base in its hue (mono: grey)', () => {
    const red = backdropColors('accent', 'dark', { colors: ACCENTS.red.dark, hue: ACCENTS.red.hue })
    expect(red.lights.map((l) => l.rgb)).toEqual(ACCENTS.red.dark)
    expect(red.base).toBe(hsl(0, 0.45, 0.045))
    const mono = backdropColors('accent', 'light', { colors: ACCENTS.mono.light, hue: ACCENTS.mono.hue })
    const [r, g, b] = mono.base.split(' ')
    expect(r === g && g === b).toBe(true)
    expect(backdropColors('aurora', 'light', { colors: ACCENTS.red.light, hue: 0 })).toBe(backdropColors('aurora', 'light', { colors: ACCENTS.cyan.light, hue: 215 }))
  })

  it('sets its surfaces, the base as the ground and the gradient — every property theme.ts may have to take away again', () => {
    const colors = backdropColors('aurora', 'light', { colors: ACCENTS.cyan.light, hue: 215 })
    const tokens = glassTokens('light', colors)
    expect(tokens['--bg-void']).toBe(colors.base)
    expect(tokens['--glass-backdrop']).toBe(backdropCss(colors))
    expect(tokens['--fill-panel-a']).toBe(GLASS.light['--fill-panel-a'])
    expect(Object.keys(tokens).sort()).toEqual([...GLASS_PROPERTIES].sort())
    expect(Object.keys(GLASS.dark).sort()).toEqual(Object.keys(GLASS.light).sort())
  })

  it('measures contrast like WCAG', () => {
    expect(contrast([255, 255, 255], [0, 0, 0])).toBeCloseTo(21, 5)
    expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5)
    expect(contrast([118, 118, 118], [255, 255, 255])).toBeCloseTo(4.54, 2)
    expect(contrast([5, 5, 5], [5, 5, 5])).toBe(1)
  })
})
