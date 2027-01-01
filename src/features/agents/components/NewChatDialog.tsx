import { useEffect, useState, type FormEvent } from 'react'
import { Check, Cpu, FolderGit2, GitBranch, History, Loader2, MessageSquarePlus, SlidersHorizontal, Sparkles, TerminalSquare, X } from 'lucide-react'
import { errorMessage, ipc } from '@shared/ipc/client'
import type { AgentAvailability, AgentKind, ClaudeChat } from '@shared/types/agents'
import { CLAUDE_MODELS, CLAUDE_MODES } from '@shared/types/claude'
import { Modal } from '@/components/ui/Modal'
import { TechLabel } from '@/components/ui/TechLabel'
import { cn } from '@/lib/cn'
import { Select } from '@/components/ui/Select'
import { Segmented } from '@/features/settings/components/ui'
import { useLocale, useT } from '@/lib/i18n'
import { useProjects } from '@/features/projects/store'
import { useAssistant } from '../store'
import { useAgents } from '../sessions'
import { agentLine, signedOut } from '../hints'

type Choice = AgentKind | 'assistant'

function AgentCard({ a, chosen, onPick }: { a: AgentAvailability; chosen: boolean; onPick: () => void }) {
  const t = useT()
  return (
    <button
      type="button"
      disabled={!a.ready}
      aria-pressed={chosen}
      onClick={onPick}
      className={cn(
        'flex flex-col items-start gap-0.5 rounded-md border px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        chosen ? 'border-cyan/60 bg-cyan/8' : 'border-hud/60 hover:border-cyan/40'
      )}
    >
      <span className="flex items-center gap-1.5 font-sans text-[13px] font-semibold text-text-primary">
        <TerminalSquare size={13} className="text-cyan" /> {a.name}
        {a.ready && !signedOut(a) && <Check size={12} className="text-green" />}
      </span>
      <span className="font-mono text-[10.5px] text-text-muted">
        {agentLine(t, a)}
      </span>
    </button>
  )
}

/** Claude Code's own chats in a project (`claude --resume`), the newest first: pick the one to go on with. */
function ClaudeChats({ projectId, picked, onPick }: { projectId: string; picked?: string; onPick: (id: string) => void }) {
  const t = useT()
  const locale = useLocale((s) => s.locale)
  const [chats, setChats] = useState<ClaudeChat[]>()
  const [failed, setFailed] = useState<string>()
  const [filter, setFilter] = useState('')
  useEffect(() => {
    let stale = false
    setChats(undefined)
    setFailed(undefined)
    ipc('agents:claudeChats', { projectId }).then(
      (list) => !stale && setChats(list),
      (err) => !stale && setFailed(errorMessage(err))
    )
    return () => {
      stale = true
    }
  }, [projectId])

  if (failed) return <p className="font-sans text-[12px] text-danger">{failed}</p>
  if (!chats)
    return (
      <p className="flex items-center gap-2 font-sans text-[12px] text-text-muted">
        <Loader2 size={12} className="animate-spin" /> {t.common.loading}
      </p>
    )
  if (!chats.length) return <p className="font-sans text-[12px] text-text-muted">{t.agents.noClaudeChats}</p>
  const wanted = filter.trim().toLowerCase()
  const shown = wanted ? chats.filter((c) => c.title.toLowerCase().includes(wanted)) : chats
  return (
    <div className="space-y-1.5">
      <p className="font-sans text-[11.5px] text-text-muted">{t.agents.claudeChatsHint}</p>
      {chats.length > 8 && (
        <input
          aria-label={t.agents.filterClaudeChats}
          placeholder={t.agents.filterClaudeChats}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="w-full rounded-md border border-hud/60 bg-surface/50 px-2.5 py-1.5 font-sans text-[12.5px] text-text-primary outline-hidden placeholder:text-text-muted/70 focus:border-cyan/50"
        />
      )}
      <ul aria-label={t.agents.claudeChats} className="max-h-56 space-y-1 overflow-y-auto">
        {shown.map((c) => (
          <li key={c.id}>
            <button
              type="button"
              aria-pressed={picked === c.id}
              onClick={() => onPick(c.id)}
              className={cn(
                'flex w-full items-baseline justify-between gap-3 rounded-md border px-2.5 py-1.5 text-left transition-colors',
                picked === c.id ? 'border-cyan/60 bg-cyan/8' : 'border-hud/60 hover:border-cyan/40'
              )}
            >
              <span className="truncate font-sans text-[12.5px] text-text-primary">{c.title}</span>
              <time dateTime={c.updatedAt} className="shrink-0 font-mono text-[10.5px] text-text-muted">
                {new Date(c.updatedAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })}
              </time>
            </button>
          </li>
        ))}
        {!shown.length && <li className="font-sans text-[12px] text-text-muted">{t.agents.noClaudeChatFound}</li>}
      </ul>
    </div>
  )
}

