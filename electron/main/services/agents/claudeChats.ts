// Claude Code's own conversations — the ones started in a terminal with `claude` — so a Mindeck
// agent session can take one up (`claude --resume <id>`). Claude Code keeps each as a JSON-lines
// file in a folder per working directory: <config>/projects/<the folder's path, every character
// but letters and digits as "-">/<id>.jsonl. These files grow large (a long day: ~100 MB), so only
// their head and tail are read. Unknown lines are skipped: newer Claude Code versions write more.
import { randomUUID } from 'node:crypto'
import { open, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ClaudeChat } from '@shared/types/agents'
import type { ChatMessage, ToolCallPart } from '@shared/types/ai'
import { toolRisk, toolTitle } from './transcript'

/** Where Claude Code keeps its conversations: its config folder's `projects` (CLAUDE_CONFIG_DIR, else ~/.claude). */
export function claudeProjectsDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'projects')
}

/** Claude Code's folder name for a working directory; past 200 characters it adds a hash, so a long one is matched by its start. */
const LONG = 200
export const folderName = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, '-')

/** The folder of a working directory's conversations, or undefined without any. */
async function folderOf(root: string, cwd: string): Promise<string | undefined> {
  const name = folderName(cwd)
  const names = await readdir(root).catch(() => [] as string[])
  if (names.includes(name)) return join(root, name)
  if (name.length <= LONG) return undefined
  const found = names.find((n) => n.startsWith(`${name.slice(0, LONG)}-`))
  return found && join(root, found)
}

/** A conversation's id: Claude Code names its files by a UUID. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isChatId = (id: string) => ID.test(id)

const HEAD = 64 * 1024
const TAIL = 256 * 1024
/** How much of a conversation's end becomes the session's history — its last turns, not all of a long day. */
const HISTORY_MESSAGES = 120
/** Read from the end in chunks of this, until there are this many questions or this much was read. */
const HISTORY = { chunk: 4 * 1024 * 1024, prompts: HISTORY_MESSAGES / 2, max: 64 * 1024 * 1024 }
const TITLE_MAX = 80
const OUTPUT_LIMIT = 4000

type Line = Record<string, unknown>

/** The whole JSON lines in `length` bytes from `start` (a line cut off at either end is dropped). */
async function linesAt(file: string, start: number, length: number, size: number): Promise<Line[]> {
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(Math.min(length, size - start))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
    const raw = buffer.subarray(0, bytesRead).toString('utf8').split('\n')
    if (start > 0) raw.shift()
    if (start + bytesRead < size) raw.pop()
    return raw.map(parse).filter((line) => line !== undefined)
  } finally {
    await handle.close()
  }
}

const parse = (text: string): Line | undefined => {
  try {
    const line = JSON.parse(text)
    return line && typeof line === 'object' ? line : undefined
  } catch {
    // A line still being written, or not JSON: skipped.
    return undefined
  }
}

/**
 * A conversation's user and assistant lines from its end, read backwards chunk by chunk until
 * `prompts` questions or `max` bytes: most of a long day's file is Claude Code's own records,
 * which are passed over without being parsed. Lines are split as bytes, so a character cut
 * between two chunks stays whole.
 */
async function lastTurns(file: string, size: number, limits: typeof HISTORY): Promise<Line[]> {
  const handle = await open(file, 'r')
  try {
    const found: Line[][] = []
    let prompts = 0
    let end = size
    /** The end of a line whose start is in the chunk before. */
    let carry = Buffer.alloc(0)
    while (end > 0 && size - end < limits.max && prompts < limits.prompts) {
      const start = Math.max(0, end - limits.chunk)
      const chunk = Buffer.alloc(end - start)
      await handle.read(chunk, 0, chunk.length, start)
      end = start
      let data = Buffer.concat([chunk, carry])
      carry = Buffer.alloc(0)
      if (start > 0) {
        const cut = data.indexOf(10)
        // A line longer than the chunk: all of it waits for the chunk before.
        if (cut < 0) {
          carry = data
          continue
        }
        carry = data.subarray(0, cut)
        data = data.subarray(cut + 1)
      }
      const lines = data
        .toString('utf8')
        .split('\n')
        .filter((text) => text.includes('"type":"user"') || text.includes('"type":"assistant"'))
        .map(parse)
        .filter((line) => line !== undefined)
      prompts += lines.filter((line) => promptOf(line)).length
      found.unshift(lines)
    }
    return found.flat()
  } finally {
    await handle.close()
  }
}

/** What the user typed in a line, or undefined for anything else (tool results, Claude Code's own notes and commands, compaction summaries). */
export function promptOf(line: Line): string | undefined {
  if (line.type !== 'user' || line.isMeta || line.isSidechain || line.isCompactSummary || line.isVisibleInTranscriptOnly) return undefined
  const content = (line.message as { content?: unknown } | undefined)?.content
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .filter((b): b is { type: 'text'; text: string } => b?.type === 'text' && typeof b.text === 'string')
            .map((b) => b.text)
            .join('\n')
        : ''
  const trimmed = text.trim()
  // `<command-name>`, `<local-command-stdout>`, `<task-notification>`, `<system-reminder>` …: Claude Code's, not the user's.
  return trimmed && !trimmed.startsWith('<') ? trimmed : undefined
}

