// Builds vendor/mediaremote-adapter into out/music (macOS only): the framework /usr/bin/perl loads, the
// script that loads it, and the little program that tells whether macOS still answers. Plain clang,
// no CMake. Run before `dev` and `build`; skips what is already newer than the sources.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const src = join(root, 'vendor/mediaremote-adapter')
const out = join(root, 'out/music')
const framework = join(out, 'MediaRemoteAdapter.framework')
const binary = join(framework, 'Versions/A/MediaRemoteAdapter')
const client = join(out, 'MediaRemoteAdapterTestClient')

if (process.platform !== 'darwin') process.exit(0)

const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]))
const newest = Math.max(...[...files(src), import.meta.filename].map((f) => statSync(f).mtimeMs))
const built = (f) => {
  try {
    return statSync(f).mtimeMs >= newest
  } catch {
    return false
  }
}
if (built(binary) && built(client)) process.exit(0)

rmSync(out, { recursive: true, force: true })
mkdirSync(join(framework, 'Versions/A/Resources'), { recursive: true })
const clang = ['-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=13.0', '-fobjc-arc', '-O2', `-I${join(src, 'include')}`, `-I${join(src, 'src')}`]
const objc = (dir) => files(join(src, 'src', dir)).filter((f) => f.endsWith('.m'))
execFileSync(
  'clang',
  [...clang, '-dynamiclib', '-fvisibility=default', '-install_name', '@rpath/MediaRemoteAdapter.framework/Versions/A/MediaRemoteAdapter',
    ...objc('adapter'), ...objc('private'), ...objc('utility'),
    '-framework', 'Foundation', '-framework', 'AppKit', '-framework', 'UniformTypeIdentifiers', '-o', binary],
  { stdio: 'inherit' }
)
execFileSync('clang', [...clang, `-I${join(src, 'src/test')}`, ...objc('test'), '-framework', 'Foundation', '-framework', 'MediaPlayer', '-o', client], { stdio: 'inherit' })
writeFileSync(
  join(framework, 'Versions/A/Resources/Info.plist'),
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>MediaRemoteAdapter</string>
<key>CFBundleIdentifier</key><string>de.mindeck.mediaremoteadapter</string>
<key>CFBundleName</key><string>MediaRemoteAdapter</string>
<key>CFBundlePackageType</key><string>FMWK</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
</dict></plist>
`
)
symlinkSync('A', join(framework, 'Versions/Current'))
symlinkSync('Versions/Current/MediaRemoteAdapter', join(framework, 'MediaRemoteAdapter'))
symlinkSync('Versions/Current/Resources', join(framework, 'Resources'))
cpSync(join(src, 'bin/mediaremote-adapter.pl'), join(out, 'mediaremote-adapter.pl'))
cpSync(join(src, 'LICENSE'), join(out, 'LICENSE'))
execFileSync('codesign', ['--force', '--sign', '-', framework], { stdio: 'inherit' })
