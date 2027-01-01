import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '@/lib/i18n'
import { useOverlay } from '@/lib/overlay'
import { useMusic } from '../store'
import { Controls, Cover, Favorites, MusicError, Progress, Source, Volume } from './parts'

/** Top bar: what plays, with play/pause and skip; a click on the title opens the small player. */
export function MusicChip() {
  const t = useT().music
  useEffect(() => useMusic.getState().connect(), [])
  const now = useMusic((s) => s.state?.now)
  const [place, setPlace] = useState<{ top: number; right: number } | null>(null)
  const chip = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const open = !!place && !!now
  useOverlay(open)

  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => {
      const at = e.target as Node
      if (!chip.current!.contains(at) && !panel.current!.contains(at)) setPlace(null)
    }
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && setPlace(null)
    window.addEventListener('mousedown', outside)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('mousedown', outside)
      window.removeEventListener('keydown', escape)
    }
  }, [open])

  if (!now) return null

  const toggle = () => {
    if (place) return setPlace(null)
    const r = chip.current!.getBoundingClientRect()
    setPlace({ top: r.bottom + 8, right: Math.max(8, window.innerWidth - r.right) })
  }

  return (
    <div ref={chip} className="no-drag flex h-8 min-w-0 items-center gap-1 rounded-md border border-hud/45 pl-1 pr-1 transition-colors hover:border-hud-strong/70">
      <Cover size={24} now={now} />
      <button type="button" aria-label={t.player} aria-expanded={open} onClick={toggle} className="hidden max-w-[170px] truncate px-1 text-left font-sans text-[12px] text-text-secondary hover:text-text-primary lg:block">
        <span className="font-medium text-text-primary">{now.title}</span>
        {now.artist && <span className="text-text-muted"> · {now.artist}</span>}
      </button>
      <Controls now={now} />
      {open &&
        createPortal(
          <div ref={panel} role="dialog" aria-label={t.player} style={place!} className="fixed z-50 flex w-[320px] flex-col gap-3 rounded-lg border border-hud/60 bg-panel p-4 shadow-xl backdrop-blur-xl">
            <div className="flex items-center gap-3">
              <Cover size={64} now={now} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-sans text-[14px] font-semibold text-text-primary">{now.title}</p>
                <p className="truncate font-sans text-[12.5px] text-text-secondary">{now.artist}</p>
                <Source now={now} className="mt-1" />
              </div>
            </div>
            <Progress now={now} />
            <div className="flex items-center justify-between gap-2">
              <Controls now={now} big />
              <Volume now={now} />
            </div>
            <Favorites />
            <button
              type="button"
              onClick={() => {
                setPlace(null)
                useMusic.setState({ setup: true })
              }}
              className="self-start font-sans text-[12px] text-cyan hover:underline"
            >
              {t.setup}
            </button>
            <MusicError />
          </div>,
          document.body
        )}
    </div>
  )
}
