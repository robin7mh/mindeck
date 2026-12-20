import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  desktopWallpaper,
  gnomeWallpaper,
  LONG_SIDE,
  MAC_LOCATE_SCRIPT,
  MAC_RENDER_SCRIPT,
  macWallpaper,
  nodeWallpaperHost,
  phoneSize,
  SHORT_SIDE,
  windowsWallpaper,
  type WallpaperHost
} from '../../../electron/main/platform/wallpaper'

/** A machine for the sources: programs answer from `programs`, files exist with the times in `files`. */
function machine(programs: Record<string, (args: string[]) => string> = {}, files: Record<string, number> = {}) {
  const host: WallpaperHost & { [K in keyof WallpaperHost]: ReturnType<typeof vi.fn> } = {
    run: vi.fn(async (file: string, args: string[]) => {
      const answer = programs[file]
      if (!answer) throw Object.assign(new Error(`${file}: not found`), { code: 'ENOENT' })
      return answer(args)
    }),
    stat: vi.fn(async (path: string) => {
      if (!(path in files)) throw Object.assign(new Error('gone'), { code: 'ENOENT' })
      return { mtimeMs: files[path], size: 1 }
    }),
    readFile: vi.fn(async (path: string) => {
      if (!(path in files)) throw Object.assign(new Error('gone'), { code: 'ENOENT' })
      return Buffer.from(`raw:${path}`)
    }),
    jpeg: vi.fn((data: Buffer) => (data.toString().includes('broken') ? null : Buffer.from(`jpeg:${data.toString()}`)))
  }
  return host
}

const HOME = '/Users/me'
const SUPPORT = `${HOME}/Library/Application Support`
const INDEX = `${SUPPORT}/com.apple.wallpaper/Store/Index.plist`
const DOCK = `${SUPPORT}/Dock/desktoppicture.db`

