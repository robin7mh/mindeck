import { chmod, mkdir, symlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { tempDir } from './helpers'
import { claudeChatFile, claudeProjectsDir, folderName, isChatId, listClaudeChats, promptOf, readClaudeChat } from '../../../electron/main/services/agents/claudeChats'

const ID = (n: number) => `0000000${n}-aaaa-4bbb-8ccc-${String(n).padStart(12, '0')}`
const jsonl = (...lines: unknown[]) => lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n'
const user = (content: unknown, extra: object = {}) => ({ type: 'user', message: { role: 'user', content }, timestamp: '2026-12-20T10:00:00.000Z', ...extra })
const assistant = (content: unknown, extra: object = {}) => ({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', content }, timestamp: '2026-12-20T10:00:01.000Z', ...extra })

/** Claude Code's folder for `cwd` under a fresh root, with conversations written into it. */
async function setup(cwd = '/Users/me/work/my_app.v2') {
  const root = await tempDir('mindeck-claude-')
  const dir = join(root, folderName(cwd))
  await mkdir(dir, { recursive: true })
  let age = 0
  const write = async (id: string, body: string) => {
    const file = join(dir, `${id}.jsonl`)
    await writeFile(file, body)
    // The first written is the newest.
    const at = new Date(Date.UTC(2026, 11, 20, 12) - 60_000 * age++)
    await utimes(file, at, at)
    return file
  }
  return { root, dir, cwd, write }
}

describe("Claude Code's own conversations", () => {
  it('lives in the config folder: CLAUDE_CONFIG_DIR, else ~/.claude', () => {
    expect(claudeProjectsDir({ CLAUDE_CONFIG_DIR: '/cfg' }, '/home/me')).toBe('/cfg/projects')
    expect(claudeProjectsDir({}, '/home/me')).toBe('/home/me/.claude/projects')
    expect(claudeProjectsDir().endsWith(join('.claude', 'projects')) || !!process.env.CLAUDE_CONFIG_DIR).toBe(true)
  })

  it("names a folder's conversations by its path, every character but letters and digits as a dash", () => {
    expect(folderName('/Users/me/Next-Projects/project_m.v2')).toBe('-Users-me-Next-Projects-project-m-v2')
    expect(isChatId(ID(1))).toBe(true)
    expect(isChatId('../etc/passwd')).toBe(false)
  })

  it('takes what the user typed — not tool results, notes, commands or compaction summaries', () => {
    expect(promptOf(user('  Fix the login  '))).toBe('Fix the login')
    expect(promptOf(user([{ type: 'text', text: 'One' }, { type: 'image', source: {} }, { type: 'text', text: 'Two' }]))).toBe('One\nTwo')
    for (const line of [
      assistant('x'),
      user('x', { isMeta: true }),
      user('x', { isSidechain: true }),
      user('x', { isCompactSummary: true }),
      user('x', { isVisibleInTranscriptOnly: true }),
      user('<command-name>/clear</command-name>'),
      user('   '),
      user([{ type: 'tool_result', tool_use_id: 't', content: 'ok' }]),
      { type: 'user' }
    ])
      expect(promptOf(line)).toBeUndefined()
  })

  it('lists them newest first, titled as Claude Code shows them; without Mindeck’s own and empty ones', async () => {
    const t = await setup()
    await t.write(ID(1), jsonl(user('first question'), { type: 'ai-title', aiTitle: 'Old title' }, { type: 'ai-title', aiTitle: 'Login fix' }, { type: 'custom-title', customTitle: 'My rename' }))
    await t.write(ID(2), jsonl(user('asked'), { type: 'ai-title', aiTitle: 'Claude’s title' }, { type: 'ai-title', aiTitle: '  ' }))
    await t.write(ID(3), jsonl({ type: 'summary', summary: 'An older summary' }, user('q')))
    await t.write(ID(4), jsonl({ type: 'last-prompt', lastPrompt: 'what came last' }))
    await t.write(ID(5), jsonl('not json', 5, null, user(`A very long first question ${'x'.repeat(100)}`)))
    await t.write(ID(6), jsonl({ type: 'permission-mode', permissionMode: 'auto' })) // nothing asked yet
    await t.write(ID(7), jsonl(user('a Mindeck session')))
    await writeFile(join(t.dir, 'notes.txt'), 'x')
    await writeFile(join(t.dir, 'not-an-id.jsonl'), jsonl(user('x')))
    await mkdir(join(t.dir, `${ID(8)}.jsonl`)) // a folder by that name
    await symlink(join(t.dir, 'gone'), join(t.dir, `${ID(9)}.jsonl`)) // a dangling link
    const chats = await listClaudeChats(t.root, t.cwd, new Set([ID(7)]))
    expect(chats.map((c) => [c.id, c.title])).toEqual([
      [ID(1), 'My rename'],
      [ID(2), 'Claude’s title'],
      [ID(3), 'An older summary'],
      [ID(4), 'what came last'],
      [ID(5), `A very long first question ${'x'.repeat(52)}…`]
    ])
    expect(chats[0].updatedAt).toBe('2026-12-20T12:00:00.000Z')
    expect(await listClaudeChats(t.root, t.cwd, new Set(), 2)).toHaveLength(2)
  })

  it('reads only the head and the tail of a long one, skipping the lines cut in two', async () => {
    const t = await setup()
    const filler = { type: 'progress', data: 'x'.repeat(1000) }
    await t.write(ID(1), jsonl(user('the first question'), ...Array(400).fill(filler), { type: 'ai-title', aiTitle: 'At the end' }))
    await t.write(ID(2), jsonl(user('only a question'), ...Array(400).fill(filler)))
    expect((await listClaudeChats(t.root, t.cwd, new Set())).map((c) => c.title)).toEqual(['At the end', 'only a question'])
  })

  it('passes over a file it cannot read', async () => {
    if (process.getuid?.() === 0) return // root reads anything
    const t = await setup()
    const big = await t.write(ID(1), jsonl(user('secret'), ...Array(100).fill({ type: 'progress', data: 'x'.repeat(1000) })))
    await chmod(big, 0o000)
    expect(await listClaudeChats(t.root, t.cwd, new Set())).toEqual([])
    await chmod(big, 0o600)
  })

  it('has none for a folder Claude Code never ran in, or a root that is missing or not a folder', async () => {
    const t = await setup()
    expect(await listClaudeChats(t.root, '/somewhere/else', new Set())).toEqual([])
    expect(await listClaudeChats(join(t.root, 'missing'), t.cwd, new Set())).toEqual([])
    await writeFile(join(t.root, folderName('/a/file')), 'x')
    expect(await listClaudeChats(t.root, '/a/file', new Set())).toEqual([])
  })

  it('finds the folder of a long path by its start (Claude Code cuts it and adds a hash)', async () => {
    const root = await tempDir('mindeck-claude-')
    const cwd = `/Users/me/${'deep/'.repeat(50)}app`
    const dir = join(root, `${folderName(cwd).slice(0, 200)}-1a2b3c`)
    await mkdir(dir)
    await writeFile(join(dir, `${ID(1)}.jsonl`), jsonl(user('deep down')))
    expect((await listClaudeChats(root, cwd, new Set())).map((c) => c.title)).toEqual(['deep down'])
    expect(await claudeChatFile(root, cwd, ID(1))).toBe(join(dir, `${ID(1)}.jsonl`))
    expect(await listClaudeChats(root, `/Users/other/${'deep/'.repeat(50)}app`, new Set())).toEqual([])
  })

  it('names the file of one, if it is there', async () => {
    const t = await setup()
    const file = await t.write(ID(1), jsonl(user('x')))
    await mkdir(join(t.dir, `${ID(2)}.jsonl`))
    expect(await claudeChatFile(t.root, t.cwd, ID(1))).toBe(file)
    expect(await claudeChatFile(t.root, t.cwd, ID(2))).toBeUndefined()
    expect(await claudeChatFile(t.root, t.cwd, ID(3))).toBeUndefined()
    expect(await claudeChatFile(t.root, t.cwd, '../../x')).toBeUndefined()
    expect(await claudeChatFile(t.root, '/elsewhere', ID(1))).toBeUndefined()
  })
})

describe('a Claude Code conversation as a Mindeck chat', () => {
  it('has the questions, the answers and the tool calls with their results', async () => {
    const t = await setup()
    const long = 'y'.repeat(5000)
    const file = await t.write(
      ID(1),
      jsonl(
        { type: 'ai-title', aiTitle: 'T' },
        user('<command-name>/model</command-name>'),
        user('Fix the login'),
        assistant([{ type: 'thinking', thinking: '…' }]),
        assistant([{ type: 'text', text: 'Looking.' }]),
        assistant([{ type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'a.ts' } }]),
        user([{ type: 'tool_result', tool_use_id: 'tu1', content: 'export const a = 1' }]),
        assistant([{ type: 'tool_use', id: 'tu2', name: 'Bash' }, { type: 'tool_use', name: 'NoId' }, { type: 'text', text: '  ' }]),
        user([{ type: 'tool_result', tool_use_id: 'tu2', content: [{ type: 'text', text: 'boom' }, { type: 'image' }], is_error: true }, { type: 'text', text: '<system-reminder>x</system-reminder>' }]),
        user([{ type: 'tool_result', tool_use_id: 'unknown', content: 'x' }]),
        assistant([{ type: 'tool_use', id: 'tu3', name: 'Grep', input: {} }]),
        user([{ type: 'tool_result', tool_use_id: 'tu3', content: long }]),
        assistant([{ type: 'tool_use', id: 'tu4', name: 'Glob', input: {} }]),
        user([{ type: 'tool_result', tool_use_id: 'tu4' }]),
        assistant('not blocks'),
        assistant([{ type: 'text', text: 'Fixed.' }], { isSidechain: true }),
        { type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } },
        user('Thanks', { isMeta: true }),
        user('Thanks!')
      )
    )
    const chat = await readClaudeChat(file)
    expect(chat.map((m) => [m.role, m.parts.map((p) => (p.type === 'text' ? p.text : `${p.name}:${p.status}`))])).toEqual([
      ['user', ['Fix the login']],
      ['assistant', ['Looking.', 'Read:done', 'Bash:error', 'Grep:done', 'Glob:done', 'Done.']],
      ['user', ['Thanks!']]
    ])
    const [ask, turn] = chat
    expect(ask).toMatchObject({ createdAt: '2026-12-20T10:00:00.000Z', status: 'done' })
    expect(turn).toMatchObject({ model: 'claude-opus-5-5', status: 'done' })
    const tools = turn.parts.filter((p) => p.type === 'tool')
    expect(tools[0]).toMatchObject({ id: 'tu1', title: 'Read file', risk: 'read', input: { file_path: 'a.ts' }, output: 'export const a = 1' })
    expect(tools[1]).toMatchObject({ id: 'tu2', input: {}, output: 'boom', risk: 'execute' })
    expect(tools[2].output).toMatch(/^y{4000}\n… \[1000 more characters\]$/)
    expect(tools[3].output).toBe('')
  })

  it('a turn without a time or a model keeps the start of time and no model', async () => {
    const t = await setup()
    const file = await t.write(ID(1), jsonl({ type: 'assistant', message: { content: [{ type: 'text', text: 'Hi' }] } }))
    const [turn] = await readClaudeChat(file)
    expect(turn.createdAt).toBe(new Date(0).toISOString())
    expect(turn).not.toHaveProperty('model')
  })

  it('takes the last turns of a long one, from a question on', async () => {
    const t = await setup()
    const turns = Array.from({ length: 100 }, (_, i) => [user(`q${i}`), assistant([{ type: 'text', text: `a${i}` }])]).flat()
    const chat = await readClaudeChat(await t.write(ID(1), jsonl(...turns)))
    expect(chat).toHaveLength(120)
    expect(chat[0].parts[0]).toEqual({ type: 'text', text: 'q40' })
    // An answer first in the last 120: it starts at the question after it.
    const odd = await readClaudeChat(await t.write(ID(2), jsonl(...turns, user('one more'))))
    expect(odd).toHaveLength(119)
    expect(odd[0].parts[0]).toEqual({ type: 'text', text: 'q41' })
  })

  it('reads it from the end in chunks: a character cut between two stays whole, a line longer than a chunk too', async () => {
    const t = await setup()
    const file = await t.write(
      ID(1),
      jsonl(
        user('Grüße zuerst'),
        { type: 'api-request-blob', data: 'x'.repeat(500) },
        assistant([{ type: 'text', text: `Schön ${'ä'.repeat(300)} — 🚀` }]),
        user('Und weiter?'),
        assistant([{ type: 'text', text: 'Gern.' }])
      )
    )
    const whole = await readClaudeChat(file)
    for (const chunk of [7, 64, 1000, 1 << 20]) expect(await readClaudeChat(file, { chunk, prompts: 60, max: 1 << 20 })).toEqual(whole.map((m) => ({ ...m, id: expect.any(String) })))
    expect(whole.map((m) => m.parts[0])).toEqual([
      { type: 'text', text: 'Grüße zuerst' },
      { type: 'text', text: `Schön ${'ä'.repeat(300)} — 🚀` },
      { type: 'text', text: 'Und weiter?' },
      { type: 'text', text: 'Gern.' }
    ])
  })

  it('stops once it has enough questions, or read as much as it may — from a question on', async () => {
    const t = await setup()
    const file = await t.write(ID(1), jsonl(...Array.from({ length: 10 }, (_, i) => [user(`q${i}`), assistant([{ type: 'text', text: `a${i}` }])]).flat()))
    const few = await readClaudeChat(file, { chunk: 40, prompts: 2, max: 1 << 20 })
    expect(few.map((m) => (m.parts[0] as { text: string }).text)).toEqual(['q8', 'a8', 'q9', 'a9'])
    // Its first answer has no question read: it starts at the next one.
    const little = await readClaudeChat(file, { chunk: 150, prompts: 60, max: 300 })
    expect((little[0].parts[0] as { text: string }).text).toBe('q9')
  })

})
