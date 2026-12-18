import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'
import { BACKDROPS, glassFor, surfaceTokens, useAppearance, type Accent, type Backdrop, type Surface, type Theme } from '@/lib/theme'

/** The colors of a background's miniature: the window's ground, its side bar, a panel and their lines. */
export interface SwatchLook {
  ground: string
  side: string
  panel: string
  line: string
}

/**
 * A background as its miniature shows it: the dark ones always in their dark colors (they
 * apply to dark mode only), Glass in the current mode, over its gradient.
 */
export function swatchLook(id: Surface, accent: Accent, backdrop: Backdrop, theme: Theme): SwatchLook {
  if (id === 'glass') {
    const g = glassFor(theme, accent, backdrop)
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

/** Glass's four gradients, each as a miniature with a glass panel on it — shown while Glass is the background. */
export function BackdropPicker({ className }: { className?: string }) {
  const s = useT().settings
  const { accent, backdrop } = useAppearance((st) => st.appearance)
  const theme = useAppearance((st) => st.theme)
  const update = useAppearance((st) => st.update)
  return (
    <div role="radiogroup" aria-label={s.backdrop} className={cn('flex flex-wrap gap-2.5', className)}>
      {BACKDROPS.map((id) => {
        const look = swatchLook('glass', accent, id, theme)
        const on = backdrop === id
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => update({ backdrop: id })}
            className={cn(
              'flex w-[112px] flex-col gap-2 rounded-md border p-1.5 text-left transition-colors',
              on ? 'border-cyan shadow-glow' : 'border-hud/60 hover:border-hud-strong'
            )}
          >
            <span className="flex h-12 items-end rounded-sm p-2" style={{ background: look.ground }}>
              <span className="block h-5 w-full rounded-xs border" style={{ background: look.panel, borderColor: look.line }} />
            </span>
            <span className={cn('px-0.5 font-sans text-[12.5px]', on ? 'font-medium text-text-primary' : 'text-text-secondary')}>{s.backdrops[id]}</span>
          </button>
        )
      })}
    </div>
  )
}
