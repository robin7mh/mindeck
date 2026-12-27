import { createHash, randomUUID } from 'node:crypto'
import type { MusicCommand, MusicFavorite, MusicOptions, MusicState, NowPlaying, MusicApp } from '@shared/types/music'
import { readJson } from '../../lib/jsonFile'
import { writeAtomic } from '../../lib/writeAtomic'
import type { Adapter } from './adapter'
import { MusicApps, scriptable, spotifyTarget } from './apps'

/** MediaRemote's command numbers. */
const COMMANDS: Record<MusicCommand, number> = { toggle: 2, next: 4, previous: 5 }
/** The ids it lists under `supportedCommands`. */
const SEEK = 24
/** The stream ended: try again, a little later each time, then give up. */
const RESTARTS = [1000, 5000, 30_000]
/** How long the other sound has to stay quiet before the music goes on (a gap between two videos is not the end). */
export const RESUME_MS = 2500
export const DUCK_MS = 4000

const APP_NAMES: Record<string, string> = {
  'com.spotify.client': 'Spotify',
  'com.apple.Music': 'Apple Music',
  'com.apple.podcasts': 'Podcasts',
  'com.apple.Safari': 'Safari',
  'com.google.Chrome': 'Chrome',
  'org.mozilla.firefox': 'Firefox',
  'company.thebrowser.Browser': 'Arc',
  'com.microsoft.edgemac': 'Edge',
  'com.brave.Browser': 'Brave',
  'org.videolan.vlc': 'VLC',
  'de.mindeck.desktop': 'Mindeck',
  'com.github.Electron': 'Mindeck'
}

interface Stored {
  favorites: MusicFavorite[]
  soundtracks: Record<string, string>
  options: MusicOptions
}

export interface MusicServiceDeps {
  file: string
  /** Absent where Mindeck can't see what plays (not the Mac app). */
  adapter?: Adapter
  apps?: MusicApps
  publish: (state: MusicState) => void
  /** Bring the app with this bundle id to the front. */
  openApp?: (bundle: string) => Promise<void>
}

type Payload = Record<string, unknown>

export class MusicService {
  private data: Stored = { favorites: [], soundtracks: {}, options: { single: false, duck: false } }
  private readonly apps: MusicApps
  private raw: Payload = {}
  private now: NowPlaying | null = null
  private art: { id: string; url: string } | undefined
  private available = false
  private stop: (() => void) | undefined
  private restarts = 0
  private timer: NodeJS.Timeout | undefined
  private resume: NodeJS.Timeout | undefined
  private duckTimer: NodeJS.Timeout | undefined
  /** The music app we paused for another sound. */
  private paused: MusicApp | undefined
  private disposed = false
  private saving: Promise<void> = Promise.resolve()

  constructor(private readonly deps: MusicServiceDeps) {
    this.apps = deps.apps ?? new MusicApps()
  }

  async init(): Promise<void> {
    const stored = await readJson<Partial<Stored>>(this.deps.file)
    this.data = { ...this.data, ...stored, options: { ...this.data.options, ...stored?.options } }
    // Not waited for: the check takes a moment, and Mindeck must not start slower for it.
    void this.deps.adapter?.test().then((works) => {
      if (!works || this.disposed) return
      this.available = true
      this.watch()
      this.publish()
    })
  }

  dispose(): Promise<void> {
    this.disposed = true
    this.stop?.()
    clearTimeout(this.timer)
    clearTimeout(this.resume)
    clearTimeout(this.duckTimer)
    return this.saving.catch(() => {})
  }

  state(): MusicState {
    return { available: this.available, now: this.now, ...this.data }
  }

  artwork(id: string): string | null {
    return this.art?.id === id ? this.art.url : null
  }

  private publish(): void {
    this.deps.publish(this.state())
  }

  private watch(): void {
    this.raw = {}
    this.stop = this.deps.adapter!.stream(
      (line) => this.onLine(line),
      () => {
        this.show(null)
        const wait = RESTARTS[this.restarts++]
        if (wait === undefined) {
          this.available = false
          this.publish()
        } else this.timer = setTimeout(() => this.watch(), wait)
      }
    )
  }

