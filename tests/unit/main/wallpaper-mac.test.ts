import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MAC_LOCATE_SCRIPT, MAC_RENDER_SCRIPT } from '../../../electron/main/platform/wallpaper'

/**
 * The two macOS scripts themselves, run by osascript against a made-up home: the wallpaper store as
 * Sonoma and later write it. Only on a Mac — elsewhere there is no osascript to run them.
 */
const mac = process.platform === 'darwin'

const xml = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">${body}</plist>`

/** A binary plist, as the store keeps an aerial's configuration. */
function bplist(body: string, dir: string): string {
  const file = join(dir, `config-${Math.random().toString(36).slice(2)}.plist`)
  writeFileSync(file, xml(body))
  execFileSync('plutil', ['-convert', 'binary1', file])
  return execFileSync('base64', ['-i', file]).toString().trim()
}

/** The store with one choice for all screens. */
function store(home: string, choice: string): void {
  const dir = join(home, 'Library', 'Application Support', 'com.apple.wallpaper', 'Store')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'Index.plist'),
    xml(`<dict><key>AllSpacesAndDisplays</key><dict><key>Desktop</key><dict><key>Content</key><dict><key>Choices</key><array>${choice}</array></dict></dict></dict><key>Displays</key><dict/></dict>`)
  )
}

const locate = (home: string, system?: string) =>
  JSON.parse(execFileSync('osascript', ['-l', 'JavaScript', '-e', MAC_LOCATE_SCRIPT, home, ...(system ? [system] : [])]).toString()) as { path: string; dark?: string } | null
const render = (...files: string[]) => JSON.parse(execFileSync('osascript', ['-l', 'JavaScript', '-e', MAC_RENDER_SCRIPT, '1440', '2560', ...files]).toString()) as { light: string; dark?: string } | null

