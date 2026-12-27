import type { NowPlaying } from '@shared/types/music'

/** Where the song is now: it runs on from the last report while playing. */
export function positionAt(now: NowPlaying, time: number): number {
  const at = now.position + (now.playing ? Math.max(0, time - now.at) / 1000 : 0)
  return now.duration > 0 ? Math.min(now.duration, at) : at
}

/** 75 → 1:15, 3700 → 1:01:40. */
export function clock(seconds: number): string {
  const s = Math.floor(Math.max(0, seconds))
  const two = (n: number) => String(n).padStart(2, '0')
  const h = Math.floor(s / 3600)
  const m = Math.floor(s / 60) % 60
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`
}
