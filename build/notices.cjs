// THIRD_PARTY_NOTICES.txt: the licenses and copyright notices of every package Mindeck ships — the
// production dependencies in package-lock.json (what electron-builder packs, and what Vite bundles
// into the renderer: those are dependencies too). MIT, ISC, BSD and Apache-2.0 ask for exactly this.
// Electron brings its own (LICENSE, LICENSES.chromium.html next to its binary). build/afterPack.cjs
// writes the file into the app's resources; Settings → About opens it.
const { readdirSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.(md|txt|markdown))?$|^licen[cs]e[-.]/i

/** The license texts a package ships (LICENSE, LICENCE.md, COPYING, NOTICE …), in a stable order. */
function licenseTexts(dir) {
  let names = []
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  return names
    .filter((name) => LICENSE_FILE.test(name))
    .sort()
    .map((name) => readFileSync(join(dir, name), 'utf8').trim())
    .filter(Boolean)
}

/** The license a package declares: `license`, or the older `licenses: [{ type }]`. */
function declared(pkg) {
  if (typeof pkg.license === 'string') return pkg.license
  if (pkg.license && typeof pkg.license.type === 'string') return pkg.license.type
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l) => l.type ?? l).join(' OR ')
  return 'UNKNOWN'
}

/** Every production package of the lockfile, once per name and version, with its license. */
function shippedPackages(projectDir) {
  const lock = JSON.parse(readFileSync(join(projectDir, 'package-lock.json'), 'utf8'))
  const seen = new Map()
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (!path || entry.dev || entry.devOptional || entry.link) continue
    const dir = join(projectDir, path)
    let pkg
    try {
      pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    } catch {
      continue // an optional package for another platform: not installed, not shipped
    }
    const key = `${pkg.name}@${pkg.version}`
    if (seen.has(key)) continue
    seen.set(key, { name: pkg.name, version: pkg.version, license: declared(pkg), texts: licenseTexts(dir), homepage: pkg.homepage })
  }
  return [...seen.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1))
}

/** The whole notices file. */
function thirdPartyNotices(projectDir) {
  const own = JSON.parse(readFileSync(join(projectDir, 'package.json'), 'utf8'))
  const packages = shippedPackages(projectDir)
  const rule = '-'.repeat(78)
  const head = [
    `Mindeck ${own.version} — third-party software notices`,
    '',
    'Mindeck includes the open-source software listed below. Each is distributed under its own',
    'license, reproduced here with its copyright notices. Electron and Chromium ship their',
    'licenses next to the Electron binary (LICENSE, LICENSES.chromium.html).',
    '',
    `${packages.length} packages.`,
    ''
  ]
  const body = packages.map((p) =>
    [
      rule,
      `${p.name} ${p.version} — ${p.license}`,
      ...(p.homepage ? [p.homepage] : []),
      '',
      p.texts.length ? p.texts.join('\n\n') : `(No license file in the package; its declared license: ${p.license}.)`,
      ''
    ].join('\n')
  )
  return [...head, ...body].join('\n')
}

module.exports = { thirdPartyNotices, shippedPackages }