const short = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1).trimEnd()}…` : line
}

/** A conversation's title: the one given to it (`/rename`), else Claude Code's own, else what was asked last or first. */
function titleOf(head: Line[], tail: Line[]): string | undefined {
  const all = [...head, ...tail]
  const last = (type: string, key: string) =>
    all
      .filter((l) => l.type === type && typeof l[key] === 'string' && (l[key] as string).trim())
      .map((l) => l[key] as string)
      .pop()
  const title = last('custom-title', 'customTitle') ?? last('ai-title', 'aiTitle') ?? last('summary', 'summary') ?? last('last-prompt', 'lastPrompt')
  const prompt = all.map(promptOf).find(Boolean)
  return title || prompt ? short((title ?? prompt)!) : undefined
}

/**
 * A working directory's Claude Code conversations, newest first — without the ones in `skip`
 * (Mindeck's own sessions: the same files, already in its list) and without any that hold no
 * prompt yet.
 */
export async function listClaudeChats(root: string, cwd: string, skip: ReadonlySet<string>, limit = 30): Promise<ClaudeChat[]> {
  const dir = await folderOf(root, cwd)
  if (!dir) return []
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith('.jsonl') && isChatId(n.slice(0, -6)) && !skip.has(n.slice(0, -6)))
  const files = (
    await Promise.all(
      names.map(async (name) => {
        const info = await stat(join(dir, name)).catch(() => null)
        return info?.isFile() ? { id: name.slice(0, -6), file: join(dir, name), size: info.size, mtime: info.mtime } : null
      })
    )
  )
    .filter((f) => f !== null)
    .sort((a, b) => b.mtime.getTime() - a.mtime.getTime())
  const chats: ClaudeChat[] = []
  for (const f of files) {
    if (chats.length >= limit) break
    const head = await linesAt(f.file, 0, HEAD, f.size).catch(() => [])
    const tail = f.size > HEAD ? await linesAt(f.file, Math.max(HEAD, f.size - TAIL), TAIL, f.size).catch(() => []) : []
    const title = titleOf(head, tail)
    if (title) chats.push({ id: f.id, title, updatedAt: f.mtime.toISOString() })
  }
  return chats
}

/** The file of a working directory's conversation, or undefined if there is none. */
export async function claudeChatFile(root: string, cwd: string, id: string): Promise<string | undefined> {
  if (!isChatId(id)) return undefined
  const dir = await folderOf(root, cwd)
  const file = dir && join(dir, `${id}.jsonl`)
  return file && (await stat(file).catch(() => null))?.isFile() ? file : undefined
}

const output = (content: unknown): string => {
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .map((b) => (b?.type === 'text' && typeof b.text === 'string' ? b.text : ''))
            .filter(Boolean)
            .join('\n')
        : ''
  return text.length > OUTPUT_LIMIT ? `${text.slice(0, OUTPUT_LIMIT)}\n… [${text.length - OUTPUT_LIMIT} more characters]` : text
}

/**
 * The end of a conversation as Mindeck's chat: what the user asked, Claude's answers and its tool
 * calls with their results — its last turns (a long day's file is read from its end).
 */
export async function readClaudeChat(file: string, limits = HISTORY): Promise<ChatMessage[]> {
  const lines = await lastTurns(file, (await stat(file)).size, limits)
  const messages: ChatMessage[] = []
  const tools = new Map<string, ToolCallPart>()
  const at = (line: Line) => (typeof line.timestamp === 'string' ? line.timestamp : new Date(0).toISOString())
  for (const line of lines) {
    if (line.isSidechain || line.isMeta) continue
    const message = line.message as { content?: unknown; model?: unknown } | undefined
    if (line.type === 'user') {
      const prompt = promptOf(line)
      if (prompt) {
        messages.push({ id: randomUUID(), role: 'user', parts: [{ type: 'text', text: prompt }], createdAt: at(line), status: 'done' })
        continue
      }
      for (const block of Array.isArray(message?.content) ? message.content : []) {
        const tool = block?.type === 'tool_result' ? tools.get(block.tool_use_id) : undefined
        if (!tool) continue
        tool.output = output(block.content)
        tool.status = block.is_error ? 'error' : 'done'
      }
    } else if (line.type === 'assistant' && Array.isArray(message?.content)) {
      let turn = messages[messages.length - 1]
      if (turn?.role !== 'assistant') {
        turn = { id: randomUUID(), role: 'assistant', parts: [], createdAt: at(line), status: 'done', ...(typeof message.model === 'string' ? { model: message.model } : {}) }
        messages.push(turn)
      }
      for (const block of message.content) {
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) turn.parts.push({ type: 'text', text: block.text })
        else if (block?.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
          const part: ToolCallPart = { type: 'tool', id: block.id, name: block.name, title: toolTitle(block.name), risk: toolRisk(block.name), input: block.input ?? {}, status: 'done' }
          tools.set(block.id, part)
          turn.parts.push(part)
        }
      }
    }
  }
  // Only thinking, nothing to show: such turns are left out.
  const shown = messages.filter((m) => m.parts.length)
  // The last turns, from a question on — not the end of a turn whose question was not read.
  const from = Math.max(0, shown.length - HISTORY_MESSAGES)
  const start = shown.findIndex((m, i) => i >= from && m.role === 'user')
  return shown.slice(start < 0 ? from : start)
}