/** A PNG of `width` × `height` px in one color — made here, so the test needs no picture of the system's. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, crc])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8) // 8 bit, RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x40)])
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}
const PNG = png(64, 32)

describe.skipIf(!mac)('the macOS scripts, for real', () => {
  let home: string
  let aerials: string
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'mindeck-wallpaper-mac-'))
    aerials = join(home, 'Library', 'Application Support', 'com.apple.wallpaper', 'aerials')
    mkdirSync(join(aerials, 'manifest'), { recursive: true })
    mkdirSync(join(aerials, 'videos'), { recursive: true })
    mkdirSync(join(aerials, 'thumbnails'), { recursive: true })
    // A dynamic aerial (a group of four variants) and a plain one; downloaded: three of the group's videos.
    const variant = (id: string, appearance: string, orientation: string) => ({ id, subcategories: ['GROUP'], variant: { appearance, orientation } })
    writeFileSync(
      join(aerials, 'manifest', 'entries.json'),
      JSON.stringify({ assets: [variant('LL', 'light', 'landscape'), variant('LP', 'light', 'portrait'), variant('DL', 'dark', 'landscape'), variant('DP', 'dark', 'portrait'), { id: 'PLAIN' }, { id: 'AWAY' }] })
    )
    for (const id of ['LL', 'LP', 'DL']) writeFileSync(join(aerials, 'videos', `${id}.mov`), '')
    writeFileSync(join(aerials, 'thumbnails', 'AWAY.png'), PNG)
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  const aerial = (id: string) => `<dict><key>Provider</key><string>com.apple.wallpaper.choice.aerials</string><key>Files</key><array/><key>Configuration</key><data>${bplist(`<dict><key>assetID</key><string>${id}</string></dict>`, home)}</data></dict>`

  it('an aerial: the portrait video for each mode where it is downloaded, else the landscape one', () => {
    store(home, aerial('GROUP'))
    expect(locate(home)).toEqual({ path: join(aerials, 'videos', 'LP.mov'), dark: join(aerials, 'videos', 'DL.mov') })
  })

  it('a plain aerial in both modes; one that isn’t downloaded: its thumbnail; one unknown: none', () => {
    writeFileSync(join(aerials, 'videos', 'PLAIN.mov'), '')
    store(home, aerial('PLAIN'))
    expect(locate(home)).toEqual({ path: join(aerials, 'videos', 'PLAIN.mov') })
    store(home, aerial('AWAY'))
    expect(locate(home)).toEqual({ path: join(aerials, 'thumbnails', 'AWAY.png') })
    store(home, aerial('NOWHERE'))
    expect(locate(home)).toBeNull()
  })

  it('a picture of one’s own: the file the store names; a plain color: none', () => {
    const picture = join(home, 'Pictures', 'holiday.png')
    mkdirSync(join(home, 'Pictures'), { recursive: true })
    writeFileSync(picture, PNG)
    store(home, `<dict><key>Provider</key><string>com.apple.wallpaper.choice.image</string><key>Files</key><array><dict><key>relative</key><string>${pathToFileURL(picture).href}</string></dict></array></dict>`)
    expect(locate(home)).toEqual({ path: picture })
    store(home, `<dict><key>Provider</key><string>com.apple.wallpaper.choice.color</string><key>Files</key><array/></dict>`)
    expect(locate(home)).toBeNull()
  })

  it('a wallpaper an extension draws: the pictures it brings — full ones before thumbnails — else the gallery’s', () => {
    const system = join(home, 'System')
    const extension = (name: string, id: string, files: string[]) => {
      const dir = join(system, 'ExtensionKit', 'Extensions', `${name}.appex`, 'Contents')
      mkdirSync(join(dir, 'Resources'), { recursive: true })
      writeFileSync(join(dir, 'Info.plist'), xml(`<dict><key>CFBundleIdentifier</key><string>${id}</string></dict>`))
      for (const f of files) writeFileSync(join(dir, 'Resources', f), '')
      return join(dir, 'Resources')
    }
    const drawnBy = (provider: string) => `<dict><key>Provider</key><string>${provider}</string><key>Files</key><array/><key>Configuration</key><data></data></dict>`
    // Tahoe's: its two pictures, named by the extension itself.
    const tahoe = extension('NeptuneOneWallpaper', 'com.apple.NeptuneOneExtension', ['TahoeDark.heic', 'TahoeLight.heic', 'thumbnail.heic', 'manifest.json'])
    store(home, drawnBy('com.apple.NeptuneOneExtension'))
    expect(locate(home, system)).toEqual({ path: join(tahoe, 'TahoeLight.heic'), dark: join(tahoe, 'TahoeDark.heic') })
    // Sequoia's draws live: only thumbnails — its choice and its extension named differently.
    const sequoia = extension('WallpaperSequoiaExtension', 'com.apple.wallpaper.extension.sequoia', ['dawn.exr', 'thumbnail dark.heic', 'thumbnail light.heic', 'thumbnail.heic'])
    store(home, drawnBy('com.apple.wallpaper.choice.sequoia'))
    expect(locate(home, system)).toEqual({ path: join(sequoia, 'thumbnail light.heic'), dark: join(sequoia, 'thumbnail dark.heic') })
    const one = extension('WallpaperOneExtension', 'com.apple.wallpaper.extension.one', ['thumbnail.heic'])
    store(home, drawnBy('com.apple.wallpaper.choice.one'))
    expect(locate(home, system)).toEqual({ path: join(one, 'thumbnail.heic') })
    // Sonoma's brings none: the gallery's picture of its name.
    extension('WallpaperSonomaExtension', 'com.apple.wallpaper.extension.sonoma', [])
    mkdirSync(join(system, 'Desktop Pictures'), { recursive: true })
    writeFileSync(join(system, 'Desktop Pictures', 'Sonoma.heic'), '')
    store(home, drawnBy('com.apple.wallpaper.choice.sonoma'))
    expect(locate(home, system)).toEqual({ path: join(system, 'Desktop Pictures', 'Sonoma.heic') })
    // The Macintosh one draws from parts: none of them is the wallpaper — nor is NSWorkspace's default picture.
    extension('WallpaperMacintoshExtension', 'com.apple.wallpaper.extension.macintosh', ['Bomb.png', 'Trash.png'])
    store(home, drawnBy('com.apple.wallpaper.choice.macintosh'))
    expect(locate(home, system)?.path ?? '').not.toMatch(/Bomb|Trash|DefaultDesktop|Wallpapers\/\.default/)
  })

  it('renders a picture as a JPEG; what it can’t read gives none, never an error', () => {
    const picture = join(home, 'w.png')
    writeFileSync(picture, PNG)
    const out = render(picture)
    expect(Buffer.from(out!.light, 'base64').subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))
    expect(out!.dark).toBeUndefined()
    // Two files (an aerial's): one picture each — a dark one that can't be read leaves the light one.
    expect(render(picture, picture)).toEqual({ light: out!.light, dark: out!.light })
    expect(render(picture, join(home, 'gone.mov'))).toEqual({ light: out!.light })
    expect(render(join(home, 'gone.mov'), picture)).toEqual({ light: out!.light })
    expect(render(join(home, 'gone.mov'))).toBeNull()
    expect(render(join(home, 'gone.heic'))).toBeNull()
  })
})
