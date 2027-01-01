import type { AgentAvailability, AgentKind } from '@shared/types/agents'
import type { Dict } from '@/lib/i18n'

/** How each agent signs in, typed into a terminal. */
const SIGN_IN: Record<AgentKind, string> = { 'claude-code': 'claude auth login', codex: 'codex login', gemini: 'gemini' }

/** Installed and startable, but it says that nobody signed in: usable at best after that. */
export const signedOut = (a: AgentAvailability): boolean => a.installed && a.signedIn === false

/** What stands under an agent's name: its account and version — or what is missing, in the user's language. */
export function agentLine(t: Dict, a: AgentAvailability): string {
  const hints = t.settings.agentHints
  if (a.ready && !signedOut(a)) return [a.account, a.version && `v${a.version}`].filter(Boolean).join(' · ')
  if (a.ready || a.hintCode === 'sign-in') return hints['sign-in'](SIGN_IN[a.kind])
  return a.hintCode ? hints[a.hintCode] : (a.hint ?? '')
}
