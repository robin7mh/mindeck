// Spotify and Apple Music by AppleScript: starting a playlist, the volume, pausing one of them.
// macOS asks the user once per app. What comes from outside goes in as arguments, never into a script.
import { execFile } from 'node:child_process'
import type { MusicApp } from '@shared/types/music'

export type RunScript = (script: string, args: string[]) => Promise<string>

export const APP_BUNDLES: Record<MusicApp, string> = { spotify: 'com.spotify.client', music: 'com.apple.Music' }
const NAMES: Record<MusicApp, string> = { spotify: 'Spotify', music: 'Music' }

/** The app a bundle id belongs to, if it is one we can script. */
export const scriptable = (bundle: string): MusicApp | undefined => (Object.keys(APP_BUNDLES) as MusicApp[]).find((a) => APP_BUNDLES[a] === bundle)

export const osascript: RunScript = (script, args) =>
  new Promise((resolve, reject) =>
    execFile('/usr/bin/osascript', ['-e', script, ...args], { timeout: 30_000 }, (err, stdout, stderr) =>
      // -1743: the user said no to steering this app.
      err ? reject(Object.assign(new Error(stderr.trim() || err.message), { code: stderr.includes('-1743') ? 'music-not-allowed' : 'music-failed' })) : resolve(stdout.replace(/\n$/, ''))
    )
  )

const tell = (app: MusicApp, body: string) => `on run argv\ntell application "${NAMES[app]}"\n${body}\nend tell\nend run`

export class MusicApps {
  constructor(private readonly run: RunScript = osascript) {}

  async start(app: MusicApp, target: string): Promise<void> {
    await this.run(tell(app, app === 'spotify' ? 'play track (item 1 of argv)' : 'play playlist (item 1 of argv)'), [target])
  }

  async play(app: MusicApp): Promise<void> {
    await this.run(tell(app, 'play'), [])
  }

  async pause(app: MusicApp): Promise<void> {
    await this.run(tell(app, 'pause'), [])
  }

  async volume(app: MusicApp): Promise<number> {
    return Number(await this.run(tell(app, 'return sound volume'), []))
  }

  async setVolume(app: MusicApp, value: number): Promise<void> {
    await this.run(tell(app, 'set sound volume to (item 1 of argv as integer)'), [String(Math.round(value))])
  }

  /** The names of Apple Music's playlists. */
  async playlists(): Promise<string[]> {
    const out = await this.run(tell('music', "set AppleScript's text item delimiters to linefeed\nreturn (name of user playlists) as text"), [])
    return out.split('\n').filter(Boolean)
  }
}

/** A Spotify share link or address → `spotify:kind:id`. */
export function spotifyTarget(link: string): string | undefined {
  const m =
    /^spotify:(playlist|album|track|artist|show|episode):([A-Za-z0-9]+)$/.exec(link.trim()) ??
    /^https:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(playlist|album|track|artist|show|episode)\/([A-Za-z0-9]+)(?:[/?#].*)?$/.exec(link.trim())
  return m ? `spotify:${m[1]}:${m[2]}` : undefined
}
