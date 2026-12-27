import { Music2, Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import type { Dict } from '@/lib/i18n/en'
import type { Command, CommandSource } from '@/features/palette/registry'
import { useMusic } from './store'

/** ⌘K: play, pause, skip, and every favorite by name. */
export const musicSource: CommandSource = {
  commands: (t: Dict): Command[] => {
    const state = useMusic.getState().state
    if (!state?.available) return []
    const m = t.music
    const group = m.title
    const { now, favorites } = state
    return [
      ...(now
        ? [
            { id: 'music.toggle', label: now.playing ? m.pause : m.play, detail: now.title, group, icon: now.playing ? Pause : Play, run: () => useMusic.getState().command('toggle') },
            { id: 'music.next', label: m.next, group, icon: SkipForward, run: () => useMusic.getState().command('next') },
            { id: 'music.previous', label: m.previous, group, icon: SkipBack, run: () => useMusic.getState().command('previous') }
          ]
        : []),
      ...favorites.map((f) => ({ id: `music.play.${f.id}`, label: m.start(f.name), group, icon: Music2, run: () => useMusic.getState().play(f.id) }))
    ]
  },
  subscribe: (changed) => useMusic.subscribe(changed)
}
