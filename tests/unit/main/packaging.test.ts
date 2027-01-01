// What electron-builder leaves out of node_modules must not be required at runtime by the main
// process: it has to be bundled into out/main (electron.vite.config.ts), or the built app won't start.
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(__dirname, '../../..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')

const sources = (dir: string): string[] =>
  readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []))

describe('packaging', () => {
  it('bundles every package the main process imports and the app leaves out', () => {
    const left = /"!node_modules\/\{([^}]+)\}\/\*\*"/.exec(read('electron-builder.yml'))![1]!.split(',')
    const bundled = /externalizeDeps: \{ exclude: \[([^\]]*)\]/.exec(read('electron.vite.config.ts'))![1]!
    const imports = [...sources('electron'), ...sources('src/shared')].flatMap((file) =>
      [...read(file).matchAll(/^(?:import|export)(?! type\b)[^'"]*?from '([^'.][^']*)'|import\('([^'.][^']*)'\)/gm)].map((m) => (m[1] ?? m[2])!)
    )
    const missing = imports.filter((name) => left.some((l) => name === l || name.startsWith(`${l}/`)) && !bundled.includes(`'${name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/')}'`))
    expect([...new Set(missing)]).toEqual([])
  })
})
