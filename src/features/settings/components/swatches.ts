import { cn } from '@/lib/cn'
import type { useT } from '@/lib/i18n'
import { CLEAR } from '@shared/types/glass'
import { glassFor, surfaceTokens, type Accent, type Surface, type Theme } from '@/lib/theme'

/** The colors of a background's miniature: the window's ground, its side bar, a panel and their lines. */
export interface SwatchLook {
  ground: string
  side: string
  panel: string
  line: string
}

/**
 * A background as its miniature shows it: the dark ones always in their dark colors (they
 * apply to dark mode only), Glass in the current mode, over its gradient in the accent's colors,
 * Transparent in the current mode, over a checkerboard.
 */
export function swatchLook(id: Surface, accent: Accent, theme: Theme): SwatchLook {
  if (id === 'clear') {
    // A checkerboard stands for "what lies behind the window", under a pale panel.
    const t = CLEAR[theme]
    const fill = `rgb(${t['--fill-panel']} / ${t['--fill-panel-a']})`
    const check = theme === 'dark' ? 'rgb(255 255 255 / 0.14)' : 'rgb(0 0 0 / 0.09)'
    return { ground: `repeating-conic-gradient(${check} 0 25%, transparent 0 50%) 0 0 / 10px 10px`, side: fill, panel: fill, line: `rgb(${t['--border-hud']} / ${t['--border-hud-a']})` }
  }
  if (id === 'glass') {
    const g = glassFor(theme, accent)
    const fill = `rgb(${g['--fill-panel']} / ${g['--fill-panel-a']})`
    return { ground: g['--glass-backdrop'], side: fill, panel: fill, line: `rgb(${g['--border-hud']} / ${Number(g['--border-hud-a']) * 0.6})` }
  }
  const t = surfaceTokens(id, accent)
  return { ground: `rgb(${t['--bg-void']})`, side: `rgb(${t['--bg-surface']})`, panel: `rgb(${t['--bg-panel']})`, line: `rgb(${t['--border-hud']} / 0.6)` }
}

/**
 * The picker's columns (inside an `@container`): all backgrounds side by side, equally wide, where the
 * longest name fits its button; in a narrower pane three (or two) in a row — never one left over by chance.
 */
export const surfaceColumns = (count: number): string => cn('grid gap-2', count > 4 ? 'grid-cols-3 @min-[470px]:grid-cols-5' : 'grid-cols-2 @min-[374px]:grid-cols-4')

/** The hint under the background picker: Glass and Transparent apply in both modes, the others in dark mode. */
export function surfaceHint(s: ReturnType<typeof useT>['settings'], surface: Surface, darkOnlyFirst: boolean): string {
  if (surface === 'glass' || surface === 'clear') return s.surfaceHints[surface]
  return darkOnlyFirst ? `${s.surfaceDarkOnly} ${s.surfaceHints[surface]}` : s.surfaceHints[surface]
}
