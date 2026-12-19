import type { ReactNode } from 'react'
import { Check, Monitor, Moon, Palette, RotateCcw, SunMedium, type LucideIcon } from 'lucide-react'
import { Card } from '@/components/ui/Card'
import { TechLabel } from '@/components/ui/TechLabel'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'
import { relaunchForSeeThrough, useSeeThrough } from '@/lib/seeThrough'
import { ACCENTS, DEFAULT_APPEARANCE, MODES, SURFACES, useAppearance, type Accent, type Mode } from '@/lib/theme'
import { surfaceHint, swatchLook } from './swatches'

const MODE_ICONS: Record<Mode, LucideIcon> = { dark: Moon, light: SunMedium, system: Monitor }

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <TechLabel className="text-text-muted">{label}</TechLabel>
      {children}
      {hint && <p className="font-sans text-[12.5px] text-text-muted">{hint}</p>}
    </div>
  )
}

/** Segmented radio buttons, styled like the language switch. */
function Segmented<T extends string>({ label, options, value, onChange }: { label: string; options: { id: T; label: string; icon: LucideIcon }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex self-start gap-0.5 rounded-md bg-elevated p-[3px]">
      {options.map(({ id, label: text, icon: Icon }) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={value === id}
          onClick={() => onChange(id)}
          className={cn(
            'flex h-[30px] items-center gap-1.5 rounded-sm px-3 font-sans text-[13px] font-medium transition-colors',
            value === id ? 'bg-panel text-text-primary shadow-[0_1px_2px_rgb(0_0_0/0.25)]' : 'text-text-secondary hover:text-text-primary'
          )}
        >
          <Icon size={14} strokeWidth={1.75} />
          {text}
        </button>
      ))}
    </div>
  )
}

/** Theme, accent color and background (Glass with its gradient) — per device. */
export function AppearanceCard() {
  const t = useT()
  const s = t.settings
  const appearance = useAppearance((st) => st.appearance)
  const theme = useAppearance((st) => st.theme)
  const update = useAppearance((st) => st.update)
  const light = theme === 'light'
  const isDefault = JSON.stringify(appearance) === JSON.stringify(DEFAULT_APPEARANCE)
  const seeThrough = useSeeThrough()
  // Transparent only where the window can show the desktop (or when it was chosen elsewhere, so it stays visible).
  const surfaces = SURFACES.filter((id) => id !== 'clear' || seeThrough.supported || appearance.surface === 'clear')
  const bothModes = appearance.surface === 'glass' || appearance.surface === 'clear'

  return (
    // Columns by the card's own width, not the window's: in the setup dialog it is narrower than the screen.
    <Card icon={Palette} title={s.appearanceCard} className="@container pane-lg:col-span-2">
      <div className="grid gap-4 @2xl:grid-cols-2 @4xl:grid-cols-3">
        <Field label={s.themeMode}>
          <Segmented label={s.themeMode} value={appearance.mode} onChange={(mode) => update({ mode })} options={MODES.map((id) => ({ id, label: s.themeModes[id], icon: MODE_ICONS[id] }))} />
        </Field>

        <Field label={s.accent} hint={s.accents[appearance.accent]}>
          <div role="radiogroup" aria-label={s.accent} className="flex flex-wrap gap-2">
            {(Object.keys(ACCENTS) as Accent[]).map((id) => {
              const [main, second] = ACCENTS[id][theme]
              const on = appearance.accent === id
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={s.accents[id]}
                  title={s.accents[id]}
                  onClick={() => update({ accent: id })}
                  className={cn(
                    'flex h-8 w-8 items-center justify-center rounded-full ring-offset-2 ring-offset-panel transition-transform',
                    on ? 'ring-2 ring-text-primary' : 'hover:scale-105'
                  )}
                  style={{ background: `linear-gradient(135deg, rgb(${main}), rgb(${second}))` }}
                >
                  {on && <Check size={13} strokeWidth={3} className={light ? 'text-panel' : 'text-void'} />}
                </button>
              )
            })}
          </div>
        </Field>

        {/* The dark backgrounds apply to dark mode; Glass and Transparent to both — so all of them stay choosable in light mode. */}
        <Field label={s.surface} hint={light && !bothModes ? s.surfaceDarkOnly : surfaceHint(s, appearance.surface, false)}>
          <div role="radiogroup" aria-label={s.surface} className="grid grid-cols-[repeat(auto-fill,minmax(76px,1fr))] gap-2">
            {surfaces.map((id) => {
              const look = swatchLook(id, appearance.accent, theme)
              const on = appearance.surface === id
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => update({ surface: id })}
                  className={cn(
                    'flex flex-col gap-2 rounded-md border p-1.5 text-left transition-colors',
                    on ? 'border-cyan/60 shadow-glow' : 'border-hud/50 hover:border-hud-strong'
                  )}
                >
                  <span className="flex h-12 overflow-hidden rounded-sm" style={{ background: look.ground }}>
                    <span className="block w-1/4" style={{ background: look.side, borderRight: `1px solid ${look.line}` }} />
                    <span className="m-2 flex flex-1 items-end rounded-xs border p-1" style={{ background: look.panel, borderColor: look.line }}>
                      <span className="block h-1 w-1/2 rounded-full bg-cyan" />
                    </span>
                  </span>
                  <span className={cn('px-0.5 font-sans text-[12.5px] font-medium', on ? 'text-text-primary' : 'text-text-secondary')}>{s.surfaces[id]}</span>
                </button>
              )
            })}
          </div>
        </Field>
      </div>

      {/* macOS makes a window transparent only when it is created. */}
      {appearance.surface === 'clear' && seeThrough.restart && (
        <div className="mt-4 flex items-center justify-between gap-4">
          <p className="font-sans text-[12.5px] text-text-muted">{s.clearRestart}</p>
          <button
            type="button"
            onClick={relaunchForSeeThrough}
            className="flex h-8 shrink-0 items-center rounded-md border border-hud/60 px-3 font-sans text-[13px] font-medium text-text-primary transition-colors hover:bg-elevated"
          >
            {s.clearRestartButton}
          </button>
        </div>
      )}

      <div className="-mx-4 -mb-4 mt-4 flex items-center justify-between gap-2 rounded-b-lg border-t border-hud/40 bg-surface/60 px-4 py-3">
        <span className="font-sans text-[12.5px] text-text-muted">{s.appearanceHint}</span>
        <button
          type="button"
          disabled={isDefault}
          onClick={() => useAppearance.getState().reset()}
          className="flex h-8 items-center gap-1.5 rounded-md border border-hud/60 px-3 font-sans text-[13px] font-medium text-text-primary transition-colors hover:bg-elevated disabled:opacity-40"
        >
          <RotateCcw size={14} strokeWidth={1.75} /> {s.resetAppearance}
        </button>
      </div>
    </Card>
  )
}
