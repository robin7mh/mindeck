import type {
  LspCodeFix,
  LspCompletion,
  LspCompletionDetails,
  LspDiagnostic,
  LspHover,
  LspLocation,
  LspRange,
  LspRename,
  LspSignature,
  LspSymbol
} from '@shared/types/lsp'
import { companionOf, isTypeScriptFile, languageOf } from '@shared/types/languages'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { confine } from '../../lib/confine'
import { TsBackend, type TsOptions } from './TsBackend'
import { GenericBackend, type GenericOptions } from './GenericBackend'

export { bundledTsserver, findTsserver } from './TsBackend'

/** Without a ToolsService: no language servers besides tsserver. */
const NO_SERVERS = { dir: '', locate: async () => undefined }

export interface LspOptions extends TsOptions {
  /** Language servers for everything that isn't TypeScript / JavaScript; none when absent. */
  servers?: Omit<GenericOptions, 'resolveRoot'>
}

/** What a companion's completion carries, so resolving it goes back there. */
type Aside = { companion: unknown }
const isAside = (data: unknown): data is Aside => !!data && typeof data === 'object' && 'companion' in data

/** The file's package.json, or one above it in the project, names Tailwind. */
export async function usesTailwind(root: string, path: string): Promise<boolean> {
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const text = await confine(root, join(dir, 'package.json'))
      .then((file) => readFile(file, 'utf8'))
      .catch(() => '')
    if (/"(?:@tailwindcss\/[\w-]+|tailwindcss)"\s*:/.test(text)) return true
    if (dir === '.' || dir === dirname(dir)) return false
  }
}

/**
 * Language intelligence for every file the editor opens: TypeScript and
 * JavaScript from the project's tsserver, every other language from its
 * own language server. Callers don't care which — each call goes to the
 * backend of its file. In projects with Tailwind CSS its server answers beside
 * the file's own: classes, their colours, and mistakes in them.
 */
export class LspService {
  private readonly ts: TsBackend
  private readonly generic: GenericBackend
  /** Answers beside a file's own language (Tailwind CSS). */
  private readonly companion: GenericBackend

  constructor(private readonly opts: LspOptions) {
    this.ts = new TsBackend(opts)
    this.generic = new GenericBackend({ resolveRoot: opts.resolveRoot, trusted: opts.trusted, tools: NO_SERVERS, ...opts.servers })
    this.companion = new GenericBackend({ resolveRoot: opts.resolveRoot, trusted: opts.trusted, tools: NO_SERVERS, ...opts.servers, languageOf: companionOf })
  }

  async open(projectId: string, path: string, text: string): Promise<{ available: boolean; language?: string }> {
    const [own, beside] = await Promise.all([
      isTypeScriptFile(path) ? this.ts.open(projectId, path, text) : this.generic.open(projectId, path, text),
      this.openBeside(projectId, path, text)
    ])
    const language = isTypeScriptFile(path) ? 'typescript' : languageOf(path)?.id
    // A file whose own language has no server here still gets the companion's answers.
    return { available: own.available || beside, language: own.available || !beside ? language : 'tailwind' }
  }

  private async openBeside(projectId: string, path: string, text: string): Promise<boolean> {
    const root = companionOf(path) && this.opts.resolveRoot(projectId)
    if (!root || !(await usesTailwind(root, path))) return false
    return (await this.companion.open(projectId, path, text).catch(() => ({ available: false }))).available
  }

  /** What the file's own server says and what the companion adds; without a companion, the own answer (or its error) alone. */
  private async both<T>(projectId: string, path: string, own: () => Promise<T>, beside: () => Promise<T>, none: T, join: (own: T, beside: T) => T): Promise<T> {
    if (!(await this.companion.has(projectId, path).catch(() => false))) return own()
    const [a, b] = await Promise.all([own().catch(() => none), beside().catch(() => none)])
    return join(a, b)
  }

  async change(projectId: string, path: string, text: string): Promise<void> {
    await Promise.all([
      isTypeScriptFile(path) ? this.ts.change(projectId, path, text) : this.generic.change(projectId, path, text),
      this.companion.change(projectId, path, text)
    ])
  }

  async close(projectId: string, path: string): Promise<void> {
    await Promise.all([isTypeScriptFile(path) ? this.ts.close(projectId, path) : this.generic.close(projectId, path), this.companion.close(projectId, path)])
  }

