import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ApprovalDecision, ChatMessage, MessageAttachment, PermissionRequest } from '@shared/types/ai'
import {
  ClientSideConnection,
  PROTOCOL_VERSION,
  type ContentBlock,
  type PromptCapabilities,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionUpdate,
  type ToolKind
} from '@agentclientprotocol/sdk'
import type {
  AgentAvailability,
  AgentInput,
  AgentKind,
  AgentSession,
  AgentSessionDetail,
  ClaudeChat,
  CreateSessionRequest,
  FileChange,
  FileDiff,
  SessionBranch,
  SessionConfigure
} from '@shared/types/agents'
import type { PushNotice } from '@shared/types/cloud'
import type { IpcEvents } from '@shared/ipc/contract'
import type { TerminalInfo } from '@shared/types/terminal'
import type { EventBus } from '../events/EventBus'
import type { GitBaseline, GitService } from '../git/GitService'
import type { LocalAgentServer } from './LocalAgentServer'
import type { McpSessionContext } from './mcp'
import { confine } from '../../lib/confine'
import { writeAtomic } from '../../lib/writeAtomic'
import { readJson, readJsonFile } from '../../lib/jsonFile'
import { CLAUDE_MODELS, CLAUDE_MODES } from '@shared/types/claude'
import { CLAUDE_COMMANDS, claudeArgs, claudeEnv, hookSettings, mcpConfig } from './claudeLaunch'
import { claudeChatFile, claudeProjectsDir, listClaudeChats, readClaudeChat } from './claudeChats'
import { detectAgents, loginShellProbe, type Probe } from './detect'
import { applyHook, approvalRisk, conversationOnly, landings, staysInside, toolPaths, toolOf, toolSummary, toolTitle, type Applied, type HookEvent } from './transcript'
import { journalBody, journalTitle } from './journal'
import { markPlan, PLAN_TOOL } from './planTool'
import {
  ACP_AGENTS,
  acpApprovalRisk,
  acpCommands,
  acpStaysInside,
  applyAcpUpdate,
  findAcpTool,
  grantKey,
  KIND_TITLES,
  openTurn,
  pickOption,
  sessionControls,
  type AcpControls,
  type AcpKind,
  type AcpProcess,
  type SessionSetup
} from './acp'
import { acpPrompt, attachments, checkInput, claudePrompt, resolveRefs, saveImages } from './input'
import { shellCommand, shellEnv, shellQuote } from '../terminal/TerminalService'