describe('phone-sized', () => {
  it('the short side at most 1440, the long one at most 2560, never larger than it was', () => {
    expect(phoneSize(6016, 6016)).toEqual({ width: SHORT_SIDE, height: SHORT_SIDE })
    expect(phoneSize(2880, 1800)).toEqual({ width: 2304, height: 1440 })
    expect(phoneSize(5120, 1440)).toEqual({ width: LONG_SIDE, height: 720 })
    expect(phoneSize(356, 356)).toEqual({ width: 356, height: 356 })
    expect(phoneSize(10_000, 1)).toEqual({ width: 2560, height: 1 })
  })

  it('the machine’s own host runs programs and reads files; the JPEG maker is handed in', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mindeck-wallpaper-'))
    try {
      const file = join(dir, 'w.png')
      writeFileSync(file, 'picture')
      const jpeg = vi.fn(() => Buffer.from('j'))
      const host = nodeWallpaperHost(jpeg)
      expect(await host.run(process.execPath, ['-e', 'process.stdout.write("hi")'])).toBe('hi')
      expect((await host.stat(file)).size).toBe(7)
      expect((await host.readFile(file)).toString()).toBe('picture')
      expect(host.jpeg(Buffer.from('x'), 1, 2)).toEqual(Buffer.from('j'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('macOS', () => {
  const found = (file: unknown) => () => JSON.stringify(file)

  it('the probe: the wallpaper store’s time — the Dock’s file before Sonoma — else the picture itself', async () => {
    const osascript = vi.fn(found({ path: '/Pictures/a.jpg' }))
    expect(await macWallpaper(HOME, machine({ osascript }, { [INDEX]: 5, [DOCK]: 3 })).probe()).toBe('5')
    expect(await macWallpaper(HOME, machine({ osascript }, { [DOCK]: 3 })).probe()).toBe('3')
    expect(osascript).not.toHaveBeenCalled()
    expect(await macWallpaper(HOME, machine({ osascript })).probe()).toBe('/Pictures/a.jpg')
    expect(await macWallpaper(HOME, machine({})).probe()).toBe('')
  })

  it('finds the picture the wallpaper store names — an aerial’s light and dark video too', async () => {
    const host = machine({ osascript: found({ path: '/Pictures/a.heic' }) })
    expect(await macWallpaper(HOME, host).locate()).toEqual({ path: '/Pictures/a.heic' })
    expect(host.run).toHaveBeenCalledWith('osascript', ['-l', 'JavaScript', '-e', MAC_LOCATE_SCRIPT, HOME])
    const aerial = { path: `${SUPPORT}/com.apple.wallpaper/aerials/videos/L.mov`, dark: `${SUPPORT}/com.apple.wallpaper/aerials/videos/D.mov` }
    expect(await macWallpaper(HOME, machine({ osascript: found(aerial) })).locate()).toEqual(aerial)
    // The same file for both modes is one.
    expect(await macWallpaper(HOME, machine({ osascript: found({ path: '/a.mov', dark: '/a.mov' }) })).locate()).toEqual({ path: '/a.mov' })
    expect(await macWallpaper(HOME, machine({ osascript: found({ path: '/a.mov', dark: '' }) })).locate()).toEqual({ path: '/a.mov' })
  })

  it('none for a plain color, an answer that isn’t one, or no osascript', async () => {
    for (const answer of [() => 'null', found({ path: '' }), found({ path: 4 }), () => 'garbage']) {
      expect(await macWallpaper(HOME, machine({ osascript: answer })).locate()).toBeNull()
    }
    expect(await macWallpaper(HOME, machine({})).locate()).toBeNull()
  })

  it('a gallery wallpaper NSWorkspace names (.madesktop): the picture it downloaded, else its thumbnail', async () => {
    const pointer = '/System/Library/Desktop Pictures/Big Sur.madesktop'
    const asset = `${SUPPORT}/com.apple.mobileAssetDesktop/Big Sur.heic`
    const info = (json: unknown) => ({ osascript: found({ path: pointer }), plutil: (args: string[]) => (expect(args).toEqual(['-convert', 'json', '-o', '-', '--', pointer]), JSON.stringify(json)) })
    expect(await macWallpaper(HOME, machine(info({ mobileAssetID: 'Big Sur', thumbnailPath: '/t.heic' }), { [asset]: 1 })).locate()).toEqual({ path: asset })
    expect(await macWallpaper(HOME, machine(info({ mobileAssetID: 'Big Sur', thumbnailPath: '/t.heic' }))).locate()).toEqual({ path: '/t.heic' })
    expect(await macWallpaper(HOME, machine(info({ mobileAssetID: 7 }))).locate()).toBeNull()
    expect(await macWallpaper(HOME, machine({ osascript: found({ path: pointer }) })).locate()).toBeNull()
  })

  it('renders through ImageIO and AVFoundation: light and dark picture, else one; nothing it can’t read', async () => {
    const b64 = (s: string) => Buffer.from(s).toString('base64')
    const render = (out: string | (() => string), file: { path: string; dark?: string } = { path: '/w.heic' }) => {
      const host = machine({ osascript: typeof out === 'string' ? () => out : out })
      return { host, pictures: macWallpaper(HOME, host).render(file) }
    }
    const both = render(JSON.stringify({ light: b64('day'), dark: b64('night') }))
    expect(await both.pictures).toEqual({ light: Buffer.from('day'), dark: Buffer.from('night') })
    expect(both.host.run).toHaveBeenCalledWith('osascript', ['-l', 'JavaScript', '-e', MAC_RENDER_SCRIPT, '1440', '2560', '/w.heic'])
    // An aerial: its two videos go in, one frame of each comes out.
    const aerial = render(JSON.stringify({ light: b64('day'), dark: b64('night') }), { path: '/L.mov', dark: '/D.mov' })
    expect(await aerial.pictures).toEqual({ light: Buffer.from('day'), dark: Buffer.from('night') })
    expect(aerial.host.run).toHaveBeenCalledWith('osascript', ['-l', 'JavaScript', '-e', MAC_RENDER_SCRIPT, '1440', '2560', '/L.mov', '/D.mov'])
    expect(await render(JSON.stringify({ light: b64('day') })).pictures).toEqual({ light: Buffer.from('day') })
    expect(await render(JSON.stringify({ light: b64('day'), dark: '' })).pictures).toEqual({ light: Buffer.from('day') })
    expect(await render('null').pictures).toBeNull()
    expect(await render(JSON.stringify({ light: '' })).pictures).toBeNull()
    expect(await render(JSON.stringify({ light: 3 })).pictures).toBeNull()
    expect(await render('not json').pictures).toBeNull()
    expect(
      await render(() => {
        throw new Error('timed out')
      }).pictures
    ).toBeNull()
  })
})

describe('Windows', () => {
  const APPDATA = 'C:\\Users\\me\\AppData\\Roaming'
  const transcoded = join(APPDATA, 'Microsoft', 'Windows', 'Themes', 'TranscodedWallpaper')
  const reg = (value: string, type = 'REG_SZ') => ({ reg: () => `\r\nHKEY_CURRENT_USER\\Control Panel\\Desktop\r\n    WallPaper    ${type}    ${value}\r\n\r\n` })

  it('the registry names the picture; Windows’ own copy when it names none that is there', async () => {
    const host = machine(reg('C:\\Pictures\\a.jpg'), { 'C:\\Pictures\\a.jpg': 1 })
    expect(await windowsWallpaper({ APPDATA }, host).locate()).toEqual({ path: 'C:\\Pictures\\a.jpg' })
    expect(host.run).toHaveBeenCalledWith('reg', ['query', 'HKCU\\Control Panel\\Desktop', '/v', 'WallPaper'])
    expect(await windowsWallpaper({ APPDATA }, machine(reg('%USERPROFILE%\\b.png', 'REG_EXPAND_SZ'), { '%USERPROFILE%\\b.png': 1 })).locate()).toEqual({ path: '%USERPROFILE%\\b.png' })
    // A plain color (empty), or a slideshow's picture that moved on: the copy.
    expect(await windowsWallpaper({ APPDATA }, machine(reg(''), { [transcoded]: 1 })).locate()).toEqual({ path: transcoded })
    expect(await windowsWallpaper({ APPDATA }, machine(reg('C:\\gone.jpg'), { [transcoded]: 1 })).locate()).toEqual({ path: transcoded })
    expect(await windowsWallpaper({}, machine(reg(''))).locate()).toBeNull()
    expect(await windowsWallpaper({ APPDATA }, machine({})).locate()).toBeNull()
  })

  it('the probe: the copy’s time, else the registry’s picture', async () => {
    expect(await windowsWallpaper({ APPDATA }, machine({}, { [transcoded]: 9 })).probe()).toBe('9')
    expect(await windowsWallpaper({ APPDATA }, machine(reg('C:\\a.jpg'), { 'C:\\a.jpg': 1 })).probe()).toBe('C:\\a.jpg')
    expect(await windowsWallpaper({}, machine({})).probe()).toBe('')
  })

  it('renders what Electron decodes (PNG, JPEG); nothing it can’t', async () => {
    const host = machine({}, { 'C:\\a.jpg': 1, 'C:\\broken.webp': 1 })
    const source = windowsWallpaper({ APPDATA }, host)
    expect(await source.render({ path: 'C:\\a.jpg' })).toEqual({ light: Buffer.from('jpeg:raw:C:\\a.jpg') })
    expect(host.jpeg).toHaveBeenCalledWith(Buffer.from('raw:C:\\a.jpg'), SHORT_SIDE, LONG_SIDE)
    expect(await source.render({ path: 'C:\\broken.webp' })).toBeNull()
    expect(await source.render({ path: 'C:\\gone.jpg' })).toBeNull()
  })
})

describe('Linux (GNOME)', () => {
  const gsettings = (values: Record<string, string>) => ({
    gsettings: (args: string[]) => {
      const value = values[args[2]!]
      if (value === undefined) throw new Error('No such key')
      return `${value}\n`
    }
  })

  it('its background and its dark one, from gsettings', async () => {
    const host = machine(gsettings({ 'picture-uri': "'file:///usr/share/backgrounds/day.png'", 'picture-uri-dark': "'file:///usr/share/backgrounds/night.png'" }))
    const source = gnomeWallpaper(host)
    expect(await source.locate()).toEqual({ path: '/usr/share/backgrounds/day.png', dark: '/usr/share/backgrounds/night.png' })
    expect(host.run).toHaveBeenCalledWith('gsettings', ['get', 'org.gnome.desktop.background', 'picture-uri'])
    expect(await source.probe()).toBe('/usr/share/backgrounds/day.png\n/usr/share/backgrounds/night.png')
    // The same picture for dark, or no dark key (an older GNOME): one.
    expect(await gnomeWallpaper(machine(gsettings({ 'picture-uri': "'/a.png'", 'picture-uri-dark': "'/a.png'" }))).locate()).toEqual({ path: '/a.png' })
    const older = gnomeWallpaper(machine(gsettings({ 'picture-uri': "'/a.png'" })))
    expect(await older.locate()).toEqual({ path: '/a.png' })
    expect(await older.probe()).toBe('/a.png\n')
  })

  it('none for an empty one, a resource, a file URL of another host, or no GNOME at all', async () => {
    for (const value of ["''", "'resource:///org/gnome/a.png'", "'file://elsewhere/a.png'", 'nothing quoted']) {
      expect(await gnomeWallpaper(machine(gsettings({ 'picture-uri': value }))).locate()).toBeNull()
    }
    const none = gnomeWallpaper(machine({}))
    expect(await none.locate()).toBeNull()
    expect(await none.probe()).toBe('')
  })

  it('renders both pictures — the light one alone when the dark one can’t be read', async () => {
    const host = machine({}, { '/day.png': 1, '/night.png': 1, '/broken.svg': 1 })
    const source = gnomeWallpaper(host)
    expect(await source.render({ path: '/day.png', dark: '/night.png' })).toEqual({ light: Buffer.from('jpeg:raw:/day.png'), dark: Buffer.from('jpeg:raw:/night.png') })
    expect(await source.render({ path: '/day.png', dark: '/broken.svg' })).toEqual({ light: Buffer.from('jpeg:raw:/day.png') })
    expect(await source.render({ path: '/day.png', dark: '/day.png' })).toEqual({ light: Buffer.from('jpeg:raw:/day.png') })
    expect(host.readFile).toHaveBeenCalledTimes(5)
  })
})

describe('which desktop', () => {
  it('macOS, Windows and Linux have one; elsewhere there is none', () => {
    const host = machine()
    for (const platform of ['darwin', 'win32', 'linux'] as const) expect(desktopWallpaper(platform, {}, HOME, host)).toMatchObject({ probe: expect.any(Function), locate: expect.any(Function), render: expect.any(Function) })
    expect(desktopWallpaper('freebsd', {}, HOME, host)).toBeUndefined()
  })
})