  /** A language server's own command (jdtls: start a Java debug session …). */
  executeCommand(projectId: string, languageId: string, command: string, args: unknown[]): Promise<unknown> {
    return this.generic.executeCommand(projectId, languageId, command, args)
  }

  async diagnostics(projectId: string, paths: string[]): Promise<Record<string, LspDiagnostic[]>> {
    const [ts, other, beside] = await Promise.all([
      this.ts.diagnostics(projectId, paths.filter(isTypeScriptFile)),
      this.generic.diagnostics(projectId, paths.filter((p) => !isTypeScriptFile(p))),
      this.companion.diagnostics(projectId, paths)
    ])
    const out = { ...ts, ...other }
    for (const [path, list] of Object.entries(beside)) out[path] = [...(out[path] ?? []), ...list]
    return out
  }

  hover(projectId: string, path: string, line: number, offset: number): Promise<LspHover | null> {
    return this.both<LspHover | null>(
      projectId,
      path,
      () => (isTypeScriptFile(path) ? this.ts.hover(projectId, path, line, offset) : this.generic.hover(projectId, path, line, offset)),
      () => this.companion.hover(projectId, path, line, offset),
      null,
      (own, beside) => own ?? beside
    )
  }

  completions(projectId: string, path: string, line: number, offset: number, trigger?: string): Promise<LspCompletion[]> {
    return this.both<LspCompletion[]>(
      projectId,
      path,
      () => (isTypeScriptFile(path) ? this.ts.completions(projectId, path, line, offset, trigger) : this.generic.completions(projectId, path, line, offset, trigger)),
      async () => (await this.companion.completions(projectId, path, line, offset, trigger)).map((c) => ({ ...c, data: { companion: c.data } satisfies Aside })),
      [],
      (own, beside) => [...own, ...beside]
    )
  }

  completionDetails(projectId: string, path: string, line: number, offset: number, name: string, source?: string, data?: unknown): Promise<LspCompletionDetails | null> {
    if (isAside(data)) return this.companion.completionDetails(projectId, path, data.companion)
    return isTypeScriptFile(path) ? this.ts.completionDetails(projectId, path, line, offset, name, source, data) : this.generic.completionDetails(projectId, path, data)
  }

  definition(projectId: string, path: string, line: number, offset: number): Promise<LspLocation[]> {
    return isTypeScriptFile(path) ? this.ts.definition(projectId, path, line, offset) : this.generic.definition(projectId, path, line, offset)
  }

  references(projectId: string, path: string, line: number, offset: number): Promise<LspLocation[]> {
    return isTypeScriptFile(path) ? this.ts.references(projectId, path, line, offset) : this.generic.references(projectId, path, line, offset)
  }

  rename(projectId: string, path: string, line: number, offset: number, newName: string): Promise<LspRename> {
    return isTypeScriptFile(path) ? this.ts.rename(projectId, path, line, offset, newName) : this.generic.rename(projectId, path, line, offset, newName)
  }

  signature(projectId: string, path: string, line: number, offset: number): Promise<LspSignature | null> {
    return isTypeScriptFile(path) ? this.ts.signature(projectId, path, line, offset) : this.generic.signature(projectId, path, line, offset)
  }

  /** Quick fixes: TypeScript's for these error codes, a language server's for the diagnostics in the range. */
  codeFixes(projectId: string, path: string, at: LspRange, errorCodes: number[]): Promise<LspCodeFix[]> {
    return this.both<LspCodeFix[]>(
      projectId,
      path,
      () => (isTypeScriptFile(path) ? this.ts.codeFixes(projectId, path, at, errorCodes) : this.generic.codeFixes(projectId, path, at)),
      () => this.companion.codeFixes(projectId, path, at),
      [],
      (own, beside) => [...own, ...beside]
    )
  }

  /** A file's symbols (the outline) — TypeScript's come from Monaco's own service in the editor. */
  async symbols(projectId: string, path: string): Promise<LspSymbol[]> {
    return isTypeScriptFile(path) ? [] : this.generic.symbols(projectId, path)
  }

  /** A project's trust changed: TypeScript switches servers (keeping the open files); other servers stop until files open again. */
  async retrust(projectId: string): Promise<void> {
    // A server that can't start now (the folder is gone) starts with the next file opened.
    await Promise.all([this.ts.retrust(projectId).catch(() => {}), this.generic.forget(projectId), this.companion.forget(projectId)])
  }

  dispose(): void {
    this.ts.dispose()
    void this.generic.dispose()
    void this.companion.dispose()
  }
}
