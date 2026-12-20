import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

/**
 * The desktop's wallpaper, for Transparent on the phones (services/wallpaper/WallpaperService.ts):
 * where it lies, a cheap sign that it may have changed, and the picture made phone-sized. Read
 * the way the system keeps it, readable for any app — no permission asked: macOS's wallpaper store
 * and its ImageIO and AVFoundation (through JavaScript for Automation), the Windows registry,
 * GNOME's settings.
 */

/** The wallpaper's picture: one file — or two, `dark` for dark mode (GNOME's, a macOS aerial's). */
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

/**
 * Where the wallpaper lies (argv[0]: the home folder; argv[1]: the system's Library, for tests), as
 * macOS's wallpaper store says — since Sonoma the truth: NSWorkspace still names a picture for
 * wallpapers it doesn't know, the default one (an aerial of the Golden Gate) for an aerial or Tahoe.
 * The main screen's own choice, else the one for all screens. An aerial (a video wallpaper) gives its
 * downloaded videos for light and dark mode — the portrait ones where there are (made for phones) —
 * or, not downloaded, their thumbnails; a wallpaper an extension draws, the pictures it brings; a
 * plain color, none. What the store doesn't name (older macOS): NSWorkspace — but not its default
 * picture where the store named another. Prints `{ path, dark? }` or `null`.
 */
export const MAC_LOCATE_SCRIPT = `ObjC.import('AppKit')
ObjC.import('CoreGraphics')
function run(argv) {
  const home = argv[0]
  const system = argv[1] || '/System/Library'
  const root = home + '/Library/Application Support/com.apple.wallpaper'
  const exists = (path) => $.NSFileManager.defaultManager.fileExistsAtPath($(path))
  const list = (dir) => ObjC.deepUnwrap($.NSFileManager.defaultManager.contentsOfDirectoryAtPathError($(dir), null)) || []
  const plistOf = (data) => (data.isNil() ? null : ObjC.deepUnwrap($.NSPropertyListSerialization.propertyListWithDataOptionsFormatError(data, 0, null, Ref())))
  const workspace = () => {
    const screens = $.NSScreen.screens
    const screen = screens.count > 0 ? screens.objectAtIndex(0) : $.NSScreen.mainScreen
    if (screen.isNil()) return null
    const url = $.NSWorkspace.sharedWorkspace.desktopImageURLForScreen(screen)
    return !url.isNil() && url.isFileURL ? { path: url.path.js } : null
  }
  // NSWorkspace names the default picture for any wallpaper it doesn't know: no answer, where the store named one.
  const notDefault = (found) => {
    const real = found ? $(found.path).stringByResolvingSymlinksInPath.js : ''
    return found && !/\\/Wallpapers\\/\\.default\\//.test(real) && !/\\/DefaultDesktop\\.heic$/.test(found.path) ? found : null
  }
  // A wallpaper an extension of macOS's draws (Tahoe's, Sequoia's…): the pictures it brings, for light
  // and dark mode where it has two; the full ones, else its thumbnails. Without any: the gallery's picture
  // of that name (Sonoma's).
  const drawn = (provider) => {
    const extensions = system + '/ExtensionKit/Extensions'
    const ids = [provider, provider.replace('.wallpaper.choice.', '.wallpaper.extension.')]
    for (const name of list(extensions)) {
      if (!/\\.appex$/.test(name)) continue
      const info = $.NSDictionary.dictionaryWithContentsOfFile($(extensions + '/' + name + '/Contents/Info.plist'))
      const id = info.isNil() || info.objectForKey('CFBundleIdentifier').isNil() ? '' : info.objectForKey('CFBundleIdentifier').js
      if (ids.indexOf(id) < 0) continue
      const resources = extensions + '/' + name + '/Contents/Resources'
      const pictures = list(resources).filter((f) => /\\.(heic|png|jpe?g|tiff?)$/i.test(f))
      const best = (pattern) => {
        const named = pictures.filter((f) => pattern.test(f))
        const full = named.filter((f) => !/thumbnail/i.test(f))
        const f = (full.length ? full : named).sort()[0]
        return f ? resources + '/' + f : null
      }
      const light = best(/light/i) || best(/^thumbnail\\.[a-z]+$/i)
      const dark = best(/dark/i)
      if (light || dark) return dark && dark !== light ? { path: light || dark, dark } : { path: light || dark }
      break
    }
    const last = provider.split('.').pop() || ''
    const gallery = system + '/Desktop Pictures/' + last.charAt(0).toUpperCase() + last.slice(1) + '.heic'
    return last && exists(gallery) ? { path: gallery } : null
  }
  const store = $.NSDictionary.dictionaryWithContentsOfFile($(root + '/Store/Index.plist'))
  if (store.isNil()) return JSON.stringify(workspace())
  // The main screen's own wallpaper, else the one for all screens, else any screen's.
  let main = null
  try {
    const uuid = $.CGDisplayCreateUUIDFromDisplayID($.CGMainDisplayID())
    main = uuid ? ObjC.castRefToObject($.CFUUIDCreateString(null, uuid)).js : null
  } catch (e) {}
  const displays = store.objectForKey('Displays')
  const scopes = [main && !displays.isNil() ? displays.objectForKey(main) : null, store.objectForKey('AllSpacesAndDisplays'), !displays.isNil() && displays.count > 0 ? displays.objectForKey(displays.allKeys.firstObject) : null]
  let choice = null
  for (const scope of scopes) {
    if (!scope || scope.isNil()) continue
    const desktop = scope.objectForKey('Desktop')
    const content = desktop.isNil() ? null : desktop.objectForKey('Content')
    const choices = !content || content.isNil() ? null : content.objectForKey('Choices')
    if (choices && !choices.isNil() && choices.count > 0) {
      choice = choices.firstObject
      break
    }
  }
  if (!choice) return JSON.stringify(notDefault(workspace()))
  const provider = choice.objectForKey('Provider').isNil() ? '' : choice.objectForKey('Provider').js
  if (/\\.color$/.test(provider)) return 'null'
  if (/\\.aerials$/.test(provider)) {
    const config = plistOf(choice.objectForKey('Configuration'))
    const id = config && config.assetID
    const text = $.NSString.stringWithContentsOfFileEncodingError($(root + '/aerials/manifest/entries.json'), $.NSUTF8StringEncoding, null)
    const assets = !id || text.isNil() ? [] : JSON.parse(text.js).assets || []
    const variants = assets.filter((a) => (a.subcategories || []).indexOf(id) >= 0)
    const pool = variants.length ? variants : assets.filter((a) => a.id === id)
    const video = (a) => root + '/aerials/videos/' + a.id + '.mov'
    const thumb = (a) => root + '/aerials/thumbnails/' + a.id + '.png'
    const pick = (appearance) => {
      const fits = pool.filter((a) => !a.variant || !a.variant.appearance || a.variant.appearance === appearance)
      const portrait = (a) => (a.variant && a.variant.orientation === 'portrait' ? 1 : 0)
      const ranked = fits.slice().sort((a, b) => portrait(b) - portrait(a))
      for (const a of ranked) if (exists(video(a))) return video(a)
      for (const a of ranked) if (exists(thumb(a))) return thumb(a)
      return id && exists(root + '/aerials/thumbnails/' + id + '.png') ? root + '/aerials/thumbnails/' + id + '.png' : null
    }
    const light = pick('light')
    const dark = pick('dark')
    if (!light && !dark) return 'null'
    return JSON.stringify(dark && dark !== light ? { path: light || dark, dark } : { path: light || dark })
  }
  const files = ObjC.deepUnwrap(choice.objectForKey('Files')) || []
  for (const f of files) {
    const ref = typeof f === 'string' ? f : f && (f.relative || f.url || f.path)
    if (typeof ref !== 'string') continue
    const url = ref.indexOf('file:') === 0 ? $.NSURL.URLWithString($(ref)) : $.NSURL.fileURLWithPath($(ref))
    if (!url.isNil() && url.isFileURL && exists(url.path.js)) return JSON.stringify({ path: url.path.js })
  }
  return JSON.stringify(drawn(provider) || notDefault(workspace()))
}`

