// electron-builder afterPack (before signing): fixes up the packed app's resources.
// - Keeps only this platform's node-pty prebuilds: the others would ship for nothing (and a `files`
//   list per platform would replace the shared one).
// - Puts TypeScript's standard library back: `files` drops every *.d.ts, and a later pattern can't
//   bring them back — without lib.*.d.ts the editor's TypeScript service reports "Cannot find global
//   type 'Array'" in every project that has no TypeScript of its own.
// - Marks a macOS build signed ad hoc (no Developer ID: `mac.identity` "-"). Squirrel.Mac only takes
//   an update signed like the running app, and an ad hoc signature is unique to its build — so such a
//   build would download every update and then reject it. With the marker it offers the new version's
//   download instead, as a .deb does (UpdateService's manualUpdateFile).
// - Writes THIRD_PARTY_NOTICES.txt (build/notices.cjs): the licenses of every package it ships.
const { copyFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { thirdPartyNotices } = require('./notices.cjs')

/** The notices file in Resources (Settings → About opens it). */
const NOTICES_FILE = 'THIRD_PARTY_NOTICES.txt'

/** The file in Resources that says how this build updates, and what it holds for "by hand". */
const UPDATE_MODE_FILE = 'update-mode'

/** The packed app's resources folder. */
function resourcesOf(context) {
  const platform = context.electronPlatformName // darwin | win32 | linux
  return platform === 'darwin'
    ? join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
    : join(context.appOutDir, 'resources')
}

function keepOwnPrebuilds(resources, platform) {
  const prebuilds = join(resources, 'app.asar.unpacked', 'node_modules', 'node-pty', 'prebuilds')
  let entries = []
  try {
    entries = readdirSync(prebuilds)
  } catch {
    return // Linux: node-pty was compiled, no prebuilds
  }
  for (const entry of entries) if (!entry.startsWith(`${platform}-`)) rmSync(join(prebuilds, entry), { recursive: true, force: true })
}

/** lib.d.ts, lib.es2015.d.ts, lib.dom.d.ts …: TypeScript's own declarations (unpacked with it, asarUnpack). */
function copyTypeScriptLibs(resources, projectDir) {
  const from = join(projectDir, 'node_modules', 'typescript', 'lib')
  const to = join(resources, 'app.asar.unpacked', 'node_modules', 'typescript', 'lib')
  const libs = readdirSync(from).filter((name) => name.startsWith('lib.') && name.endsWith('.d.ts'))
  if (libs.length === 0) throw new Error(`afterPack: no lib.*.d.ts in ${from}`)
  for (const name of libs) copyFileSync(join(from, name), join(to, name))
  return libs.length
}

async function afterPack(context) {
  const platform = context.electronPlatformName
  const resources = resourcesOf(context)
  keepOwnPrebuilds(resources, platform)
  copyTypeScriptLibs(resources, context.packager.projectDir)
  writeFileSync(join(resources, NOTICES_FILE), thirdPartyNotices(context.packager.projectDir))
  if (platform === 'darwin' && context.packager.platformSpecificBuildOptions.identity === '-') {
    writeFileSync(join(resources, UPDATE_MODE_FILE), 'manual\n')
  }
}

exports.default = afterPack
exports.UPDATE_MODE_FILE = UPDATE_MODE_FILE
exports.NOTICES_FILE = NOTICES_FILE
