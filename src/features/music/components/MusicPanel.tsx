import { useEffect } from 'react'
import { Music2, Settings2 } from 'lucide-react'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'
import { useMusic } from '../store'
import { MusicSetup } from './MusicSetup'
import { control, Controls, Cover, Favorites, MusicError, Progress, Source, Volume } from './parts'

/**
 * Core's player: what plays, big, on the same card as the rest of Core with a hint of the user's accent —
 * and the favorites to start something.
 * In a low pane (`pane-low`) one line: cover, title, play and next; the rest is in the top bar's player.
 */
export function MusicPanel() {
  const t = useT().music
  useEffect(() => useMusic.getState().connect(), [])
  const state = useMusic((s) => s.state)
  if (!state?.available) return null
  const { now } = state
  const settings = (
    <button type="button" aria-label={t.setup} title={t.setup} onClick={() => useMusic.setState({ setup: true })} className={cn(control, 'h-7 w-7', now && 'pane-low:hidden')}>
      <Settings2 size={14} />
    </button>
  )
  return (
    <section aria-label={t.title} className={cn(
        'relative overflow-hidden rounded-lg border border-hud/45 bg-surface px-5 py-4 pane-max-sm:px-4 pane-low:px-2 pane-low:py-1 pane-strip:flex pane-strip:h-full pane-strip:flex-col pane-strip:justify-center',
        // Nothing plays: no line for that where the room is smallest.
        !now && 'pane-short:hidden pane-strip:flex'
      )}
    >
      {now?.playing && <div aria-hidden className="pointer-events-none absolute inset-0 bg-linear-to-r from-cyan/10 to-transparent to-60%" />}
      <div className="relative flex flex-col gap-3 pane-low:gap-1">
        {now ? (
          <div className="flex items-center gap-4 pane-max-sm:gap-3 pane-max-sm:[&>button]:size-14! pane-low:gap-2 pane-low:[&>button]:size-8!">
            <Cover size={88} now={now} />
            <div className="flex min-w-0 flex-1 flex-col gap-1 pane-low:flex-row pane-low:items-center">
              <div className="flex items-center gap-2 pane-low:min-w-0 pane-low:flex-1">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-sans text-[16px] font-semibold text-text-primary pane-low:text-[12.5px] pane-low:leading-4">{now.title}</p>
                  <p className="truncate font-sans text-[12.5px] text-text-secondary pane-low:text-[11px] pane-low:leading-4">{[now.artist, now.album].filter(Boolean).join(' · ')}</p>
                </div>
                <Source now={now} className="pane-max-sm:hidden pane-low:hidden" />
                <div className="empty:hidden pane-low:hidden">
                  <Volume now={now} />
                </div>
                {settings}
              </div>
              <div className="empty:hidden pane-low:hidden">
                <Progress now={now} />
              </div>
              <div className="flex justify-center pane-low:shrink-0 pane-low:[&_button]:h-7 pane-low:[&_button]:w-7 pane-low:[&_button:first-child]:hidden">
                <Controls now={now} big />
              </div>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-elevated text-cyan">
              <Music2 size={15} />
            </span>
            <p className="min-w-0 flex-1 truncate font-sans text-[13px] text-text-secondary">{state.favorites.length ? t.idle : t.idleEmpty}</p>
            {settings}
          </div>
        )}
        <div className="empty:hidden pane-low:hidden">
          <Favorites />
        </div>
        <MusicError />
      </div>
      <MusicSetup />
    </section>
  )
}
