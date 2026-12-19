import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

/**
 * The desktop's wallpaper, for Transparent on the phones (services/wallpaper/WallpaperService.ts):
 * where it lies, a cheap sign that it may have changed, and the picture made phone-sized. Read
 * the way the system hands it to any app — no permission asked: macOS's NSWorkspace and ImageIO
 * (through JavaScript for Automation), the Windows registry, GNOME's settings.
 */

/** The wallpaper's picture: one file — or GNOME's two, `dark` for dark mode. */
export interface WallpaperFile {
  path: string
  dark?: string
}

/** Phone-sized JPEGs; `dark` only where the wallpaper has a picture of its own for dark mode. */
export interface WallpaperPictures {
  light: Buffer
  dark?: Buffer
}

export interface WallpaperSource {
  /** Cheap enough for every few seconds: whatever it gives changes when the wallpaper may have. */
  probe(): Promise<string>
  /** Where the wallpaper lies now; null: none this machine shows as a picture. */
  locate(): Promise<WallpaperFile | null>
  /** The picture made phone-sized; null when it cannot be read (a video, an unknown format). */
  render(file: WallpaperFile): Promise<WallpaperPictures | null>
}

/** A phone needs no more: its screen's short side, at the most, and a ceiling for very wide pictures. */
export const SHORT_SIDE = 1440
export const LONG_SIDE = 2560

/** What the sources need from the machine — the real one in the app, fakes in tests. */
export interface WallpaperHost {
  /** Runs a program (no shell, arguments as they are) and resolves with its output. */
  run(file: string, args: string[]): Promise<string>
  stat(path: string): Promise<{ mtimeMs: number; size: number }>
  readFile(path: string): Promise<Buffer>
  /** A picture (PNG, JPEG) as a JPEG of at most `short` × `long` px; null if it can't be decoded (Electron's nativeImage). */
  jpeg(data: Buffer, short: number, long: number): Buffer | null
}

const exec = promisify(execFile)

/** The machine's own host; `jpeg` is Electron's, so the app hands it in. */
export function nodeWallpaperHost(jpeg: WallpaperHost['jpeg']): WallpaperHost {
  return {
    // Two phone pictures as base64 come out of the macOS script: some hundred KB.
    run: async (file, args) => (await exec(file, args, { timeout: 20_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 })).stdout,
    stat: (path) => stat(path),
    readFile: (path) => readFile(path),
    jpeg
  }
}

