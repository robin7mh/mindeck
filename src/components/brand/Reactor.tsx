import { useAppearance } from '@/lib/theme'
import { cn } from '@/lib/cn'

/*
 * The reactor of the logo (build/brand/logo.mjs) in the accent: the mark without its tile, and the
 * halo that turns around it — the phone's Core has the same (mindeck-mobile src/components/reactor.tsx).
 */

/** Dash pattern for the logo's ring at radius `r`: four arcs centred on the axes, the gaps (21 % of each quarter) on the diagonals. */
function ringDash(r: number) {
  const quarter = (Math.PI * r) / 2
  const dash = quarter * 0.79
  return { strokeDasharray: `${dash} ${quarter - dash}`, strokeDashoffset: dash / 2 }
}

/** Where the four lights sit: on the diagonals of a ring of radius `r` around (c, c). */
const lights = (c: number, r: number) => [45, 135, 225, 315].map((deg) => [c + r * Math.cos((deg * Math.PI) / 180), c + r * Math.sin((deg * Math.PI) / 180)] as const)

// The deck in the logo's 1024 units, already scaled by 0.9 about the centre as logo.mjs does.
const TOP = 'M512 303.2L771.2 432.8L512 562.4L252.8 432.8Z'
const MIDDLE = 'M252.8 512L512 641.6L771.2 512'
const LOWER = 'M252.8 591.2L512 720.8L771.2 591.2'

/** The logo without its tile, in the accent: the deck's lower layers fainter, as the logo's depth. */
export function ReactorMark({ size, className }: { size: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 1024 1024" aria-hidden className={cn('text-cyan', className)}>
      <circle cx={512} cy={512} r={398} fill="none" stroke="currentColor" strokeWidth={58} strokeLinecap="round" {...ringDash(398)} />
      {lights(512, 398).map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r={32} fill="currentColor" />
      ))}
      <path d={LOWER} fill="none" stroke="currentColor" strokeOpacity={0.45} strokeWidth={46.8} strokeLinecap="round" strokeLinejoin="round" />
      <path d={MIDDLE} fill="none" stroke="currentColor" strokeOpacity={0.72} strokeWidth={46.8} strokeLinecap="round" strokeLinejoin="round" />
      <path d={TOP} fill="currentColor" stroke="currentColor" strokeWidth={46.8} strokeLinejoin="round" />
    </svg>
  )
}

/** The phone's halo is 230 px: drawn in those units, it is the same picture at any size. */
const U = 230

/**
 * The reactor around Core's mark: a soft light, the logo's ring with its four lights turning slowly
 * one way and a dial of fine ticks the other — the core at work. The turns step a few times a second
 * (a smooth endless loop keeps Chromium compositing the window at 60 fps); `paused` while Core is
 * off screen, and still when the user prefers less motion (index.css). The caller places it.
 */
export function ReactorHalo({ size, paused, className }: { size: number; paused?: boolean; className?: string }) {
  const dark = useAppearance((s) => s.theme) === 'dark'
  const c = U / 2
  const ringR = U * 0.32
  const play = { animationPlayState: paused ? 'paused' : 'running' } as const
  const light = (a: number) => `rgb(var(--accent-cyan) / ${a})`
  return (
    <div aria-hidden className={cn('pointer-events-none text-cyan', className)} style={{ width: size, height: size }}>
      <div className="relative h-full w-full">
        <div
          className="absolute inset-0 rounded-full"
          style={{ background: `radial-gradient(closest-side, ${light(dark ? 0.24 : 0.16)}, ${light(dark ? 0.08 : 0.06)} 50%, ${light(0)})` }}
        />
        <div data-reactor="dial" className="absolute inset-0 animate-reactor-dial will-change-transform" style={play}>
          <svg width={size} height={size} viewBox={`0 0 ${U} ${U}`}>
            <circle cx={c} cy={c} r={U * 0.44} fill="none" stroke="currentColor" strokeOpacity={dark ? 0.22 : 0.26} strokeWidth={5} strokeDasharray="1.1 7" />
          </svg>
        </div>
        <div data-reactor="ring" className="absolute inset-0 animate-reactor-ring will-change-transform" style={play}>
          <svg width={size} height={size} viewBox={`0 0 ${U} ${U}`}>
            <circle cx={c} cy={c} r={ringR} fill="none" stroke="currentColor" strokeOpacity={dark ? 0.42 : 0.4} strokeWidth={1.6} strokeLinecap="round" {...ringDash(ringR)} />
            {lights(c, ringR).map(([x, y], i) => (
              <circle key={`g${i}`} cx={x} cy={y} r={7} fill="currentColor" fillOpacity={0.16} />
            ))}
            {lights(c, ringR).map(([x, y], i) => (
              <circle key={`l${i}`} cx={x} cy={y} r={2.6} fill="currentColor" />
            ))}
          </svg>
        </div>
      </div>
    </div>
  )
}
