import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'

const root = join(__dirname, '..', '..', '..')
const builder = parse(readFileSync(join(root, 'electron-builder.yml'), 'utf8')) as {
  electronFuses?: Record<string, boolean>
  mac?: { hardenedRuntime?: boolean; entitlements?: string; entitlementsInherit?: string; sign?: string }
  linux?: { maintainer?: string }
}
/** The entitlement keys a plist grants. */
const granted = (file: string) => [...readFileSync(join(root, file), 'utf8').matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((m) => m[1])

describe('packaging', () => {
  it('flips Electron’s fuses: never run as Node, no NODE_OPTIONS or --inspect, code only from a checked app.asar, encrypted cookies', () => {
    expect(builder.electronFuses).toEqual({
      // ELECTRON_RUN_AS_NODE=1 Mindeck -e … would be a Node with Mindeck's camera/microphone/folder permissions.
      // Mindeck's own Node programs run in utility processes (lib/nodeProcess.ts).
      runAsNode: false,
      enableCookieEncryption: true,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true
    })
    expect(builder.mac?.hardenedRuntime).toBe(true)
  })

  it('a .deb names Mindeck’s support as its maintainer (dpkg shows it to everyone who installs it)', () => {
    expect(builder.linux?.maintainer).toBe('Mindeck <support@mindeck.de>')
  })

  it('grants the signed macOS app only what it needs — the helpers JIT alone, the plugin helper native addons', () => {
    expect(builder.mac?.entitlements).toBe('build/entitlements.mac.plist')
    expect(builder.mac?.entitlementsInherit).toBe('build/entitlements.mac.inherit.plist')
    // No debugger, no injected or foreign libraries, no unsigned executable memory (V8 uses MAP_JIT). Camera and
    // microphone for websites in Mindeck's browser (its permission handler decides per site). Apple events to start
    // playlists and set the volume in Spotify and Apple Music (macOS asks once per app).
    expect(granted(builder.mac!.entitlements!)).toEqual(['com.apple.security.cs.allow-jit', 'com.apple.security.automation.apple-events', 'com.apple.security.device.camera', 'com.apple.security.device.audio-input'])
    expect(granted(builder.mac!.entitlementsInherit!)).toEqual(['com.apple.security.cs.allow-jit'])
    // Library validation is off only in the plugin helper: utility processes with the project's ESLint/Prettier
    // and tsconfig plugins (allowLoadingUnsignedLibraries), whose native addons aren't signed by Mindeck.
    expect(granted('build/entitlements.mac.plugin.plist')).toEqual(['com.apple.security.cs.allow-jit', 'com.apple.security.cs.disable-library-validation'])
  })

  it('signs the plugin helper with its own entitlements, everything else as electron-builder would', async () => {
    expect(builder.mac?.sign).toBe('build/sign.cjs')
    const hook = createRequire(__filename)(join(root, 'build/sign.cjs')) as {
      signWith: (sign: (opts: unknown) => Promise<void>) => (opts: { optionsForFile: (file: string) => object }) => Promise<void>
      PLUGIN_ENTITLEMENTS: string
    }
    expect(hook.PLUGIN_ENTITLEMENTS).toBe(join(root, 'build/entitlements.mac.plugin.plist'))
    const sign = vi.fn(async (_opts: unknown) => {})
    const base = (file: string) => ({ entitlements: file.endsWith('Mindeck.app') ? 'main.plist' : 'inherit.plist', hardenedRuntime: true })
    await hook.signWith(sign)({ optionsForFile: base, app: '/out/Mindeck.app' } as never)
    const { optionsForFile, app } = sign.mock.calls[0][0] as { optionsForFile: (file: string) => object; app: string }
    expect(app).toBe('/out/Mindeck.app')
    const fw = '/out/Mindeck.app/Contents/Frameworks'
    expect(optionsForFile('/out/Mindeck.app')).toEqual({ entitlements: 'main.plist', hardenedRuntime: true })
    expect(optionsForFile(`${fw}/Mindeck Helper.app`)).toEqual({ entitlements: 'inherit.plist', hardenedRuntime: true })
    expect(optionsForFile(`${fw}/Mindeck Helper (Renderer).app`)).toEqual({ entitlements: 'inherit.plist', hardenedRuntime: true })
    for (const file of [`${fw}/Mindeck Helper (Plugin).app`, `${fw}/Mindeck Helper (Plugin).app/Contents/MacOS/Mindeck Helper (Plugin)`])
      expect(optionsForFile(file)).toEqual({ entitlements: hook.PLUGIN_ENTITLEMENTS, hardenedRuntime: true })
  })
})

describe('afterPack', () => {
  type Context = { electronPlatformName: string; appOutDir: string; packager: { appInfo: { productFilename: string }; projectDir: string; platformSpecificBuildOptions: { identity?: string | null } } }
  const hook = createRequire(__filename)(join(root, 'build/afterPack.cjs')) as { default: (context: Context) => Promise<void>; UPDATE_MODE_FILE: string; NOTICES_FILE: string }

  /** A packed app's resources in a temp folder: node-pty's prebuilds and the unpacked typescript/lib. */
  function packed(platform: 'darwin' | 'win32' | 'linux', identity?: string | null, prebuilds = true) {
    const out = mkdtempSync(join(tmpdir(), 'afterpack-'))
    const resources = platform === 'darwin' ? join(out, 'Mindeck.app', 'Contents', 'Resources') : join(out, 'resources')
    const unpacked = join(resources, 'app.asar.unpacked', 'node_modules')
    mkdirSync(join(unpacked, 'typescript', 'lib'), { recursive: true })
    writeFileSync(join(unpacked, 'typescript', 'lib', 'typescript.js'), '')
    if (prebuilds) for (const dir of ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64']) mkdirSync(join(unpacked, 'node-pty', 'prebuilds', dir), { recursive: true })
    const context: Context = { electronPlatformName: platform, appOutDir: out, packager: { appInfo: { productFilename: 'Mindeck' }, projectDir: root, platformSpecificBuildOptions: { identity } } }
    return { context, resources, unpacked, done: () => rmSync(out, { recursive: true, force: true }) }
  }

  it('puts TypeScript’s standard library back (files drops every .d.ts) and keeps only this platform’s node-pty prebuilds', async () => {
    const app = packed('darwin', 'Developer ID Application: X')
    await hook.default(app.context)
    const libs = readdirSync(join(app.unpacked, 'typescript', 'lib'))
    expect(libs).toContain('lib.d.ts')
    expect(libs).toContain('lib.es5.d.ts')
    expect(libs).toContain('lib.dom.d.ts')
    expect(libs.filter((f) => f.endsWith('.d.ts')).every((f) => f.startsWith('lib.'))).toBe(true)
    expect(readFileSync(join(app.unpacked, 'typescript', 'lib', 'lib.es5.d.ts'), 'utf8')).toContain('interface Array<T>')
    expect(readdirSync(join(app.unpacked, 'node-pty', 'prebuilds')).sort()).toEqual(['darwin-arm64', 'darwin-x64'])
    // Signed with a Developer ID: Squirrel.Mac updates it, no marker.
    expect(readdirSync(app.resources)).not.toContain(hook.UPDATE_MODE_FILE)
    // The licenses of what it ships: the production packages, each with its license text — no build tools.
    const notices = readFileSync(join(app.resources, hook.NOTICES_FILE), 'utf8')
    expect(notices).toMatch(/^Mindeck \d+\.\d+\.\d+ — third-party software notices/)
    expect(notices).toMatch(/\nreact \d+\.\d+\.\d+ — MIT\n/)
    expect(notices).toContain('Permission is hereby granted, free of charge')
    expect(notices).toMatch(/\nnode-pty \d/)
    expect(notices).not.toMatch(/\n(vitest|electron-builder|eslint) \d/)
    app.done()
  })

  it('marks a Mac build signed ad hoc to update by hand — and only that', async () => {
    const adHoc = packed('darwin', '-')
    await hook.default(adHoc.context)
    expect(readFileSync(join(adHoc.resources, hook.UPDATE_MODE_FILE), 'utf8')).toBe('manual\n')
    adHoc.done()
    for (const [platform, identity] of [['darwin', undefined], ['win32', '-'], ['linux', '-']] as const) {
      const app = packed(platform, identity, platform !== 'linux') // Linux compiles node-pty: no prebuilds
      await hook.default(app.context)
      expect(readdirSync(app.resources)).not.toContain(hook.UPDATE_MODE_FILE)
      expect(readdirSync(join(app.unpacked, 'typescript', 'lib'))).toContain('lib.es5.d.ts')
      app.done()
    }
  })

  it('fails the build when TypeScript’s library isn’t where it should be', async () => {
    const app = packed('linux', undefined, false)
    const empty = mkdtempSync(join(tmpdir(), 'afterpack-project-'))
    mkdirSync(join(empty, 'node_modules', 'typescript', 'lib'), { recursive: true })
    await expect(hook.default({ ...app.context, packager: { ...app.context.packager, projectDir: empty } })).rejects.toThrow(/no lib\.\*\.d\.ts/)
    rmSync(empty, { recursive: true, force: true })
    app.done()
  })
})

describe('Docker', () => {
  const compose = parse(readFileSync(join(root, 'docker-compose.yml'), 'utf8')) as {
    services: { core: { read_only?: boolean; tmpfs?: string[]; cap_drop?: string[]; security_opt?: string[]; volumes: string[] } }
  }
  const dockerfile = readFileSync(join(root, 'Dockerfile'), 'utf8')

  it('runs the core hardened: no capabilities, no privilege gain, a read-only image with in-memory /tmp and home', () => {
    const core = compose.services.core
    expect(core.read_only).toBe(true)
    expect(core.cap_drop).toEqual(['ALL'])
    expect(core.security_opt).toContain('no-new-privileges:true')
    expect(core.tmpfs).toEqual(['/tmp', '/home/node:uid=1000,gid=1000'])
    // The projects folder: an empty ./projects by default (never the compose folder with its .env), read-only unless asked.
    expect(core.volumes).toContain('${MINDECK_PROJECTS_DIR:-./projects}:/projects:${MINDECK_PROJECTS_MODE:-ro}')
    expect(dockerfile).toMatch(/^HEALTHCHECK /m)
  })

  it('builds from base images pinned by digest', () => {
    const bases = [...dockerfile.matchAll(/^FROM (\S+)/gm)].map((m) => m[1])
    expect(bases).toHaveLength(2)
    for (const base of bases) expect(base).toMatch(/^node:26-bookworm(-slim)?@sha256:[0-9a-f]{64}$/)
    // The server package too: its node and modules run on the customers' own hosts.
    const remote = [...readFileSync(join(root, 'remote', 'Dockerfile'), 'utf8').matchAll(/^FROM (\S+)/gm)].map((m) => m[1]).filter((base) => base !== 'scratch')
    expect(remote).toHaveLength(1)
    expect(remote[0]).toMatch(/^node:26-bullseye@sha256:[0-9a-f]{64}$/)
  })
})

describe('Releases', () => {
  type Workflow = { jobs: Record<string, { needs?: string[]; if?: string; strategy?: { matrix?: unknown }; steps?: { uses?: string; with?: Record<string, unknown>; run?: string }[] }> }
  const workflow = (name: string) => parse(readFileSync(join(root, '.github', 'workflows', name), 'utf8')) as Workflow
  const publishers = (w: Workflow) => Object.entries(w.jobs).filter(([, job]) => job.steps?.some((s) => s.uses?.startsWith('softprops/action-gh-release'))).map(([name]) => name)

  it('one workflow publishes a tag, once everything is built: half a release would be `latest` for every updater and download link', () => {
    expect(publishers(workflow('cd.yml'))).toEqual([])
    const release = workflow('release.yml')
    expect(publishers(release)).toEqual(['publish'])
    expect(release.jobs.publish.needs).toEqual(['build', 'web', 'plan'])
    // The web bundle goes along, and the check before publishing knows it.
    expect(release.jobs.publish.steps!.find((s) => s.run?.includes('Mindeck-Setup.exe'))!.run).toContain('mindeck-web-${GITHUB_REF_NAME}.tar.gz')
  })

  it('RELEASE_PLATFORMS picks the desktop apps a release carries; unset, all of them', () => {
    const release = workflow('release.yml')
    expect(release.jobs.build.needs).toEqual(['remote', 'plan'])
    expect(release.jobs.build.strategy!.matrix).toBe('${{ fromJSON(needs.plan.outputs.matrix) }}')
    const script = release.jobs.plan.steps![0].run!
    const dir = mkdtempSync(join(tmpdir(), 'mindeck-plan-'))
    const plan = (platforms?: string) => {
      const out = join(dir, 'out')
      writeFileSync(out, '')
      execFileSync('bash', ['-c', script], { env: { PATH: process.env.PATH, GITHUB_OUTPUT: out, ...(platforms === undefined ? {} : { RELEASE_PLATFORMS: platforms }) }, stdio: 'pipe' })
      const lines = Object.fromEntries(readFileSync(out, 'utf8').trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
      const jobs = (JSON.parse(lines.matrix) as { include: { platform: string; arch: string }[] }).include
      return { platforms: lines.platforms, jobs: jobs.map((j) => `${j.platform}-${j.arch}`) }
    }
    try {
      expect(plan()).toEqual({ platforms: 'linux mac win', jobs: ['mac-universal', 'win-universal', 'linux-x64', 'linux-arm64'] })
      expect(plan('mac')).toEqual({ platforms: 'mac', jobs: ['mac-universal'] })
      expect(plan(' linux, mac ')).toEqual({ platforms: 'linux mac', jobs: ['mac-universal', 'linux-x64', 'linux-arm64'] })
      expect(() => plan('mac windows')).toThrow() // a typo stops the release instead of leaving a platform out
      expect(() => plan(' , ')).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    // The check before publishing asks for the downloads of exactly these platforms.
    const check = release.jobs.publish.steps!.find((s) => s.run?.includes('Mindeck-Setup.exe'))!.run!
    expect(check).toContain('for p in $PLATFORMS')
    for (const file of ['Mindeck-mac-arm64.dmg', 'latest-mac.yml', 'Mindeck-Setup.exe', 'latest.yml', 'Mindeck.AppImage', 'latest-linux-arm64.yml']) expect(check).toContain(file)
  })

  it('what a release installs on its builders is a version it names', () => {
    const steps = workflow('release.yml').jobs.build.steps!.filter((s) => s.run?.includes('gem install'))
    expect(steps).toHaveLength(1)
    expect(steps[0].run).toMatch(/gem install .*fpm --version \d+\.\d+\.\d+/)
  })

  it('a pre-release tag leaves the image’s :latest where it is', () => {
    const meta = workflow('cd.yml').jobs.image.steps!.find((s) => s.uses?.startsWith('docker/metadata-action'))!
    expect(String(meta.with!.flavor)).toContain("!contains(github.ref_name, '-')")
  })
})
