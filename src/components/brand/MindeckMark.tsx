import { useId } from 'react'
import { ACCENTS, useAppearance } from '@/lib/theme'

// The reactor's parts, the very shapes of the app icon (build/brand/logo.mjs).
const LIGHTS = [[793.4, 793.4], [230.6, 793.4], [230.6, 230.6], [793.4, 230.6]]
const DECK = 'translate(512 512) scale(0.9) translate(-512 -494)'
const TOP = 'M512 262L800 406L512 550L224 406Z'
const MIDDLE = 'M224 494L512 638L800 494'
const LOWER = 'M224 582L512 726L800 582'

/** A color's channels at full brightness: the same hue, its strongest channel at 255. */
const lit = (rgb: string) => {
  const channels = rgb.split(' ').map(Number)
  const k = 255 / Math.max(...channels)
  return `rgb(${channels.map((c) => Math.round(c * k)).join(' ')})`
}

/** `p` % of `other` in `color`. */
const mix = (color: string, other: string, p: number) => `color-mix(in srgb, ${color}, ${other} ${p}%)`

/**
 * Mindeck's logo inside the app, `size` px square: the app icon's ring and deck without the tile
 * behind them, in the user's accent (with cyan, the brand's own colors). The dark theme's glow
 * reaches a little beyond the square. The icon in the Dock, the tray and the browser tab stay as they are.
 */
export function MindeckMark({ size, className }: { size: number; className?: string }) {
  const glow = `${useId().replaceAll(':', '')}-glow`
  const accent = useAppearance((s) => s.appearance.accent)
  const dark = useAppearance((s) => s.theme) === 'dark'
  const [main, second] = ACCENTS[accent][dark ? 'dark' : 'light'].map((rgb) => `rgb(${rgb})`)
  const [bright, brightSecond] = ACCENTS[accent].dark.map((rgb) => `rgb(${rgb})`)
  // As in the icon: on dark the top layer and the lights are the palest, on light the deepest.
  const top = dark ? mix(lit(ACCENTS[accent].dark[0]), 'white', 69) : main
  const ring = dark ? main : mix(main, bright, 45)
  const lower = dark ? second : mix(second, brightSecond, 40)

  const arcs = { cx: 512, cy: 512, r: 398, fill: 'none', strokeWidth: 58, strokeDasharray: '493.8 131.3', strokeDashoffset: 246.9 }
  return (
    <svg viewBox="72 72 880 880" width={size} height={size} aria-hidden="true" data-accent={accent} className={className} style={{ overflow: 'visible' }}>
      {dark && (
        <>
          <defs>
            <filter id={glow} x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation={16} />
            </filter>
          </defs>
          <g filter={`url(#${glow})`} opacity={0.7}>
            <circle {...arcs} stroke={ring} />
            <path transform={DECK} d={TOP} fill={mix(lit(ACCENTS[accent].dark[0]), 'white', 34)} />
          </g>
        </>
      )}
      <circle {...arcs} stroke={ring} strokeLinecap="round" />
      {LIGHTS.map(([x, y]) => (
        <circle key={`${x} ${y}`} cx={x} cy={y} r={32} fill={top} />
      ))}
      <g transform={DECK} fill="none" strokeWidth={52} strokeLinecap="round" strokeLinejoin="round">
        <path d={LOWER} stroke={lower} />
        <path d={MIDDLE} stroke={ring} />
        <path d={TOP} fill={top} stroke={top} />
      </g>
    </svg>
  )
}
