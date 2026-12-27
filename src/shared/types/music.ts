// What is playing on the computer Mindeck runs on, and the music the user starts from Mindeck (docs/MUSIC_PLAN.md).
// Pure module (no DOM/Node/Electron) so it compiles under every tsconfig.

export interface NowPlaying {
  title: string
  artist: string
  album: string
  playing: boolean
  /** Seconds; 0 when the source doesn't say (a live stream). */
  duration: number
  /** The position in seconds at `at` (epoch ms); it runs on from there while playing. */
  position: number
  at: number
  /** The app it comes from (bundle id) and its name. */
  app: string
  appName: string
  /** Changes when the cover does; the picture itself comes from `music:artwork`. */
  artworkId?: string
  canNext: boolean
  canPrevious: boolean
  canSeek: boolean
}

export type MusicApp = 'spotify' | 'music'

/** A playlist (album, song) to start with one click. */
export interface MusicFavorite {
  id: string
  name: string
  app: MusicApp
  /** Spotify: its `spotify:…` address. Apple Music: the playlist's name. */
  target: string
}

export interface MusicOptions {
  /** Spotify or Music pauses while something else plays, and goes on afterwards. */
  single: boolean
  /** Spotify or Music gets quieter for a moment when an agent needs the user. */
  duck: boolean
}

export interface MusicState {
  /** Mindeck can see and steer what plays (the Mac app). */
  available: boolean
  now: NowPlaying | null
  favorites: MusicFavorite[]
  /** Project id → the favorite that starts with it. */
  soundtracks: Record<string, string>
  options: MusicOptions
}

export const MUSIC_COMMANDS = ['toggle', 'next', 'previous'] as const
export type MusicCommand = (typeof MUSIC_COMMANDS)[number]
