import type { useT } from '@/lib/i18n'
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
 * apply to dark mode only), Glass in the current mode, over its gradient in the accent's colors.
 */
export function swatchLook(id: Surface, accent: Accent, theme: Theme): SwatchLook {
  if (id === 'glass') {
    const g = glassFor(theme, accent)
    const fill = `rgb(${g['--fill-panel']} / ${g['--fill-panel-a']})`
    return { ground: g['--glass-backdrop'], side: fill, panel: fill, line: `rgb(${g['--border-hud']} / ${Number(g['--border-hud-a']) * 0.6})` }
  }
  const t = surfaceTokens(id, accent)
  return { ground: `rgb(${t['--bg-void']})`, side: `rgb(${t['--bg-surface']})`, panel: `rgb(${t['--bg-panel']})`, line: `rgb(${t['--border-hud']} / 0.6)` }
}

/** The hint under the background picker: Glass applies in both modes, the others in dark mode. */
export function surfaceHint(s: ReturnType<typeof useT>['settings'], surface: Surface, darkOnlyFirst: boolean): string {
  if (surface === 'glass') return s.surfaceHints.glass
  return darkOnlyFirst ? `${s.surfaceDarkOnly} ${s.surfaceHints[surface]}` : s.surfaceHints[surface]
}
