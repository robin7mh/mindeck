import { useEffect } from 'react'
import { Music2, Settings2 } from 'lucide-react'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'
import { useMusic } from '../store'
import { MusicSetup } from './MusicSetup'
import { control, Controls, Cover, Favorites, MusicError, Progress, Volume } from './parts'

/** Core's player: what plays, big, in the colors of its cover — and the favorites to start something. */
export function MusicPanel() {
  const t = useT().music
  useEffect(() => useMusic.getState().connect(), [])
  const state = useMusic((s) => s.state)
  const cover = useMusic((s) => s.cover)
  if (!state?.available) return null
  const { now } = state
  const settings = (
    <button type="button" aria-label={t.setup} title={t.setup} onClick={() => useMusic.setState({ setup: true })} className={cn(control, 'h-7 w-7')}>
      <Settings2 size={14} />
    </button>
  )
  return (
    <section aria-label={t.title} className="relative overflow-hidden rounded-lg border border-hud/45 bg-surface px-5 py-4">
      {/* The cover, blurred, tints the panel. */}
      {now && cover && <img src={cover} alt="" aria-hidden className="pointer-events-none absolute inset-0 h-full w-full scale-150 object-cover opacity-20 blur-3xl" />}
      <div className="relative flex flex-col gap-3">
        {now ? (
          <div className="flex items-center gap-4">
            <Cover size={88} now={now} />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-sans text-[16px] font-semibold text-text-primary">{now.title}</p>
                  <p className="truncate font-sans text-[12.5px] text-text-secondary">{[now.artist, now.album, now.appName].filter(Boolean).join(' · ')}</p>
                </div>
                <Volume now={now} />
                {settings}
              </div>
              <Progress now={now} />
              <div className="flex justify-center">
                <Controls now={now} big />
              </div>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-elevated text-text-secondary">
              <Music2 size={15} />
            </span>
            <p className="min-w-0 flex-1 truncate font-sans text-[13px] text-text-secondary">{state.favorites.length ? t.idle : t.idleEmpty}</p>
            {settings}
          </div>
        )}
        <Favorites />
        <MusicError />
      </div>
      <MusicSetup />
    </section>
  )
}
