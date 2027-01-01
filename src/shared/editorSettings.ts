import { z } from 'zod'
import type { EditorSettings } from './types/migrate'

/**
 * What an editor setting may look like: checked where one arrives from outside (`editor:update`, the
 * account's copy of Settings Sync). Prettier's `plugins` and `parser` name code to load: never taken over.
 */
const flag = z.boolean()
const word = z.string().max(500)
const list = z.array(word).max(500)
const count = (max: number) => z.number().min(0).max(max)

const forLanguages = {
  fontSize: count(200),
  fontFamily: word,
  fontLigatures: flag,
  lineHeight: count(500),
  tabSize: count(100),
  insertSpaces: flag,
  wordWrap: z.enum(['off', 'on', 'wordWrapColumn', 'bounded']),
  wordWrapColumn: count(10_000),
  minimap: flag,
  lineNumbers: z.enum(['on', 'off', 'relative', 'interval']),
  renderWhitespace: z.enum(['none', 'boundary', 'selection', 'trailing', 'all']),
  cursorStyle: z.enum(['line', 'block', 'underline', 'line-thin', 'block-outline', 'underline-thin']),
  cursorBlinking: z.enum(['blink', 'smooth', 'phase', 'expand', 'solid']),
  rulers: z.array(count(10_000)).max(50),
  stickyScroll: flag,
  smoothScrolling: flag,
  bracketPairColorization: flag,
  formatOnSave: flag,
  prettier: flag
}

const shape = {
  ...forLanguages,
  inlineBlame: flag,
  prettierOptions: z
    .record(word, z.union([word, z.number(), flag]))
    .transform(({ plugins: _plugins, parser: _parser, ...options }) => options),
  eslintFixOnSave: flag,
  vim: flag,
  vimMappings: z.array(z.object({ mode: z.enum(['normal', 'insert', 'visual']), before: word, after: word })).max(2000),
  blankLines: z.object({ onSave: flag, keepOne: flag }),
  liveServer: z.object({ port: count(65_535), root: word, noBrowser: flag, fullReload: flag, ignore: list, wait: count(600_000) }).partial(),
  sass: z
    .object({
      formats: z.array(z.object({ format: z.enum(['expanded', 'compressed']), extensionName: word, savePath: word.nullish() })).max(50),
      generateMap: flag,
      exclude: list,
      watchOnLaunch: flag
    })
    .partial(),
  languages: z.record(word, z.object(forLanguages).partial()),
  keybindings: z.array(z.object({ key: word, command: word, when: z.string().max(5000).optional() })).max(5000),
  importedFrom: z.object({ app: word, at: word })
} satisfies Record<keyof EditorSettings, z.ZodType>

/** Some editor settings; unknown ones are left out, a wrong value is refused. */
export const editorPatch = z.object(shape).partial()

/** The settings in `raw` that are what they should be; the rest is left out (the account's copy may come from a newer Mindeck). */
export function cleanEditorSettings(raw: unknown): EditorSettings {
  if (!raw || typeof raw !== 'object') return {}
  const entries = Object.entries(shape).flatMap(([key, schema]) => {
    const value = schema.safeParse((raw as Record<string, unknown>)[key])
    return value.success ? [[key, value.data]] : []
  })
  return Object.fromEntries(entries) as EditorSettings
}

const snippet = z.object({
  name: word,
  language: word,
  prefix: word,
  body: z.string().max(100_000),
  description: z.string().max(5000).optional(),
  imports: z.array(z.object({ from: word, names: list })).max(100).optional()
})

/** The well-formed snippets in `raw`. */
export function cleanSnippets(raw: unknown[]): z.infer<typeof snippet>[] {
  return raw.flatMap((s) => {
    const parsed = snippet.safeParse(s)
    return parsed.success ? [parsed.data] : []
  })
}