const AGENT_NAMES: Record<AgentKind, string> = { 'claude-code': 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' }
/** Left out of an isolated session's diff: the link to the project's dependencies. */
const LINKED = ['node_modules']
const JOURNAL_DELAY_MS = 1500
/** Streamed text comes a chunk per token: it reaches the clients at most this often (each push carries the whole message)… */
const STREAM_PUSH_MS = 50
/** …and the disk at most this often (each save the whole transcript) — all of it on the main thread. */
const STREAM_SAVE_MS = 1000
const MAX_NOTES = 30

function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

interface Record_ {
  session: AgentSession
  baseline: GitBaseline | null
  projectPath: string
}

/** An ACP agent's connection (Codex, Gemini): no PTY — JSON-RPC over its stdio. */
interface AcpLink {
  conn: ClientSideConnection
  proc: AcpProcess
  /** The agent's session id once the handshake is done. */
  ready: Promise<string>
  /** Ends pending approvals when the agent goes away. */
  abort: AbortController
  /** What the agent takes in a prompt (images, embedded context) — known after the handshake. */
  caps: PromptCapabilities
  /** How its model and mode are switched. */
  controls: AcpControls
  /** Its session setup (models, modes), applied once the handshake is through. */
  setup?: SessionSetup
  /** Each tool call's kind: a permission request may leave it out. */
  kinds: Map<string, ToolKind>
}

interface Live extends Record_ {
  messages: ChatMessage[]
  journalTimer?: NodeJS.Timeout
  acp?: AcpLink
  /** A plain shell in the session's folder (ACP agents have no terminal of their own). */
  shellId?: string
  /** Counts the agent's starts: only the current process's exit ends the session — not a late one from before a resume. */
  run?: number
  /** The next batch of streamed text on its way to the clients… */
  streamPush?: NodeJS.Timeout
  /** …and to the disk. */
  streamSave?: NodeJS.Timeout
}

export interface AgentSessionDeps {
  /** ~/Mindeck/data/agents — session list + one transcript file per session. */
  dir: string
  /** ~/Mindeck/worktrees — isolated sessions' working folders. */
  worktreesDir: string
  /** ~/Mindeck/chats — the working folders of sessions without a project, an empty one each. */
  chatsDir: string
  terminal: {
    spawnProgram(req: {
      title: string
      cwd: string
      command: { file: string; args: string[] }
      env?: Record<string, string>
      projectId?: string
      cols?: number
      rows?: number
      onExit?: (exitCode: number) => void
    }): Promise<TerminalInfo>
    write(id: string, data: string): void
    kill(id: string): void
  }
  git: GitService
  server: Pick<LocalAgentServer, 'register' | 'unregister' | 'url'>
  permissions: {
    ask(input: Omit<PermissionRequest, 'id' | 'createdAt'>, signal: AbortSignal): { id: string; decision: Promise<ApprovalDecision> }
    isGranted(agentId: string, toolName: string, projectId?: string): Promise<boolean>
  }
  events: Pick<EventBus, 'emit'>
  projects: (id: string) => { name: string; path: string } | undefined
  publish: <K extends keyof IpcEvents>(channel: K, payload: IpcEvents[K]) => void
  mcp: (ctx: McpSessionContext, message: unknown) => Promise<unknown>
  /** Writes (or rewrites) a vault note; resolves to its path, or undefined without a vault. */
  journal: (folder: string, title: string, path: string | undefined, body: string) => Promise<string | undefined>
  /** Desktop notification when the agent needs the user (the host decides if the window is focused). */
  notify?: (title: string, body: string, sessionId: string) => void
  probe?: Probe
  /** Starts an ACP agent process (`spawnAcp`; tests use an in-process agent). */
  spawnAcp: (command: { file: string; args: string[] }, cwd: string, env: Record<string, string>) => AcpProcess
  /** The Claude Code binary (default `claude` from the user's PATH; tests point it at a stand-in). */
  claudeBin?: string
  /** Where Claude Code keeps its own conversations (default `claudeProjectsDir()`: ~/.claude/projects). */
  claudeChats?: string
  /** Opens a folder in VS Code (desktop only). */
  openFolder?: (path: string) => Promise<void>
  /** A push to the user's phone (Mindeck Cloud; the host decides if it goes out). */
  push?: (notice: PushNotice) => void
  /** The memory vault's folder, for `@` references to notes. */
  vaultRoot?: () => Promise<string | undefined>
  /** Where Claude Code sessions keep pasted images (default: the system's temp folder). */
  tempDir?: string
}

const MAX_TITLE = 80
/** What a desktop notification says when the agent needs the user. */
const ATTENTION = { approval: 'Waiting for your approval', waiting: 'Waiting for your answer', done: 'Done — your turn', error: 'Stopped with an error' }
/** What a Claude Code session offers in the composer: models, permission modes, commands, images (as files). */
const CLAUDE_EXTRAS = { models: CLAUDE_MODELS, modes: CLAUDE_MODES, commands: CLAUDE_COMMANDS, images: true }
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'
/** The session's project for grants, events and scopes — none (undefined) for a session without one ('' in the session). */
const scopeOf = (session: AgentSession): string | undefined => session.projectId || undefined
/** " · <project>" for a push — nothing without one. */
const where = (session: AgentSession) => (session.projectName ? ` · ${session.projectName}` : '')

/**
 * The agent cockpit's core: runs Claude Code (the user's own, unmodified CLI,
 * on their own plan) per session in a PTY, and turns its hooks into a chat
 * with tool cards, approvals through Mindeck's permission gate, a plan, the
 * changes since the session started, and a journal in the vault.
 */
export class AgentSessionService {
  private readonly live = new Map<string, Live>()
  private writes = Promise.resolve()
  private disposed = false

  /** Runs the user's own CLIs (`gh`) like their terminal would. */
  private readonly probe: Probe

  constructor(private readonly deps: AgentSessionDeps) {
    this.probe = deps.probe ?? loginShellProbe
  }

  /** Sessions from earlier runs: their processes are gone — they can be resumed. */
  async init(): Promise<void> {
    await mkdir(this.deps.dir, { recursive: true })
    // Launch files of an earlier run hold tokens that died with it.
    await rm(join(this.deps.dir, 'launch'), { recursive: true, force: true })
    // An unreadable list starts empty (it is set aside; the transcripts stay on disk).
    const list = await readJson<{ sessions?: Record_[] }>(join(this.deps.dir, 'sessions.json'))
    const records = (Array.isArray(list?.sessions) ? list.sessions : []).filter((r) => typeof r?.session?.id === 'string')
    const repos = new Map<string, Promise<string | undefined>>()
    for (const r of records) {
      const messages = await this.transcript(r.session.id)
      const wasRunning = r.session.status !== 'ended' && r.session.status !== 'error'
      if (!repos.has(r.projectPath)) repos.set(r.projectPath, this.deps.git.webUrl(r.projectPath))
      const session: AgentSession = {
        ...r.session,
        // Sessions from before titles defaulted to the agent's name.
        title: r.session.title === 'New chat' ? AGENT_NAMES[r.session.kind] : r.session.title,
        repoUrl: r.session.repoUrl ?? (await repos.get(r.projectPath)),
        ...(r.session.kind === 'claude-code' ? CLAUDE_EXTRAS : {}),
        live: false,
        terminalId: undefined,
        status: wasRunning ? 'ended' : r.session.status
      }
      this.live.set(session.id, { ...r, session, messages })
    }
  }

  detect(): Promise<AgentAvailability[]> {
    return detectAgents(this.deps.probe, this.deps.claudeBin)
  }

  list(): AgentSession[] {
    return [...this.live.values()].map((l) => l.session).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  /** The project a session works in (undefined: no such session). */
  projectOf(id: string): string | undefined {
    const session = this.live.get(id)?.session
    return session && scopeOf(session)
  }

  /** The folder a session works in (a worktree when isolated; undefined: no such session). */
  folderOf(id: string): string | undefined {
    return this.live.get(id)?.session.cwd
  }

  get(id: string): AgentSessionDetail {
    const l = this.require(id)
    return { ...l.session, messages: l.messages }
  }

  /**
   * Claude Code's own conversations in a project's folder (started with `claude` in a terminal),
   * newest first — Mindeck's sessions there are in its list already.
   */
  async claudeChats(projectId: string): Promise<ClaudeChat[]> {
    const project = this.deps.projects(projectId)
    if (!project) throw coded('not-found', 'Project not found')
    return listClaudeChats(this.chatsRoot(), project.path, new Set(this.live.keys()))
  }

  private chatsRoot(): string {
    return this.deps.claudeChats ?? claudeProjectsDir()
  }

  async create(req: CreateSessionRequest): Promise<AgentSession> {
    const project = req.projectId ? this.deps.projects(req.projectId) : undefined
    if (req.projectId && !project) throw coded('not-found', 'Project not found')
    if (req.isolated && !project) throw coded('bad-input', 'An own working folder needs a project')
    if (req.kind === 'claude-code') {
      if (req.model && !CLAUDE_MODELS.some((m) => m.id === req.model)) throw coded('bad-input', `Unknown model: ${req.model}`)
      if (req.mode && !CLAUDE_MODES.some((m) => m.id === req.mode)) throw coded('bad-input', `Unknown mode: ${req.mode}`)
    }
    // Taking up a Claude Code conversation: in its own folder (the project's — a worktree has none of them), under its id.
    let history: ChatMessage[] = []
    if (req.resume !== undefined) {
      if (req.kind !== 'claude-code') throw coded('bad-input', 'Only Claude Code conversations can be taken up')
      if (!project || req.isolated) throw coded('bad-input', "A Claude Code conversation is taken up in its project's folder")
      if (this.live.has(req.resume)) return this.resume(req.resume)
      const file = await claudeChatFile(this.chatsRoot(), project.path, req.resume)
      if (!file) throw coded('not-found', 'No such Claude Code conversation in this project')
      history = await readClaudeChat(file)
    }
    const id = req.resume ?? randomUUID()
    const title = req.title?.trim().slice(0, MAX_TITLE) || AGENT_NAMES[req.kind]

    // Without a project: an empty folder of its own to work in (~/Mindeck/chats) — not the user's home.
    let cwd = project ? project.path : join(this.deps.chatsDir, `${new Date().toISOString().slice(0, 10)}-${id.slice(0, 8)}`)
    if (!project) await mkdir(cwd, { recursive: true })
    let worktree: string | undefined
    let branch: string | undefined
    if (req.isolated && project) {
      if (!(await this.deps.git.isRepo(project.path))) throw coded('not-a-repo', 'An own working folder needs a git repository')
      worktree = join(this.deps.worktreesDir, `${slug(project.name)}-${id.slice(0, 8)}`)
      branch = `mindeck/${id.slice(0, 8)}`
      await mkdir(this.deps.worktreesDir, { recursive: true })
      await this.deps.git.addWorktree(project.path, worktree, branch)
      // Dependencies: a link to the project's, not a second install.
      const modules = join(project.path, 'node_modules')
      if (existsSync(modules)) await symlink(modules, join(worktree, 'node_modules'), 'dir').catch(() => {})
      cwd = worktree
    }

    const now = new Date().toISOString()
    const session: AgentSession = {
      id,
      kind: req.kind,
      projectId: req.projectId ?? '',
      projectName: project?.name ?? '',
      title,
      cwd,
      isolated: !!req.isolated,
      worktree,
      branch,
      repoUrl: project ? await this.deps.git.webUrl(project.path) : undefined,
      status: 'starting',
      live: false,
      plan: [],
      notes: [],
      // ACP agents: a wish, taken when the agent offers it.
      ...(req.model ? { model: req.model } : {}),
      ...(req.mode ? { mode: req.mode } : {}),
      ...(req.kind === 'claude-code' ? CLAUDE_EXTRAS : {}),
      createdAt: now,
      updatedAt: now
    }
    const l: Live = { session, baseline: await this.deps.git.baseline(cwd), projectPath: project?.path ?? cwd, messages: history }
    this.live.set(id, l)
    if (req.resume !== undefined) await this.launch(l, { resume: true })
    else if (req.kind === 'claude-code') await this.launch(l, { prompt: req.prompt })
    else this.launchAcp(l, req.prompt)
    this.deps.events.emit('session.started', {
      actor: { kind: 'agent', id: req.kind },
      projectId: scopeOf(session),
      conversationId: id,
      payload: { title, agent: AGENT_NAMES[req.kind], isolated: session.isolated }
    })
    return l.session
  }

  /**
   * Send a message with what the user referenced and pasted: ACP agents get a
   * prompt of content blocks; Claude Code gets it typed, with `@` mentions
   * (images saved as files first) — several lines as a paste, then Enter.
   */
  async send(id: string, text: string, extra: Omit<AgentInput, 'text'> = {}): Promise<void> {
    const l = this.require(id)
    const images = extra.images ?? []
    checkInput(extra.refs ?? [], images)
    if (!text.trim() && !extra.refs?.length && !images.length) throw coded('bad-input', 'An empty message')
    const again = !!extra.resume && !l.session.live
    if (again && l.session.kind !== 'claude-code') await this.resume(id)
    const acp = l.session.live ? l.acp : undefined
    if (!acp && !again) this.running(id)
    const refs = await resolveRefs(extra.refs ?? [], l.session.cwd, this.deps.vaultRoot ?? (async () => undefined))
    if (acp) {
      await acp.ready
      const prompt = await acpPrompt(text, refs, images, acp.caps)
      return void this.acpSend(l, acp, text, prompt, attachments(refs, images))
    }
    const line = claudePrompt(text, refs, await saveImages(this.imageDir(id), images))
    if (again) await this.resume(id, line)
    else this.type(l, line)
  }

  /** Types into Claude Code's prompt: several lines as a paste, then Enter (separately, so the TUI sees the paste end first). */
  private type(l: Live, text: string): void {
    const terminalId = this.running(l.session.id)
    this.deps.terminal.write(terminalId, text.includes('\n') ? `\x1b[200~${text}\x1b[201~` : text)
    setTimeout(() => {
      if (this.live.get(l.session.id)?.session.terminalId === terminalId) this.deps.terminal.write(terminalId, '\r')
    }, 60)
  }

  /**
   * Switch the model or mode. ACP agents switch right away (a config option,
   * or their mode/model method); Claude Code gets `/model` typed, its
   * permission mode applies from its next start. Not running: kept for the next start.
   */
  async configure(id: string, patch: SessionConfigure): Promise<AgentSession> {
    const l = this.require(id)
    for (const key of ['model', 'mode'] as const) {
      const value = patch[key]
      if (value === undefined || value === l.session[key]) continue
      const options = key === 'model' ? l.session.models : l.session.modes
      if (options && !options.some((o) => o.id === value)) throw coded('bad-input', `Unknown ${key}: ${value}`)
      const acp = l.session.live ? l.acp : undefined
      if (acp) await this.acpControl(l, acp, key, value)
      else {
        if (key === 'model' && l.session.kind === 'claude-code' && l.session.live) this.type(l, `/model ${value}`)
        this.update(l, { [key]: value })
      }
    }
    return l.session
  }

  /** The agent stops what it is doing and waits (Esc for Claude Code, session/cancel for ACP). */
  interrupt(id: string): void {
    const acp = this.require(id).acp
    if (acp) return void acp.ready.then((sessionId) => acp.conn.cancel({ sessionId })).catch(() => {})
    this.deps.terminal.write(this.running(id), '\x1b')
  }

  stop(id: string): void {
    const l = this.require(id)
    if (l.acp) l.acp.proc.kill()
    else if (l.session.terminalId) this.deps.terminal.kill(l.session.terminalId)
    if (l.shellId) this.deps.terminal.kill(l.shellId)
    l.shellId = undefined
  }

  /** The user names the session (its journal heading follows; Claude Code gets it on resume). */
  rename(id: string, title: string): AgentSession {
    const l = this.require(id)
    const next = title.trim().slice(0, MAX_TITLE)
    if (!next) throw coded('bad-input', 'A session needs a name')
    this.update(l, { title: next })
    if (l.session.journal) this.scheduleJournal(l, 0)
    return l.session
  }

  /** A plain shell in the session's folder — one per session, started on first ask. */
  async shell(id: string): Promise<{ terminalId: string }> {
    const l = this.require(id)
    if (l.shellId) return { terminalId: l.shellId }
    const info = await this.deps.terminal.spawnProgram({
      title: l.session.title,
      cwd: l.session.cwd,
      command: shellCommand(),
      projectId: scopeOf(l.session),
      onExit: () => {
        if (l.shellId === info.id) l.shellId = undefined
      }
    })
    l.shellId = info.id
    return { terminalId: info.id }
  }

  /** The session's folder in VS Code — its own worktree, if it has one. */
  async openInEditor(id: string): Promise<void> {
    const { session } = this.require(id)
    if (!this.deps.openFolder) throw coded('desktop-only', 'Opening VS Code works in the desktop app')
    await this.deps.openFolder(session.cwd)
  }

  /** Start the agent again in the same folder (Claude Code continues its transcript). */
  async resume(id: string, prompt?: string): Promise<AgentSession> {
    const l = this.require(id)
    if (l.session.live) return l.session
    if (!existsSync(l.session.cwd)) throw coded('not-found', 'The working folder is gone')
    if (l.session.kind === 'claude-code') await this.launch(l, { resume: true, prompt })
    else this.launchAcp(l)
    return l.session
  }

  /** Delete the session (its worktree too — the UI asks first). */
  async remove(id: string): Promise<void> {
    const l = this.require(id)
    this.stop(id)
    this.deps.server.unregister(id)
    clearTimeout(l.journalTimer)
    clearTimeout(l.streamPush)
    clearTimeout(l.streamSave)
    if (l.session.worktree && l.session.branch) await this.deps.git.removeWorktree(l.projectPath, l.session.worktree, l.session.branch).catch(() => {})
    await rm(this.imageDir(id), { recursive: true, force: true })
    await rm(this.launchDir(id), { recursive: true, force: true })
    this.live.delete(id)
    // In the write queue: a save still in flight must not bring the file back.
    // Never rejects: a rejected queue would skip every later save.
    this.writes = this.writes.then(() => rm(this.file(id), { force: true })).catch(() => {})
    await this.persist()
    this.deps.publish('agents:changed', { removed: id })
  }

  async changes(id: string): Promise<FileChange[]> {
    const l = this.require(id)
    if (!l.baseline || !existsSync(l.session.cwd)) return []
    return this.deps.git.changes(l.session.cwd, l.baseline, l.session.worktree ? LINKED : [])
  }

  /**
   * An own working folder's branch: pushed? its pull request? merged into the
   * default branch? — so a merged PR shows as merged, not as changes to take over.
   */
  async branch(id: string): Promise<SessionBranch | null> {
    const l = this.require(id)
    const { worktree, repoUrl } = l.session
    if (!worktree || !existsSync(worktree)) return null
    // An own working folder always has its branch and its starting point.
    const branch = l.session.branch!
    const [pushed, pr, uncommitted] = await Promise.all([
      this.deps.git.pushed(worktree, branch),
      this.pullRequest(repoUrl, branch),
      this.deps.git.uncommitted(worktree, LINKED)
    ])
    const merged = pr ? pr.state === 'merged' : await this.deps.git.landed(worktree, branch, l.baseline!.base)
    return { pushed, ...(pr ? { pr } : {}), merged, uncommitted }
  }

  /** The branch's pull request on GitHub, through the user's own `gh` (absent without it). */
  private async pullRequest(repoUrl: string | undefined, branch: string): Promise<SessionBranch['pr']> {
    const repo = /^https:\/\/github\.com\/([^/]+\/[^/]+)$/.exec(repoUrl ?? '')?.[1]
    if (!repo) return undefined
    try {
      const line = `gh pr list --repo ${shellQuote(repo)} --head ${shellQuote(branch)} --state all --json number,url,state --limit 1`
      const [pr] = JSON.parse(await this.probe(line)) as { number: number; url: string; state: string }[]
      return pr && { number: pr.number, url: pr.url, state: pr.state.toLowerCase() as NonNullable<SessionBranch['pr']>['state'] }
    } catch {
      return undefined
    }
  }

  async diff(id: string, path: string): Promise<FileDiff> {
    const l = this.require(id)
    const abs = await confine(l.session.cwd, path)
    return {
      path,
      original: l.baseline ? await this.deps.git.fileAt(l.session.cwd, l.baseline.base, path) : '',
      modified: await readFile(abs, 'utf8').catch(() => '')
    }
  }

  /** Isolated sessions: bring the changes into the project, then drop the worktree. */
  async accept(id: string): Promise<{ files: number }> {
    const l = this.isolated(id)
    this.stop(id)
    const files = await this.deps.git.applyTo(l.projectPath, l.session.worktree!, l.baseline!.base, LINKED)
    await this.dropWorktree(l)
    return { files }
  }

  /** Isolated sessions: throw the worktree and its branch away. */
  async discard(id: string): Promise<void> {
    const l = this.isolated(id)
    this.stop(id)
    await this.dropWorktree(l)
  }

  /** A hook from the session's Claude Code (via LocalAgentServer). */
  async handleHook(id: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    const l = this.live.get(id)
    if (!l || typeof body !== 'object' || body === null) return undefined
    const e = body as HookEvent
    if (e.hook_event_name === 'PermissionRequest') return this.approve(l, e, signal)
    const applied = applyHook(this.state(l), e)
    this.applied(l, applied)
    // The plan approved, Claude Code left plan mode (for the mode it says): the session shows that one.
    const mode = e.permission_mode
    if (e.hook_event_name === 'PostToolUse' && e.tool_name === 'ExitPlanMode' && mode !== l.session.mode && CLAUDE_MODES.some((m) => m.id === mode)) this.update(l, { mode })
    if (e.hook_event_name === 'SessionEnd' && !conversationOnly(e)) this.deps.server.unregister(id)
    return applied.reply
  }

  /**
   * An MCP message from the session's agent: Mindeck's memory, scoped to its
   * project — and for Claude Code also `plan_update`, its progress on the plan.
   */
  async handleMcp(id: string, body: unknown): Promise<unknown> {
    const l = this.require(id)
    const msg = (typeof body === 'object' && body !== null ? body : {}) as { jsonrpc?: unknown; id?: string | number | null; method?: unknown; params?: { name?: unknown; arguments?: unknown } }
    const ours = l.session.kind === 'claude-code' && msg.jsonrpc === '2.0' && msg.id !== undefined
    if (ours && msg.method === 'tools/call' && msg.params?.name === PLAN_TOOL.name) {
      return { jsonrpc: '2.0', id: msg.id, result: this.markPlan(l, (msg.params.arguments ?? {}) as Record<string, unknown>) }
    }
    const answer = (await this.deps.mcp(
      {
        sessionId: id,
        agentId: l.session.kind,
        projectId: scopeOf(l.session),
        agent: AGENT_NAMES[l.session.kind],
        cwd: l.session.cwd,
        onCall: (tool, input) => this.usedNote(l, tool, input)
      },
      body
    )) as { result?: { tools?: unknown[] } } | undefined
    if (ours && msg.method === 'tools/list') answer?.result?.tools?.push(PLAN_TOOL)
    return answer
  }

  /** `plan_update`: the steps it names, done or being worked on — the plan is being carried out. */
  private markPlan(l: Live, args: Record<string, unknown>) {
    const marked = markPlan(l.session.plan, args)
    if ('error' in marked) return { content: [{ type: 'text', text: marked.error }], isError: true }
    this.update(l, { plan: marked.plan, planStatus: 'active' })
    return { content: [{ type: 'text', text: marked.text }] }
  }

  /** App quit: stop every agent (their sessions can be resumed next time). */
  async dispose(): Promise<void> {
    this.disposed = true
    for (const l of this.live.values()) {
      if (l.acp) l.acp.proc.kill()
      else if (l.session.terminalId) this.deps.terminal.kill(l.session.terminalId)
      if (l.shellId) this.deps.terminal.kill(l.shellId)
      clearTimeout(l.journalTimer)
      clearTimeout(l.streamPush)
      if (l.streamSave) void this.persist(l)
      clearTimeout(l.streamSave)
    }
    await this.writes
  }

  // --- internals ---

  private async launch(l: Live, opts: { prompt?: string; resume?: boolean }): Promise<void> {
    const { session } = l
    const run = (l.run = (l.run ?? 0) + 1)
    const token = this.deps.server.register(session.id)
    const hookUrl = this.deps.server.url('hooks', session.id)
    try {
      const files = await this.launchFiles(session.id, run, hookUrl, token)
      const info = await this.deps.terminal.spawnProgram({
        title: session.title,
        cwd: session.cwd,
        command: {
          file: this.deps.claudeBin ?? 'claude',
          args: claudeArgs({
            sessionId: session.id,
            title: session.title,
            ...files,
            resume: opts.resume,
            prompt: opts.prompt,
            model: session.model,
            mode: session.mode
          })
        },
        env: claudeEnv(hookUrl, token),
        projectId: scopeOf(session),
        cols: 120,
        rows: 36,
        onExit: (code) => {
          // The token in them is dead now: so are this run's files.
          void rm(this.launchDir(session.id, run), { recursive: true, force: true }).catch(() => {})
          if (l.run === run) this.exited(session.id, code)
        }
      })
      this.update(l, { terminalId: info.id, live: true, status: 'starting', error: undefined })
    } catch (err) {
      this.deps.server.unregister(session.id)
      this.update(l, { status: 'error', error: (err as Error).message })
      this.pushError(l)
      throw err
    }
  }

  /**
   * Claude Code's hooks and memory server for this run, as files only the
   * user can read (0600 in a 0700 folder): they carry the session's token,
   * which must not show on the command line.
   */
  private async launchFiles(id: string, run: number, hookUrl: string, token: string): Promise<{ settingsFile: string; mcpFile: string }> {
    const dir = this.launchDir(id, run)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const settingsFile = join(dir, 'settings.json')
    const mcpFile = join(dir, 'mcp.json')
    await writeAtomic(settingsFile, JSON.stringify(hookSettings(hookUrl, token)), 0o600)
    await writeAtomic(mcpFile, JSON.stringify(mcpConfig(this.deps.server.url('mcp', id), token)), 0o600)
    return { settingsFile, mcpFile }
  }

  /** A session's launch files — one folder per run, so a quick restart never loses its files to the last run's cleanup. */
  private launchDir(id: string, run?: number): string {
    return join(this.deps.dir, 'launch', id, ...(run === undefined ? [] : [String(run)]))
  }

  private exited(id: string, code: number): void {
    const l = this.live.get(id)
    if (!l) return
    this.deps.server.unregister(id)
    l.acp?.abort.abort()
    l.acp = undefined
    // A turn the agent never finished (it crashed or was stopped) no longer shows as running.
    const last = l.messages[l.messages.length - 1]
    if (last?.role === 'assistant' && last.status === 'streaming') {
      last.status = 'done'
      this.deps.publish('agents:message', { sessionId: id, message: last })
    }
    const failed = code !== 0 && l.session.status === 'starting'
    const name = AGENT_NAMES[l.session.kind]
    this.update(l, {
      terminalId: undefined,
      live: false,
      status: failed ? 'error' : 'ended',
      error: failed ? `${name} stopped right away (exit code ${code}). Is it installed and signed in?` : l.session.error
    })
    if (failed) this.pushError(l)
    this.deps.events.emit('session.ended', { actor: { kind: 'agent', id: l.session.kind }, projectId: scopeOf(l.session), conversationId: id, payload: { code } })
    this.scheduleJournal(l, 0)
  }

  /**
   * Codex / Gemini over ACP: start the agent, shake hands, open a session
   * with Mindeck's memory as MCP server (when the agent takes HTTP servers).
   * Runs in the background — a slow first start (e.g. npx) never blocks.
   */
  private launchAcp(l: Live, prompt?: string): void {
    const { session } = l
    const kind = session.kind as AcpKind
    const run = (l.run = (l.run ?? 0) + 1)
    const token = this.deps.server.register(session.id)
    const proc = this.deps.spawnAcp(ACP_AGENTS[kind], session.cwd, shellEnv())
    const link: AcpLink = { proc, abort: new AbortController(), caps: {}, controls: {}, kinds: new Map() } as AcpLink
    link.conn = new ClientSideConnection(
      () => ({
        requestPermission: (params) => this.acpPermission(l, link, params),
        sessionUpdate: ({ update }) => this.acpUpdate(l, link, update)
      }),
      proc.stream
    )
    link.ready = (async () => {
      const init = await link.conn.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
      link.caps = init.agentCapabilities?.promptCapabilities ?? {}
      const mcpServers = init.agentCapabilities?.mcpCapabilities?.http
        ? [{ type: 'http' as const, name: 'mindeck', url: this.deps.server.url('mcp', session.id), headers: [{ name: 'Authorization', value: `Bearer ${token}` }] }]
        : []
      const res = await link.conn.newSession({ cwd: session.cwd, mcpServers })
      link.setup = res as SessionSetup
      return res.sessionId
    })()
    l.acp = link
    proc.onExit((code) => l.run === run && this.exited(session.id, code))
    // What the agent offered last time is unknown until it answers again.
    const wanted = { model: session.model, mode: session.mode }
    this.update(l, { live: true, status: 'starting', terminalId: undefined, error: undefined, models: undefined, modes: undefined, commands: undefined, images: undefined })
    link.ready.then(
      () => {
        if (l.acp !== link) return
        this.acpSetup(l, link, link.setup!)
        this.update(l, { status: 'idle', images: !!link.caps.image })
        // The user's choice from before (a resume, or the new session's request) — when the agent still offers it.
        for (const key of ['model', 'mode'] as const) {
          const want = wanted[key]
          const offered = key === 'model' ? l.session.models : l.session.modes
          if (want && want !== l.session[key] && offered?.some((o) => o.id === want)) {
            void this.acpControl(l, link, key, want).catch((err: Error) => console.warn(`[agents] ${key} not switched:`, err.message))
          }
        }
        if (prompt) this.acpSend(l, link, prompt, [{ type: 'text', text: prompt }])
      },
      (err: Error) => {
        if (l.acp !== link) return
        this.update(l, { status: 'error', error: `${ACP_AGENTS[kind].name} could not start: ${err.message}` })
        this.pushError(l)
        proc.kill()
      }
    )
  }

  /** A `session/update`: the session's commands, mode and options, or the chat (text, tools, plan). */
  private acpUpdate(l: Live, link: AcpLink, update: SessionUpdate): void {
    if (l.acp !== link) return
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        return this.streamed(l, applyAcpUpdate(this.state(l), update).changed)
      case 'available_commands_update':
        return this.update(l, { commands: acpCommands(update.availableCommands) })
      case 'current_mode_update':
        return this.update(l, { mode: update.currentModeId })
      case 'config_option_update':
        return this.acpSetup(l, link, { configOptions: update.configOptions })
      case 'tool_call':
        if (update.kind) link.kinds.set(update.toolCallId, update.kind)
    }
    this.applied(l, applyAcpUpdate(this.state(l), update))
  }

  /** Text as it streams: pushed and saved in batches (the end of a turn goes out at once). */
  private streamed(l: Live, [message]: ChatMessage[]): void {
    if (!message) return
    l.streamPush ??= setTimeout(() => {
      l.streamPush = undefined
      this.deps.publish('agents:message', { sessionId: l.session.id, message })
      this.announce(l, {})
    }, STREAM_PUSH_MS)
    l.streamSave ??= setTimeout(() => {
      l.streamSave = undefined
      void this.persist(l)
    }, STREAM_SAVE_MS)
  }

  /** Models and modes the agent offers, and how to switch them. */
  private acpSetup(l: Live, link: AcpLink, setup: SessionSetup): void {
    const { patch, controls } = sessionControls(setup)
    Object.assign(link.controls, controls)
    this.update(l, patch)
  }

  /** Switch an ACP agent's model or mode: through its config option, or the dedicated method. */
  private async acpControl(l: Live, link: AcpLink, key: 'model' | 'mode', value: string): Promise<void> {
    const via = link.controls[key]
    if (!via) throw coded('unsupported', `${ACP_AGENTS[l.session.kind as AcpKind].name} has no ${key} to choose`)
    const sessionId = await link.ready
    if ('configId' in via) {
      const res = await link.conn.setSessionConfigOption({ sessionId, configId: via.configId, value })
      return this.acpSetup(l, link, { configOptions: res.configOptions })
    }
    if (key === 'model') await link.conn.extMethod('session/set_model', { sessionId, modelId: value })
    else await link.conn.setSessionMode({ sessionId, modeId: value })
    this.update(l, { [key]: value })
  }

  /** One prompt turn with an ACP agent: the user's message, then streamed updates until it stops. */
  private async acpSend(l: Live, link: AcpLink, text: string, prompt: ContentBlock[], attached?: MessageAttachment[]): Promise<void> {
    const user: ChatMessage = { id: randomUUID(), role: 'user', parts: [{ type: 'text', text }], createdAt: new Date().toISOString(), status: 'done' }
    if (attached) user.attachments = attached
    l.messages.push(user)
    const turn = openTurn(this.state(l))
    this.applied(l, { changed: [user, turn] })
    this.update(l, { status: 'working' })
    try {
      const { stopReason } = await link.conn.prompt({ sessionId: await link.ready, prompt })
      turn.status = stopReason === 'cancelled' ? 'cancelled' : 'done'
    } catch (err) {
      turn.status = 'error'
      turn.error = (err as Error).message
    }
    // The agent went away meanwhile: the turn's end still reaches the UI (no spinner forever).
    if (l.acp !== link) {
      if (this.live.get(l.session.id) === l) this.applied(l, { changed: [turn] })
      return
    }
    this.update(l, { status: 'idle' })
    this.applied(l, { changed: [turn], attention: turn.status === 'error' ? 'error' : 'done' })
  }

  /** An ACP agent asks permission: Mindeck's approval gate decides, the agent's option is picked. */
  private async acpPermission(l: Live, link: AcpLink, params: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    const agent = l.session.kind
    const call = params.toolCall
    const hit = findAcpTool(l, call.toolCallId)
    const name = call.title ?? hit?.part.title ?? 'tool'
    // Granted by kind: a title changes with every file or command.
    const kind = call.kind ?? link.kinds.get(call.toolCallId)
    const key = grantKey(kind)
    const paths = (call.locations ?? []).map((loc) => loc.path)
    const lands = await landings(paths, l.session.cwd)
    const risk = acpApprovalRisk(kind, paths, l.session.cwd, lands)
    // A grant holds in the session's folder: anywhere else it is asked every time.
    const standing = risk !== 'execute' && acpStaysInside(kind, paths, l.session.cwd, lands)
    if (hit) hit.part.status = 'awaiting-approval'
    let decision: ApprovalDecision = 'once'
    if (!standing || !(await this.deps.permissions.isGranted(agent, key, scopeOf(l.session)))) {
      const asked = this.deps.permissions.ask(
        {
          runId: l.session.id,
          conversationId: l.session.id,
          agentId: agent,
          agentName: AGENT_NAMES[agent],
          toolName: key,
          toolTitle: name,
          risk,
          summary: name,
          reason: '',
          input: call.rawInput ?? {},
          allowAlways: standing,
          projectId: scopeOf(l.session)
        },
        link.abort.signal
      )
      if (hit) hit.part.requestId = asked.id
      this.update(l, { status: 'approval' })
      this.applied(l, { changed: hit ? [hit.message] : [], attention: 'approval' }, KIND_TITLES[key])
      decision = await asked.decision
    }
    if (hit) {
      hit.part.status = decision === 'deny' ? 'denied' : 'running'
      this.applied(l, { changed: [hit.message] })
    }
    this.update(l, { status: 'working' })
    const optionId = pickOption(params.options, decision)
    return optionId ? { outcome: { outcome: 'selected', optionId } } : { outcome: { outcome: 'cancelled' } }
  }

  /** Claude Code asks permission for a tool: Mindeck's approval gate decides. */
  private async approve(l: Live, e: HookEvent, signal: AbortSignal): Promise<unknown> {
    const applied = applyHook(this.state(l), e)
    const part = toolOf(this.state(l), e)
    const name = e.tool_name ?? 'tool'
    // Questions only its terminal can answer (they need the answers, not a yes): no decision — Claude Code asks there.
    if (name === 'AskUserQuestion') return void this.applied(l, applied, toolTitle(name))
    // Reading outside the project or fetching from the web: allowed like a change (a device needs remote shells).
    const lands = await landings(toolPaths(name, e.tool_input), l.session.cwd)
    const risk = approvalRisk(name, e.tool_input, l.session.cwd, lands)
    // A grant holds in the session's folder: anywhere else it is asked every time.
    const standing = risk !== 'execute' && staysInside(name, e.tool_input, l.session.cwd, lands)
    let decision: ApprovalDecision = 'once'
    if (!standing || !(await this.deps.permissions.isGranted('claude-code', name, scopeOf(l.session)))) {
      const input = e.tool_input ?? {}
      const asked = this.deps.permissions.ask(
        {
          runId: l.session.id,
          conversationId: l.session.id,
          agentId: 'claude-code',
          agentName: AGENT_NAMES['claude-code'],
          toolName: name,
          toolTitle: toolTitle(name),
          risk,
          summary: toolSummary(name, input),
          reason: '',
          input,
          // Commands are asked every time; file and memory tools can be allowed for good (in this project).
          allowAlways: standing,
          projectId: scopeOf(l.session)
        },
        signal
      )
      if (part) part.requestId = asked.id
      this.applied(l, applied, toolTitle(name))
      decision = await asked.decision
    }
    if (part) part.status = decision === 'deny' ? 'denied' : 'running'
    this.applied(l, { changed: applied.changed })
    this.update(l, { status: 'working' })
    return {
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        // Leaving plan mode needs its input back with the yes (the plan) — a bare yes leaves Claude Code asking in its terminal.
        decision:
          decision === 'deny'
            ? { behavior: 'deny', message: 'The user denied this in Mindeck.' }
            : name === 'ExitPlanMode'
              ? { behavior: 'allow', updatedInput: e.tool_input ?? {} }
              : { behavior: 'allow' }
      }
    }
  }

  /**
   * Push what a hook changed: messages, the session itself, a notification
   * (and a push to the phone — with the tool's kind, never its input), the journal.
   */
  private applied(l: Live, applied: Applied | { changed: ChatMessage[]; attention: 'error' }, tool?: string): void {
    for (const message of applied.changed) this.deps.publish('agents:message', { sessionId: l.session.id, message })
    this.update(l, {})
    const { attention } = applied
    if (!attention) return
    this.deps.notify?.(this.heading(l), ATTENTION[attention], l.session.id)
    if (attention === 'error') this.pushError(l)
    else {
      this.deps.push?.({
        kind: attention === 'done' ? 'agent_done' : 'approval',
        title: this.heading(l),
        body: `${tool ? `${tool} · ` : ''}${ATTENTION[attention]}${where(l.session)}`,
        sessionId: l.session.id
      })
    }
    if (attention === 'done' || attention === 'error') this.scheduleJournal(l, JOURNAL_DELAY_MS)
  }

  /** The agent stopped with an error: a push says so (not what the error says — it can name paths). */
  private pushError(l: Live): void {
    this.deps.push?.({ kind: 'agent_error', title: this.heading(l), body: `Stopped with an error${where(l.session)}`, sessionId: l.session.id })
  }

  /** "Codex · Fix the login" — or just the agent's name while the session has no own title. */
  private heading(l: Live): string {
    const name = AGENT_NAMES[l.session.kind]
    return l.session.title === name ? name : `${name} · ${l.session.title}`
  }

  private usedNote(l: Live, tool: string, input: Record<string, unknown>): void {
    const note =
      tool === 'memory_create_note'
        ? `${input.folder ? `${String(input.folder).replace(/\/$/, '')}/` : ''}${String(input.title)}.md`
        : typeof input.path === 'string'
          ? input.path
          : undefined
    if (!note || l.session.notes.includes(note)) return
    this.update(l, { notes: [...l.session.notes, note].slice(-MAX_NOTES) })
  }

  private scheduleJournal(l: Live, delay: number): void {
    if (this.disposed) return // shutting down: the session file keeps everything
    clearTimeout(l.journalTimer)
    l.journalTimer = setTimeout(() => void this.writeJournal(l), delay)
  }

  private async writeJournal(l: Live): Promise<void> {
    try {
      const body = journalBody(l.session, l.messages, await this.changes(l.session.id).catch(() => []))
      if (!body) return
      const path = await this.deps.journal(l.session.projectName ? `Agents/${l.session.projectName}` : 'Agents', journalTitle(l.session, l.messages), l.session.journal, body)
      if (path && path !== l.session.journal) this.update(l, { journal: path })
    } catch (err) {
      console.warn('[agents] journal not written:', (err as Error).message)
    }
  }

  private async dropWorktree(l: Live): Promise<void> {
    await this.deps.git.removeWorktree(l.projectPath, l.session.worktree!, l.session.branch!)
    this.update(l, { worktree: undefined, cwd: l.projectPath, status: 'ended', live: false, terminalId: undefined })
    // The journal keeps the record; the diff now belongs to the project.
    l.baseline = null
  }

  private update(l: Live, patch: Partial<AgentSession>): void {
    this.announce(l, patch)
    void this.persist(l)
  }

  private announce(l: Live, patch: Partial<AgentSession>): void {
    l.session = { ...l.session, ...patch, updatedAt: new Date().toISOString() }
    this.deps.publish('agents:changed', { session: l.session })
  }

  /** Atomic writes, one after another (hooks can come in bursts). */
  private persist(l?: Live): Promise<void> {
    this.writes = this.writes.then(async () => {
      // Prompts, file contents and tool output: for the user's eyes only.
      const atomic = async (file: string, data: string) => {
        await writeFile(`${file}.tmp`, data, { mode: 0o600 })
        await rename(`${file}.tmp`, file)
      }
      try {
        if (l && this.live.has(l.session.id)) await atomic(this.file(l.session.id), JSON.stringify(l.messages))
        const sessions = [...this.live.values()].map(({ session, baseline, projectPath }) => ({ session, baseline, projectPath }))
        await atomic(join(this.deps.dir, 'sessions.json'), JSON.stringify({ version: 1, sessions }))
      } catch (err) {
        console.warn('[agents] could not save sessions:', (err as Error).message)
      }
    })
    return this.writes
  }

  /** The transcript state the hook reducer works on, written back into the record. */
  private state(l: Live) {
    return {
      get status() {
        return l.session.status
      },
      set status(status) {
        l.session = { ...l.session, status }
      },
      messages: l.messages,
      get plan() {
        return l.session.plan
      },
      set plan(plan) {
        l.session = { ...l.session, plan }
      },
      get planStatus() {
        return l.session.planStatus
      },
      set planStatus(planStatus) {
        l.session = { ...l.session, planStatus }
      },
      get mode() {
        return l.session.mode
      }
    }
  }

  private file(id: string): string {
    return join(this.deps.dir, `${id}.json`)
  }

  /**
   * A session's messages from an earlier run. A damaged transcript never stops
   * the start: it is set aside (`<id>.corrupt-<time>.json`) and the session
   * loads with a notice in place of its history.
   */
  private async transcript(id: string): Promise<ChatMessage[]> {
    const read = await readJsonFile<ChatMessage[]>(this.file(id))
    if (read.status === 'missing') return []
    if (read.status === 'ok' && Array.isArray(read.value)) return read.value
    const backup = read.status === 'damaged' && read.backup ? ` It was set aside as ${basename(read.backup)}.` : ''
    return [
      {
        id: randomUUID(),
        role: 'assistant',
        parts: [],
        createdAt: new Date().toISOString(),
        status: 'error',
        errorCode: 'transcript-damaged',
        error: `The earlier messages of this session could not be read.${backup}`
      }
    ]
  }

  /** The session's own temp folder for pasted images. */
  private imageDir(id: string): string {
    return join(this.deps.tempDir ?? join(tmpdir(), 'mindeck-agents'), id)
  }

  private require(id: string): Live {
    const l = this.live.get(id)
    if (!l) throw coded('not-found', 'Unknown agent session')
    return l
  }

  private running(id: string): string {
    const terminalId = this.require(id).session.terminalId
    if (!terminalId) throw coded('not-running', 'The agent is not running — resume the session first')
    return terminalId
  }

  private isolated(id: string): Live {
    const l = this.require(id)
    if (!l.session.worktree || !l.session.branch || !l.baseline) throw coded('not-isolated', 'This session works directly in the project')
    return l
  }
}