/**
 * The picture (argv[2]; argv[3] the dark one where there are two files) as phone-sized JPEGs:
 * a picture through ImageIO — HEIC, PNG, JPEG, whatever macOS reads; a dynamic wallpaper keeps its
 * light and dark picture in one HEIC, its metadata says which is which (`apple_desktop:apr`, or the
 * `ap` of a solar or time-of-day one) — and a video through AVFoundation: its first frame. argv[0]
 * and argv[1]: the short side and the long side at most. Prints `{ light, dark? }` as base64, or `null`.
 */
export const MAC_RENDER_SCRIPT = `ObjC.import('AppKit')
ObjC.import('ImageIO')
ObjC.import('AVFoundation')
ObjC.import('CoreMedia')
function run(argv) {
  const short = Number(argv[0])
  const longest = Number(argv[1])
  const jpegOf = (image) => {
    if (!image) return null
    const data = $.NSBitmapImageRep.alloc.initWithCGImage(image).representationUsingTypeProperties($.NSBitmapImageFileTypeJPEG, $({ NSImageCompressionFactor: 0.82 }))
    return data.isNil() ? null : data.base64EncodedStringWithOptions(0).js
  }
  // A video wallpaper (an aerial): its first frame, the size a phone needs.
  const frame = (path) => {
    $.NSBundle.bundleWithPath('/System/Library/Frameworks/AVFoundation.framework').load
    const Asset = $.NSClassFromString('AVURLAsset')
    const Generator = $.NSClassFromString('AVAssetImageGenerator')
    if (Asset.isNil() || Generator.isNil()) return null
    const generator = Generator.assetImageGeneratorWithAsset(Asset.URLAssetWithURLOptions($.NSURL.fileURLWithPath(path), $()))
    generator.appliesPreferredTrackTransform = true
    const grab = (w, h) => {
      generator.maximumSize = { width: w, height: h }
      return generator.copyCGImageAtTimeActualTimeError($.CMTimeMake(0, 600), null, null)
    }
    let image = grab(longest, longest)
    const w = image ? $.CGImageGetWidth(image) : 0
    const h = image ? $.CGImageGetHeight(image) : 0
    if (!(w > 0 && h > 0)) return null
    const scale = Math.min(1, short / Math.min(w, h))
    if (scale < 1) {
      const smaller = grab(Math.ceil(w * scale), Math.ceil(h * scale))
      if (smaller && $.CGImageGetWidth(smaller) > 0) image = smaller
    }
    return jpegOf(image)
  }
  // A picture (HEIC, PNG, JPEG…): a dynamic one has its light and dark picture inside.
  const pictures = (path) => {
    const src = $.CGImageSourceCreateWithURL($.NSURL.fileURLWithPath(path), null)
    if (!src) return null
    const count = $.CGImageSourceGetCount(src)
    if (!(count > 0)) return null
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
    if (!(w > 0 && h > 0)) return null
    const max = Math.min(longest, Math.max(w, h), Math.ceil((short * Math.max(w, h)) / Math.min(w, h)))
    const options = $({ kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: max })
    const jpeg = (i) => jpegOf($.CGImageSourceCreateThumbnailAtIndex(src, i, options))
    const out = { light: jpeg(light) }
    if (!out.light) return null
    if (dark !== light) {
      const d = jpeg(dark)
      if (d) out.dark = d
    }
    return out
  }
  // Whatever can't be read gives nothing — never an exception out of the script.
  const safely = (work) => {
    try {
      return work()
    } catch (e) {
      return null
    }
  }
  const video = (path) => /\\.(mov|mp4|m4v)$/i.test(path)
  const one = (path) => safely(() => (video(path) ? frame(path) : (pictures(path) || {}).light || null))
  if (argv[3]) {
    const light = one(argv[2])
    const dark = one(argv[3])
    if (!light) return dark ? JSON.stringify({ light: dark }) : 'null'
    return JSON.stringify(dark ? { light, dark } : { light })
  }
  if (video(argv[2])) {
    const light = one(argv[2])
    return light ? JSON.stringify({ light }) : 'null'
  }
  const out = safely(() => pictures(argv[2]))
  return out ? JSON.stringify(out) : 'null'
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
 * its time is the probe. A wallpaper from the system's gallery that NSWorkspace names may come as a
 * `.madesktop` — a pointer to the picture it downloaded (or, until then, to its thumbnail).
 */
export function macWallpaper(home: string, host: WallpaperHost): WallpaperSource {
  const support = join(home, 'Library', 'Application Support')
  const stores = [join(support, 'com.apple.wallpaper', 'Store', 'Index.plist'), join(support, 'Dock', 'desktoppicture.db')]
  const pointedAt = async (path: string): Promise<string | null> => {
    const info = await quietly(async () => JSON.parse(await host.run('plutil', ['-convert', 'json', '-o', '-', '--', path])) as { mobileAssetID?: unknown; thumbnailPath?: unknown }, {})
    const asset = typeof info.mobileAssetID === 'string' ? join(support, 'com.apple.mobileAssetDesktop', `${info.mobileAssetID}.heic`) : null
    if (asset && (await exists(host, asset))) return asset
    return typeof info.thumbnailPath === 'string' ? info.thumbnailPath : null
  }
  const locate = async (): Promise<WallpaperFile | null> => {
    const out = await quietly(() => host.run('osascript', ['-l', 'JavaScript', '-e', MAC_LOCATE_SCRIPT, home]), 'null')
    const found = await quietly(async () => JSON.parse(out) as { path?: unknown; dark?: unknown } | null, null)
    if (!found || typeof found.path !== 'string' || !found.path) return null
    const path = found.path.endsWith('.madesktop') ? await pointedAt(found.path) : found.path
    if (!path) return null
    return typeof found.dark === 'string' && found.dark && found.dark !== path ? { path, dark: found.dark } : { path }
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
      const args = ['-l', 'JavaScript', '-e', MAC_RENDER_SCRIPT, String(SHORT_SIDE), String(LONG_SIDE), file.path, ...(file.dark ? [file.dark] : [])]
      const out = await quietly(() => host.run('osascript', args), 'null')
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
