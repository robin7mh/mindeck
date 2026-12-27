import { createHash } from 'node:crypto'
import type { WallpaperReply } from '@shared/types/appearance'
import type { WallpaperFile, WallpaperPictures, WallpaperSource } from '../../platform/wallpaper'

export interface WallpaperServiceOptions {
  /** The desktop's wallpaper; absent on a server — then there is none to give. */
  source?: WallpaperSource
  /** The wallpaper changed (null: there is none to show now) — `wallpaper:changed` to every device. */
  publish: (id: string | null) => void
  /** How often the source is probed while watching (default 5 s). */
  intervalMs?: number
  /** Every this many probes the picture's file is looked at too, should it change under the same name (default 12: a minute). */
  fullEvery?: number
  /** For the picture's file: its time and size go into the id. */
  stat: (path: string) => Promise<{ mtimeMs: number; size: number }>
}

/** What the wallpaper is now: the file and the id it goes under. */
interface Current {
  file: WallpaperFile
  id: string
}

/**
 * The picture behind Transparent on the phones: the desktop's wallpaper, phone-sized, made
 * when a phone first asks and kept until the wallpaper changes. While Transparent is the shared
 * look it watches for a change (`watch`): a cheap probe every few seconds, the full look only when
 * the probe moved — then every device hears of it and the phones on Transparent fetch the new one.
 */
export class WallpaperService {
  private readonly intervalMs: number
  private readonly fullEvery: number
  private timer: ReturnType<typeof setInterval> | null = null
  private ticks = 0
  private busy = false
  private probed: string | undefined
  /** undefined: not looked at yet; null: there is none. */
  private current: Current | null | undefined
  /** The pictures made for one id (null: that wallpaper can't be read) — a second phone gets them as they are. */
  private made: { id: string; pictures: Promise<WallpaperPictures | null> } | null = null

  constructor(private readonly opts: WallpaperServiceOptions) {
    this.intervalMs = opts.intervalMs ?? 5_000
    this.fullEvery = opts.fullEvery ?? 12
  }

  /** The wallpaper for a phone: as base64 JPEGs, `{ id, unchanged }` when it has this one (`have`), null when there is none. */
  async get(have?: string): Promise<WallpaperReply> {
    if (!this.opts.source) return null
    const current = await this.check()
    if (!current) return null
    if (have === current.id) return { id: current.id, unchanged: true }
    const pictures = await this.picturesOf(current)
    // A picture that can't be read (a video, an unknown format): none to show.
    if (!pictures) return null
    return pictures.dark ? { id: current.id, light: pictures.light.toString('base64'), dark: pictures.dark.toString('base64') } : { id: current.id, light: pictures.light.toString('base64') }
  }

  /** Watches for a change while `on` (Transparent is the shared look); off, nothing runs. */
  watch(on: boolean): void {
    if (!on || !this.opts.source) {
      if (this.timer) clearInterval(this.timer)
      this.timer = null
      return
    }
    if (this.timer) return
    this.ticks = 0
    this.probed = undefined
    this.timer = setInterval(() => void this.tick(), this.intervalMs)
    void this.tick()
  }

  dispose(): void {
    this.watch(false)
    this.made = null
  }

  /** One probe — and the full look when it moved (or it is time to look anyway). Never two at once. */
  private async tick(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      const probe = await this.opts.source!.probe()
      const due = this.ticks++ % this.fullEvery === 0
      if (probe !== this.probed || due) {
        this.probed = probe
        await this.check()
      }
    } catch {
      /* a probe that failed: the next one tries again */
    } finally {
      this.busy = false
    }
  }

  /** Where the wallpaper is now and its id; tells every device when it changed since the last look. */
  private async check(): Promise<Current | null> {
    const file = await this.opts.source!.locate()
    const current = file ? { file, id: await this.idOf(file) } : null
    const before = this.current
    this.current = current
    // The first look tells nobody: nothing had been shown before it.
    if (before !== undefined && (before?.id ?? null) !== (current?.id ?? null)) this.opts.publish(current?.id ?? null)
    return current
  }

  /** Name, time and size of the picture (and its dark one): a new picture — even under the same name — is a new id. */
  private async idOf(file: WallpaperFile): Promise<string> {
    const sign = async (path: string) => {
      const st = await this.opts.stat(path).catch(() => null)
      return st ? `${path}\0${st.mtimeMs}\0${st.size}` : path
    }
    const parts = [await sign(file.path), file.dark ? await sign(file.dark) : '']
    return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16)
  }

  private picturesOf(current: Current): Promise<WallpaperPictures | null> {
    if (this.made?.id !== current.id) {
      const pictures = this.opts.source!.render(current.file).catch(() => null)
      this.made = { id: current.id, pictures }
    }
    return this.made.pictures
  }
}