/** The size a picture of `width` × `height` px is made: its short side at most `short`, its long one at most `long`, never larger than it is. */
export function phoneSize(width: number, height: number, short = SHORT_SIDE, long = LONG_SIDE): { width: number; height: number } {
  const scale = Math.min(1, short / Math.min(width, height), long / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** The picture on the main screen (the one with the menu bar), as NSWorkspace knows it — '' if it is none. */
export const MAC_LOCATE_SCRIPT = `ObjC.import('AppKit')
function run() {
  const screens = $.NSScreen.screens
  const screen = screens.count > 0 ? screens.objectAtIndex(0) : $.NSScreen.mainScreen
  if (screen.isNil()) return ''
  const url = $.NSWorkspace.sharedWorkspace.desktopImageURLForScreen(screen)
  return !url.isNil() && url.isFileURL ? url.path.js : ''
}`

/**
 * The picture (argv[0]) as phone-sized JPEGs, through ImageIO: HEIC, PNG, JPEG, TIFF — whatever
 * macOS reads. A dynamic wallpaper keeps several pictures in one HEIC; its metadata says which is
 * for light and which for dark mode (`apple_desktop:apr`, or the `ap` of a solar or time-of-day one).
 * Prints `{ light, dark? }` as base64, or `null`.
 */
export const MAC_RENDER_SCRIPT = `ObjC.import('AppKit')
ObjC.import('ImageIO')
function run(argv) {
  const short = Number(argv[1])
  const longest = Number(argv[2])
  const src = $.CGImageSourceCreateWithURL($.NSURL.fileURLWithPath(argv[0]), null)
  if (!src) return 'null'
  const count = $.CGImageSourceGetCount(src)
  if (!(count > 0)) return 'null'
  let light = 0
  let dark = 0
  const meta = $.CGImageSourceCopyMetadataAtIndex(src, 0, null)
  for (const key of ['apple_desktop:apr', 'apple_desktop:solar', 'apple_desktop:h24']) {
    if (!meta) break
    const b64 = ObjC.castRefToObject($.CGImageMetadataCopyStringValueWithPath(meta, null, $(key))).js
    if (!b64) continue
    const data = $.NSData.alloc.initWithBase64EncodedStringOptions($(b64), 0)
    const plist = data.isNil() ? null : ObjC.deepUnwrap($.NSPropertyListSerialization.propertyListWithDataOptionsFormatError(data, 0, null, Ref()))
    const ap = plist && (plist.ap || plist)
    if (ap && Number.isInteger(ap.l) && Number.isInteger(ap.d) && ap.l < count && ap.d < count) {
      light = ap.l
      dark = ap.d
    }
    break
  }
  const props = ObjC.deepUnwrap(ObjC.castRefToObject($.CGImageSourceCopyPropertiesAtIndex(src, light, null)))
  const w = props && props.PixelWidth
  const h = props && props.PixelHeight
  if (!(w > 0 && h > 0)) return 'null'
  const max = Math.min(longest, Math.max(w, h), Math.ceil((short * Math.max(w, h)) / Math.min(w, h)))
  const options = $({ kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: max })
  const jpeg = (i) => {
    const image = $.CGImageSourceCreateThumbnailAtIndex(src, i, options)
    if (!image) return null
    const data = $.NSBitmapImageRep.alloc.initWithCGImage(image).representationUsingTypeProperties($.NSBitmapImageFileTypeJPEG, $({ NSImageCompressionFactor: 0.82 }))
    return data.isNil() ? null : data.base64EncodedStringWithOptions(0).js
  }
  const out = { light: jpeg(light) }
  if (!out.light) return 'null'
  if (dark !== light) {
    const d = jpeg(dark)
    if (d) out.dark = d
  }
  return JSON.stringify(out)
}`

/** Never throws: a source that can't tell answers as if there were nothing. */
const quietly = async <T>(work: () => Promise<T>, fallback: T): Promise<T> => {
  try {
    return await work()
  } catch {
    return fallback
  }
}

const mtimeOf = (host: WallpaperHost, path: string) => quietly(async () => String((await host.stat(path)).mtimeMs), '')
const exists = (host: WallpaperHost, path: string) => quietly(async () => (await host.stat(path), true), false)

/** A picture any desktop's host can decode itself (PNG, JPEG): read and made phone-sized. */
async function decoded(host: WallpaperHost, file: WallpaperFile): Promise<WallpaperPictures | null> {
  const one = (path: string) => quietly(async () => host.jpeg(await host.readFile(path), SHORT_SIDE, LONG_SIDE), null)
  const light = await one(file.path)
  if (!light) return null
  const dark = file.dark && file.dark !== file.path ? await one(file.dark) : null
  return dark ? { light, dark } : { light }
}

/**
 * macOS. The wallpaper's settings live in one file the system rewrites on every change
 * (`com.apple.wallpaper/Store/Index.plist` since Sonoma, the Dock's `desktoppicture.db` before):
 * its time is the probe. A wallpaper from the system's gallery may come as a `.madesktop` — a
 * pointer to the picture it downloaded (or, until then, to its thumbnail).
 */
export function macWallpaper(home: string, host: WallpaperHost): WallpaperSource {
  const support = join(home, 'Library', 'Application Support')
  const stores = [join(support, 'com.apple.wallpaper', 'Store', 'Index.plist'), join(support, 'Dock', 'desktoppicture.db')]
  const locate = async (): Promise<WallpaperFile | null> => {
    const path = (await quietly(() => host.run('osascript', ['-l', 'JavaScript', '-e', MAC_LOCATE_SCRIPT]), '')).trim()
    if (!path) return null
    if (!path.endsWith('.madesktop')) return { path }
    const info = await quietly(async () => JSON.parse(await host.run('plutil', ['-convert', 'json', '-o', '-', '--', path])) as { mobileAssetID?: unknown; thumbnailPath?: unknown }, {})
    const asset = typeof info.mobileAssetID === 'string' ? join(support, 'com.apple.mobileAssetDesktop', `${info.mobileAssetID}.heic`) : null
    if (asset && (await exists(host, asset))) return { path: asset }
    return typeof info.thumbnailPath === 'string' ? { path: info.thumbnailPath } : null
  }
  return {
    async probe() {
      for (const store of stores) {
        const mtime = await mtimeOf(host, store)
        if (mtime) return mtime
      }
      // Neither file (a macOS that keeps them elsewhere): ask for the picture itself.
      return (await locate())?.path ?? ''
    },
    locate,
    async render(file) {
      const out = await quietly(() => host.run('osascript', ['-l', 'JavaScript', '-e', MAC_RENDER_SCRIPT, file.path, String(SHORT_SIDE), String(LONG_SIDE)]), 'null')
      const parsed = await quietly(async () => JSON.parse(out) as { light?: unknown; dark?: unknown } | null, null)
      if (!parsed || typeof parsed.light !== 'string' || !parsed.light) return null
      const light = Buffer.from(parsed.light, 'base64')
      return typeof parsed.dark === 'string' && parsed.dark ? { light, dark: Buffer.from(parsed.dark, 'base64') } : { light }
    }
  }
}

/**
 * Windows. The registry names the picture (`HKCU\Control Panel\Desktop` → `WallPaper`); Windows
 * also keeps its own copy of whatever is on the desktop — a slideshow's or Spotlight's picture too —
 * as `TranscodedWallpaper`, rewritten on every change: its time is the probe.
 */
export function windowsWallpaper(env: NodeJS.ProcessEnv, host: WallpaperHost): WallpaperSource {
  const transcoded = env.APPDATA ? join(env.APPDATA, 'Microsoft', 'Windows', 'Themes', 'TranscodedWallpaper') : null
  const locate = async (): Promise<WallpaperFile | null> => {
    const out = await quietly(() => host.run('reg', ['query', 'HKCU\\Control Panel\\Desktop', '/v', 'WallPaper']), '')
    const named = /WallPaper\s+REG_(?:EXPAND_)?SZ\s+(.+)/i.exec(out)?.[1]?.trim()
    if (named && (await exists(host, named))) return { path: named }
    if (transcoded && (await exists(host, transcoded))) return { path: transcoded }
    return null
  }
  return {
    async probe() {
      const mtime = transcoded ? await mtimeOf(host, transcoded) : ''
      return mtime || ((await locate())?.path ?? '')
    },
    locate,
    render: (file) => decoded(host, file)
  }
}

/** Linux: GNOME's background (and its dark one). Other desktops keep theirs each in their own way: none there. */
export function gnomeWallpaper(host: WallpaperHost): WallpaperSource {
  /** A `gsettings` string (`'file:///…'`) → its path; null for anything else. */
  const key = async (name: string) => {
    const out = await quietly(() => host.run('gsettings', ['get', 'org.gnome.desktop.background', name]), '')
    const uri = /^'(.*)'$/.exec(out.trim())?.[1]
    if (!uri) return null
    if (uri.startsWith('file://')) return quietly(async () => fileURLToPath(uri), null)
    return uri.startsWith('/') ? uri : null
  }
  const locate = async (): Promise<WallpaperFile | null> => {
    const path = await key('picture-uri')
    if (!path) return null
    const dark = await key('picture-uri-dark')
    return dark && dark !== path ? { path, dark } : { path }
  }
  return {
    // Asking gsettings is cheap: the two names are the probe.
    async probe() {
      const file = await locate()
      return file ? `${file.path}\n${file.dark ?? ''}` : ''
    },
    locate,
    render: (file) => decoded(host, file)
  }
}

/** The wallpaper of this desktop; undefined where Mindeck can't find it. */
export function desktopWallpaper(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string, host: WallpaperHost): WallpaperSource | undefined {
  if (platform === 'darwin') return macWallpaper(home, host)
  if (platform === 'win32') return windowsWallpaper(env, host)
  if (platform === 'linux') return gnomeWallpaper(host)
  return undefined
}