/**
 * "New chat": which agent (the user's own coding agents, or the Mindeck
 * Assistant when an API key is set), which project — or none, for any of
 * them (a coding agent then works in an empty folder of its own) — optionally
 * an own git worktree for parallel work, and the first message. With Claude
 * Code also: going on with one of its chats from the terminal. Mounted while open.
 */
export function NewChatDialog({ prompt: initialPrompt = '', project, onOpenSettings }: { prompt?: string; project?: string; onOpenSettings: () => void }) {
  const t = useT()
  const { availability, detecting, busy, error, closeDialog, create, sessions } = useAgents()
  const assistantReady = !!useAssistant((s) => s.status?.configured)
  const viaCloud = useAssistant((s) => s.status?.source === 'cloud')
  const projects = useProjects((s) => s.projects)
  const [choice, setChoice] = useState<Choice>()
  const [projectId, setProjectId] = useState(() => project ?? useProjects.getState().selectedId ?? projects[0]?.id ?? '')
  const [isolated, setIsolated] = useState(false)
  const [prompt, setPrompt] = useState(initialPrompt)
  const [model, setModel] = useState('default')
  const [mode, setMode] = useState('default')
  const [how, setHow] = useState<'fresh' | 'resume'>('fresh')
  /** The Claude Code chat to go on with. */
  const [chat, setChat] = useState<string>()

  // Default to the first agent that is ready (else the assistant).
  useEffect(() => {
    if (choice) return
    const ready = availability.find((a) => a.ready)
    if (ready) setChoice(ready.kind)
    else if (assistantReady && !detecting) setChoice('assistant')
  }, [availability, assistantReady, detecting, choice])

  // Another agent already works in this project: suggest an own working folder.
  const busyProject = !!projectId && sessions.some((s) => s.projectId === projectId && s.live && !s.isolated)
  useEffect(() => setIsolated(busyProject), [busyProject])

  const isAgent = choice !== undefined && choice !== 'assistant'
  const resuming = choice === 'claude-code' && how === 'resume'

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (choice === 'assistant') {
      closeDialog()
      useAgents.getState().showAssistant()
      const a = useAssistant.getState()
      a.newChat('assistant')
      a.setProject(projectId || undefined)
      if (prompt.trim()) await a.send(prompt)
      return
    }
    if (!choice) return
    const claude = choice === 'claude-code' ? { model, mode } : {}
    if (resuming) {
      // Under its own id, in the project's folder (its chats are kept per folder).
      if (await create({ kind: 'claude-code', projectId, resume: chat, ...claude })) await useAgents.getState().open(chat!)
      return
    }
    // No project: the agent works in an empty folder of its own (no worktree to make).
    const where = projectId ? { projectId, isolated } : {}
    await create({ kind: choice, ...where, prompt: prompt.trim() || undefined, ...claude })
  }

  return (
    <Modal open onClose={closeDialog} label={t.agents.newChat} className="max-w-xl">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4 p-4">
        <div className="flex items-center justify-between">
          <TechLabel className="text-text-secondary">{t.agents.newChat}</TechLabel>
          <button type="button" aria-label={t.common.close} onClick={closeDialog} className="text-text-muted hover:text-text-primary">
            <X size={15} />
          </button>
        </div>

        <div className="space-y-1.5">
          <TechLabel className="text-text-muted">{t.agents.agent}</TechLabel>
          {detecting && !availability.length ? (
            <p className="flex items-center gap-2 font-mono text-[11px] text-text-muted">
              <Loader2 size={12} className="animate-spin" /> {t.agents.looking}
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {availability.map((a) => (
                <AgentCard key={a.kind} a={a} chosen={choice === a.kind} onPick={() => setChoice(a.kind)} />
              ))}
              <button
                type="button"
                disabled={!assistantReady}
                aria-pressed={choice === 'assistant'}
                onClick={() => setChoice('assistant')}
                className={cn(
                  'flex flex-col items-start gap-0.5 rounded-md border px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                  choice === 'assistant' ? 'border-cyan/60 bg-cyan/8' : 'border-hud/60 hover:border-cyan/40'
                )}
              >
                <span className="flex items-center gap-1.5 font-sans text-[13px] font-semibold text-text-primary">
                  <Sparkles size={13} className="text-cyan" /> {t.agents.assistant}
                </span>
                <span className="font-mono text-[10.5px] text-text-muted">{!assistantReady ? t.agents.needsKey : viaCloud ? t.agents.viaAccount : t.agents.apiKey}</span>
              </button>
            </div>
          )}
          {!assistantReady && (
            <button type="button" onClick={onOpenSettings} className="font-sans text-[11.5px] text-cyan hover:underline">
              {t.agents.keysInSettings}
            </button>
          )}
        </div>

        <div className="space-y-1.5">
          <TechLabel className="text-text-muted">{t.agents.project}</TechLabel>
          <Select
            label={t.agents.project}
            icon={FolderGit2}
            value={projectId}
            onChange={(id) => {
              setProjectId(id)
              setChat(undefined)
            }}
            options={[{ value: '', label: t.agents.noProject }, ...projects.map((p) => ({ value: p.id, label: p.name, hint: p.path }))]}
          />
          {isAgent && !projectId && !resuming && <span className="block font-sans text-[11.5px] text-text-muted">{t.agents.noProjectHint}</span>}
        </div>

        {choice === 'claude-code' && (
          <div className="space-y-2">
            <Segmented
              label={t.agents.howToStart}
              value={how}
              onChange={setHow}
              options={[
                { id: 'fresh', label: t.agents.newChat, icon: MessageSquarePlus },
                { id: 'resume', label: t.agents.resumeChat, icon: History }
              ]}
            />
            {resuming &&
              (projectId ? <ClaudeChats projectId={projectId} picked={chat} onPick={setChat} /> : <p className="font-sans text-[12px] text-text-muted">{t.agents.resumeNeedsProject}</p>)}
          </div>
        )}

        {isAgent && projectId && !resuming && (
          <label className="flex items-start gap-2">
            <input type="checkbox" aria-label={t.agents.ownFolder} checked={isolated} onChange={(e) => setIsolated(e.target.checked)} className="mt-0.5 accent-cyan" />
            <span>
              <span className="flex items-center gap-1.5 font-sans text-[12.5px] text-text-primary">
                <GitBranch size={12} /> {t.agents.ownFolder}
              </span>
              <span className="block font-sans text-[11.5px] text-text-muted">
                {t.agents.ownFolderHint(busyProject)}
              </span>
            </span>
          </label>
        )}

        {choice === 'claude-code' && (
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1.5">
              <TechLabel className="text-text-muted">{t.agents.model}</TechLabel>
              <Select
                label={t.agents.model}
                icon={Cpu}
                value={model}
                onChange={setModel}
                options={CLAUDE_MODELS.map((o) => ({ value: o.id, label: o.id === 'default' ? t.agents.defaultModel : o.name }))}
              />
            </div>
            <div className="space-y-1.5">
              <TechLabel className="text-text-muted">{t.agents.mode}</TechLabel>
              <Select
                label={t.agents.mode}
                icon={SlidersHorizontal}
                value={mode}
                onChange={setMode}
                options={CLAUDE_MODES.map((o) => ({ value: o.id, label: t.agents.claudeModes[o.id], hint: t.agents.claudeModeHints[o.id] }))}
              />
            </div>
          </div>
        )}

        {!resuming && (
          <textarea
            aria-label={t.agents.firstMessage}
            data-autofocus
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={3}
            placeholder={t.agents.whatToDo}
            className="w-full resize-none rounded-md border border-hud/60 bg-surface/50 px-2.5 py-2 font-sans text-[13px] text-text-primary outline-hidden placeholder:text-text-muted/70 focus:border-cyan/50"
          />
        )}

        {error && <p className="font-mono text-[11px] text-danger">{error}</p>}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={closeDialog} className="rounded-md border border-hud/60 px-3 py-1.5 font-sans text-[12px] text-text-secondary hover:text-text-primary">
            {t.common.cancel}
          </button>
          <button
            type="submit"
            disabled={!choice || busy || (resuming && !chat)}
            className="flex items-center gap-1.5 rounded-md border border-cyan bg-cyan px-3 py-1.5 font-sans text-[12px] font-semibold text-void hover:opacity-90 disabled:opacity-40"
          >
            {busy && <Loader2 size={13} className="animate-spin" />} {resuming ? t.agents.resumeStart : t.agents.start}
          </button>
        </div>
      </form>
    </Modal>
  )
}
