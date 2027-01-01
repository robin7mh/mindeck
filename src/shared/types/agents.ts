// The agent cockpit: coding agents the user already has (Claude Code, Codex,
// Gemini CLI) run as their own programs; Mindeck shows each session as a chat
// with tool cards, approvals, the changes it made and what it remembered.
// Pure module (no DOM/Node/Electron) so it compiles under every tsconfig.

import type { ChatMessage } from './ai'
import type { ComposerImage, ComposerRef } from './composer'

export type AgentKind = 'claude-code' | 'codex' | 'gemini'

/** What the core found on this machine for one agent. */
export interface AgentAvailability {
  kind: AgentKind
  name: string
  installed: boolean
  version?: string
  /** Signed in (where the CLI can tell), and how — e.g. "Pro plan", "API key". */
  signedIn?: boolean
  account?: string
  /** Mindeck can run it as a session (installed + an integration exists). */
  ready: boolean
  /** What to do when it isn't ready (English; the UI says `hintCode` in the user's language). */
  hint?: string
  hintCode?: AgentHint
}

/** Why an agent can't be used yet: not on this machine, not signed in, or Node.js is missing for its adapter. */
export type AgentHint = 'install' | 'sign-in' | 'needs-node'

/**
 * starting → working ⇄ approval → idle (waiting for the user's next message);
 * waiting = the agent asked for input; ended = process gone (can be resumed).
 */
export type SessionStatus = 'starting' | 'working' | 'approval' | 'waiting' | 'idle' | 'ended' | 'error'

export interface PlanItem {
  id: string
  text: string
  done: boolean
  /** The step the agent is working on now. */
  active?: boolean
}

/** draft: proposed, waiting for the user's yes · active: being carried out (finished once every step is done). */
export type PlanStatus = 'draft' | 'active'

/** Where a plan stands, as Mindeck shows it: proposed, being worked on, paused (the agent stopped with steps open) or done. */
export type PlanPhase = 'draft' | 'working' | 'paused' | 'done'

export function planPhase(session: { plan: PlanItem[]; planStatus?: PlanStatus; status: SessionStatus }): PlanPhase | undefined {
  if (!session.plan.length) return undefined
  if (session.planStatus === 'draft') return 'draft'
  if (session.plan.every((p) => p.done)) return 'done'
  return session.status === 'working' || session.status === 'approval' || session.status === 'starting' ? 'working' : 'paused'
}

export interface FileChange {
  path: string
  status: 'added' | 'modified' | 'deleted'
  added: number
  removed: number
}

/** An own working folder's branch, as far as git and GitHub tell. */
export interface SessionBranch {
  /** On origin (as of the last push or fetch). */
  pushed: boolean
  /** Its pull request on GitHub — known when the `gh` CLI is installed and signed in. */
  pr?: { number: number; url: string; state: 'open' | 'merged' | 'closed' }
  /** Its work is in origin's default branch: the pull request was merged, or its commits are there. */
  merged: boolean
  /** Files changed in the folder but not committed — cleaning it up loses them. */
  uncommitted: number
}

/** A model or mode the agent offers for a session. */
export interface SessionOption {
  id: string
  name: string
  description?: string
}

/** A slash command the agent offers (`/name`). */
export interface AgentCommand {
  name: string
  description: string
  /** What goes after the name, when it takes input. */
  hint?: string
}

export interface AgentSession {
  id: string
  kind: AgentKind
  /** '' (and `projectName` '') for a session without a project. */
  projectId: string
  projectName: string
  title: string
  /** Where the agent works: the project, or its own worktree. */
  cwd: string
  isolated: boolean
  worktree?: string
  branch?: string
  /** The project's repo page (GitHub, GitLab, …) from its `origin` remote. */
  repoUrl?: string
  status: SessionStatus
  /** The agent's process is running (messages can be sent). */
  live: boolean
  /** The PTY running the agent (Claude Code), for "Terminal ▸" — ACP agents have none. */
  terminalId?: string
  plan: PlanItem[]
  /** Where the plan stands — unset: being carried out. */
  planStatus?: PlanStatus
  /** Vault notes the agent read or wrote through Mindeck's memory tools. */
  notes: string[]
  /** The session's journal note in the vault. */
  journal?: string
  /** The model it runs (an id from `models`); unset = the agent's default. */
  model?: string
  models?: SessionOption[]
  /** Claude Code: its permission mode · ACP agents: their session mode. */
  mode?: string
  modes?: SessionOption[]
  /** Slash commands the agent offers. */
  commands?: AgentCommand[]
  /** The agent takes images in a message. */
  images?: boolean
  createdAt: string
  updatedAt: string
  error?: string
}

export interface AgentSessionDetail extends AgentSession {
  messages: ChatMessage[]
}

export interface CreateSessionRequest {
  kind: AgentKind
  /** None: the agent works in an empty folder of its own (~/Mindeck/chats). */
  projectId?: string
  title?: string
  /** Own git worktree (parallel work) instead of the project folder. */
  isolated?: boolean
  /** First message, sent once the agent is up. */
  prompt?: string
  /** Claude Code: `--model` and `--permission-mode` from the start. */
  model?: string
  mode?: string
  /**
   * Claude Code: take up one of its own conversations in the project's folder (`claude --resume`,
   * one of `agents:claudeChats`) instead of starting a new one — the session gets its id and its last turns.
   */
  resume?: string
}

/** One of Claude Code's own conversations in a project's folder (started with `claude` in a terminal). */
export interface ClaudeChat {
  /** Claude Code's session id (a UUID). */
  id: string
  /** Its title: given with `/rename`, else Claude Code's own, else what was asked. */
  title: string
  /** When it last changed (ISO). */
  updatedAt: string
}

/** A message for the agent: its text, what the user referenced with `@`, and images. */
export interface AgentInput {
  text: string
  refs?: ComposerRef[]
  images?: ComposerImage[]
  /** Not running any more: it starts again with this (a message that waited for the computer). */
  resume?: boolean
}

/** Switch the session's model or mode (Claude Code's permission mode applies from its next start). */
export interface SessionConfigure {
  model?: string
  mode?: string
}

export interface AgentMessageUpdate {
  sessionId: string
  message: ChatMessage
}

export interface FileDiff {
  path: string
  original: string
  modified: string
}
