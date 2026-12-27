import type { Router } from './router'
import type { MusicService } from '../main/services/music/MusicService'

/** Binds the music:* contract channels to MusicService (who may call which: CHANNEL_ACCESS). */
export function registerMusicIpc(router: Router, music: MusicService): void {
  router.register('music:state', () => music.state())
  router.register('music:artwork', ({ id }) => music.artwork(id))
  router.register('music:command', ({ command }) => music.command(command))
  router.register('music:seek', ({ seconds }) => music.seek(seconds))
  router.register('music:volume', ({ value }) => music.volume(value))
  router.register('music:open', () => music.open())
  router.register('music:playlists', () => music.playlists())
  router.register('music:play', ({ id }) => music.play(id))
  router.register('music:addFavorite', (input) => music.addFavorite(input))
  router.register('music:removeFavorite', ({ id }) => music.removeFavorite(id))
  router.register('music:setSoundtrack', ({ projectId, favoriteId }) => music.setSoundtrack(projectId, favoriteId))
  router.register('music:startSoundtrack', ({ projectId }) => music.startSoundtrack(projectId))
  router.register('music:setOptions', (options) => music.setOptions(options))
}