  private onLine(line: string): void {
    let msg: { type?: string; diff?: boolean; payload?: Payload }
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg.type !== 'data' || !msg.payload) return
    this.restarts = 0
    this.raw = msg.diff ? { ...this.raw, ...msg.payload } : msg.payload
    this.show(this.read(this.raw))
  }

  private read(p: Payload): NowPlaying | null {
    const text = (key: string) => (typeof p[key] === 'string' ? (p[key] as string) : '')
    const num = (key: string) => (typeof p[key] === 'number' && Number.isFinite(p[key]) ? (p[key] as number) : 0)
    const title = text('title')
    if (!title) return null
    // A browser reports through a helper: the app it belongs to is the one to name and open.
    const app = text('parentApplicationBundleIdentifier') || text('bundleIdentifier')
    const data = text('artworkData')
    if (!data) this.art = undefined
    else {
      const id = createHash('sha1').update(data).digest('hex').slice(0, 16)
      const mime = /^image\/(jpeg|png|gif|webp|tiff)$/.test(text('artworkMimeType')) ? text('artworkMimeType') : 'image/jpeg'
      if (this.art?.id !== id) this.art = { id, url: `data:${mime};base64,${data}` }
    }
    const commands = Array.isArray(p.supportedCommands) ? (p.supportedCommands as { id?: number; enabled?: boolean }[]) : undefined
    // A source that lists nothing is taken to do the usual.
    const can = (n: number) => !commands || commands.some((c) => c.id === n && c.enabled !== false)
    const at = Date.parse(text('timestamp'))
    return {
      title,
      artist: text('artist'),
      album: text('album'),
      playing: p.playing === true,
      duration: num('duration'),
      position: num('elapsedTime'),
      at: Number.isNaN(at) ? Date.now() : at,
      app,
      appName: APP_NAMES[app] ?? app.slice(app.lastIndexOf('.') + 1),
      artworkId: this.art?.id,
      canNext: can(COMMANDS.next),
      canPrevious: can(COMMANDS.previous),
      canSeek: can(SEEK) && num('duration') > 0
    }
  }

  private show(next: NowPlaying | null): void {
    const before = this.now
    this.now = next
    if (this.data.options.single) this.oneAtATime(before, next)
    this.publish()
  }

  /** Something else starts while Spotify or Music plays: pause that one, and go on with it once the other is quiet. */
  private oneAtATime(before: NowPlaying | null, next: NowPlaying | null): void {
    const was = before?.playing ? scriptable(before.app) : undefined
    if (next?.playing) {
      clearTimeout(this.resume)
      this.resume = undefined
      if (scriptable(next.app)) {
        // The user started a music app: it is theirs now, nothing to resume later.
        if (was && before!.app !== next.app) void this.apps.pause(was).catch(() => {})
        this.paused = undefined
      } else if (was) {
        this.paused = was
        void this.apps.pause(was).catch(() => (this.paused = undefined))
      }
      return
    }
    if (!this.paused || this.resume) return
    this.resume = setTimeout(() => {
      const app = this.paused!
      this.paused = undefined
      this.resume = undefined
      void this.apps.play(app).catch(() => {})
    }, RESUME_MS)
  }

  /** An agent needs the user: the music gets quiet for a moment, so the notification is heard. */
  async duck(): Promise<void> {
    const app = this.now?.playing ? scriptable(this.now.app) : undefined
    if (!this.data.options.duck || !app || this.duckTimer) return
    try {
      const volume = await this.apps.volume(app)
      await this.apps.setVolume(app, volume * 0.3)
      this.duckTimer = setTimeout(() => {
        this.duckTimer = undefined
        void this.apps.setVolume(app, volume).catch(() => {})
      }, DUCK_MS)
    } catch {
      /* not allowed to steer it: the music stays as it is */
    }
  }

  private need(): Adapter {
    if (!this.available) throw Object.assign(new Error('Music control is not available here'), { code: 'music-unavailable' })
    return this.deps.adapter!
  }

  async command(command: MusicCommand): Promise<void> {
    await this.need().send(COMMANDS[command])
    // What the user does themselves ends what we had planned.
    clearTimeout(this.resume)
    this.resume = undefined
    this.paused = undefined
  }

  async seek(seconds: number): Promise<void> {
    await this.need().seek(seconds)
  }

  /** The volume of the app playing (Spotify, Music), after setting it; null for any other source. */
  async volume(value?: number): Promise<number | null> {
    const app = this.now ? scriptable(this.now.app) : undefined
    if (!app) return null
    if (value === undefined) return this.apps.volume(app)
    await this.apps.setVolume(app, value)
    return value
  }

  async open(): Promise<void> {
    if (this.now) await this.deps.openApp?.(this.now.app)
  }

  playlists(): Promise<string[]> {
    this.need()
    return this.apps.playlists()
  }

  async play(id: string): Promise<void> {
    this.need()
    const favorite = this.data.favorites.find((f) => f.id === id)
    if (!favorite) throw Object.assign(new Error('No such favorite'), { code: 'music-no-favorite' })
    this.paused = undefined
    await this.apps.start(favorite.app, favorite.target)
  }

  /** A project is taken up again: its soundtrack starts, unless it plays already or there is none. */
  async startSoundtrack(projectId: string): Promise<void> {
    const id = this.data.soundtracks[projectId]
    if (!this.available || !id || this.now?.playing) return
    await this.play(id)
  }

  async addFavorite(input: { app: MusicApp; name: string; target: string }): Promise<MusicFavorite> {
    const target = input.app === 'spotify' ? spotifyTarget(input.target) : input.target.trim()
    if (!target) throw Object.assign(new Error('Not a Spotify link'), { code: 'music-bad-link' })
    const known = this.data.favorites.find((f) => f.app === input.app && f.target === target)
    const favorite = { id: known?.id ?? randomUUID(), app: input.app, name: input.name.trim() || target, target }
    this.data.favorites = known ? this.data.favorites.map((f) => (f === known ? favorite : f)) : [...this.data.favorites, favorite]
    await this.save()
    return favorite
  }

  async removeFavorite(id: string): Promise<void> {
    this.data.favorites = this.data.favorites.filter((f) => f.id !== id)
    this.data.soundtracks = Object.fromEntries(Object.entries(this.data.soundtracks).filter(([, f]) => f !== id))
    await this.save()
  }

  async setSoundtrack(projectId: string, favoriteId: string | null): Promise<void> {
    const soundtracks = { ...this.data.soundtracks }
    if (favoriteId && this.data.favorites.some((f) => f.id === favoriteId)) soundtracks[projectId] = favoriteId
    else delete soundtracks[projectId]
    this.data.soundtracks = soundtracks
    await this.save()
  }

  async setOptions(patch: Partial<MusicOptions>): Promise<void> {
    this.data.options = { ...this.data.options, ...patch }
    if (!this.data.options.single) {
      clearTimeout(this.resume)
      this.resume = undefined
      this.paused = undefined
    }
    await this.save()
  }

  private save(): Promise<void> {
    this.publish()
    this.saving = writeAtomic(this.deps.file, JSON.stringify(this.data, null, 2))
    return this.saving
  }
}
