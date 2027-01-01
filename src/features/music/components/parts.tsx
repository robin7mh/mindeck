import { useEffect, useState, type CSSProperties, type InputHTMLAttributes } from 'react'
import { Music2, Pause, Play, SkipBack, SkipForward, Volume2 } from 'lucide-react'
import { ipc } from '@shared/ipc/client'
import type { NowPlaying } from '@shared/types/music'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'
import { showModule } from '@/features/palette/reveal'
import { errorCode, useMusic } from '../store'
import { clock, positionAt } from '../format'

export const control =
  'flex shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-elevated hover:text-text-primary disabled:pointer-events-none disabled:opacity-35'

/** A bar as Mindeck draws them everywhere (`.slider`): filled in the user's accent, with a smaller thumb. */
function Bar({ value, max, className, ...props }: InputHTMLAttributes<HTMLInputElement> & { value: number; max: number }) {
  return (
    <input
      type="range"
      min={0}
      max={max}
      value={value}
      style={{ '--thumb': '12px', '--at': max ? Math.min(1, value / max) : 0 } as CSSProperties}
      className={cn('slider min-w-0 disabled:cursor-default', className)}
      {...props}
    />
  )
}

/** Where the music comes from, in the accent while it plays. */
export function Source({ now, className }: { now: NowPlaying; className?: string }) {
  return (
    <span className={cn('inline-flex h-5 max-w-full items-center gap-1.5 rounded-full border px-2 font-sans text-[11px]', now.playing ? 'border-cyan/35 bg-cyan/10 text-cyan' : 'border-hud/45 text-text-muted', className)}>
      <span aria-hidden className={cn('h-1.5 w-1.5 shrink-0 rounded-full', now.playing ? 'bg-cyan' : 'bg-text-muted')} />
      <span className="truncate">{now.appName}</span>
    </span>
  )
}

/** To what plays: its app in front — or, when it is Mindeck's own browser, the browser. */
export function openSource(now: NowPlaying): void {
  if (now.appName === 'Mindeck') showModule('browser')
  void useMusic.getState().open()
}

export function Cover({ size, now }: { size: number; now: NowPlaying }) {
  const t = useT().music
  const cover = useMusic((s) => s.cover)
  return (
    <button
      type="button"
      onClick={() => openSource(now)}
      title={t.open(now.appName)}
      aria-label={t.open(now.appName)}
      style={{ width: size, height: size }}
      className="flex shrink-0 items-center justify-center overflow-hidden rounded-md border border-hud/45 bg-elevated text-cyan transition-colors hover:border-cyan/60"
    >
      {cover ? <img src={cover} alt="" className="h-full w-full object-cover" /> : <Music2 size={Math.round(size * 0.4)} />}
    </button>
  )
}

export function Controls({ now, big }: { now: NowPlaying; big?: boolean }) {
  const t = useT().music
  const command = useMusic((s) => s.command)
  const side = big ? 'h-9 w-9' : 'h-7 w-7'
  return (
    <div className="flex items-center gap-1">
      <button type="button" aria-label={t.previous} title={t.previous} disabled={!now.canPrevious} onClick={() => void command('previous')} className={cn(control, side)}>
        <SkipBack size={big ? 17 : 14} />
      </button>
      <button
        type="button"
        aria-label={now.playing ? t.pause : t.play}
        title={now.playing ? t.pause : t.play}
        onClick={() => void command('toggle')}
        className={cn(control, big ? 'h-11 w-11 bg-cyan text-void hover:bg-cyan hover:text-void hover:brightness-110' : side)}
      >
        {now.playing ? <Pause size={big ? 19 : 14} fill="currentColor" /> : <Play size={big ? 19 : 14} fill="currentColor" />}
      </button>
      <button type="button" aria-label={t.next} title={t.next} disabled={!now.canNext} onClick={() => void command('next')} className={cn(control, side)}>
        <SkipForward size={big ? 17 : 14} />
      </button>
    </div>
  )
}

/** The bar to see and move the position. Nothing for a live stream. */
export function Progress({ now }: { now: NowPlaying }) {
  const t = useT().music
  const [time, setTime] = useState(Date.now)
  const [dragged, setDragged] = useState<number>()
  useEffect(() => {
    setTime(Date.now())
    if (!now.playing) return
    const id = window.setInterval(() => setTime(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [now.playing, now.at])
  if (!now.duration) return null
  const position = dragged ?? positionAt(now, time)
  const drop = () => {
    if (dragged === undefined) return
    void useMusic.getState().seek(dragged)
    setDragged(undefined)
  }
  return (
    <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-text-muted">
      <span className="w-9 text-right">{clock(position)}</span>
      <Bar
        aria-label={t.position}
        max={Math.round(now.duration)}
        value={Math.round(position)}
        disabled={!now.canSeek}
        onChange={(e) => setDragged(Number(e.target.value))}
        onPointerUp={drop}
        onKeyUp={drop}
        className="flex-1"
      />
      <span className="w-9">{clock(now.duration)}</span>
    </div>
  )
}

/** Spotify's and Apple Music's own volume. Asked for by a click: macOS then asks the user once whether Mindeck may. */
export function Volume({ now }: { now: NowPlaying }) {
  const t = useT().music
  const [value, setValue] = useState<number>()
  useEffect(() => setValue(undefined), [now.app])
  if (now.appName !== 'Spotify' && now.appName !== 'Apple Music') return null
  const ask = async (next?: number) => {
    try {
      const volume = await ipc('music:volume', next === undefined ? {} : { value: next })
      if (volume !== null) setValue(volume)
    } catch (err) {
      useMusic.setState({ error: errorCode(err) })
    }
  }
  if (value === undefined)
    return (
      <button type="button" aria-label={t.volume} title={t.volume} onClick={() => void ask()} className={cn(control, 'h-7 w-7')}>
        <Volume2 size={14} />
      </button>
    )
  return (
    <label className="flex items-center gap-1.5 text-text-muted">
      <Volume2 size={14} />
      <Bar
        aria-label={t.volume}
        max={100}
        value={value}
        onChange={(e) => {
          setValue(Number(e.target.value))
          void ask(Number(e.target.value))
        }}
        className="w-24"
      />
    </label>
  )
}

/** The favorites, each one click to start. */
export function Favorites() {
  const favorites = useMusic((s) => s.state!.favorites)
  if (!favorites.length) return null
  return (
    <div className="flex flex-wrap gap-1.5">
      {favorites.map((f) => (
        <button
          key={f.id}
          type="button"
          onClick={() => void useMusic.getState().play(f.id)}
          className="flex h-[28px] max-w-[180px] items-center gap-1.5 rounded-md border border-hud/45 px-2.5 font-sans text-[12px] text-text-secondary transition-colors hover:border-hud-strong/70 hover:bg-elevated/60 hover:text-text-primary"
        >
          <Play size={10} fill="currentColor" className="shrink-0 text-cyan" />
          <span className="truncate">{f.name}</span>
        </button>
      ))}
    </div>
  )
}

export function MusicError() {
  const t = useT().music
  const error = useMusic((s) => s.error)
  if (!error) return null
  return (
    <p role="alert" className="font-sans text-[12px] text-danger">
      {t.errors[error as keyof typeof t.errors] ?? t.errors['music-failed']}
    </p>
  )
}
