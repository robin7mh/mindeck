import { describe, expect, it } from 'vitest'
import type { AgentAvailability } from '@shared/types/agents'
import { agentLine, signedOut } from '@/features/agents/hints'
import { getT, useLocale } from '@/lib/i18n'

const agent = (over: Partial<AgentAvailability>): AgentAvailability => ({ kind: 'gemini', name: 'Gemini CLI', installed: true, ready: true, ...over })

describe('what stands under an agent’s name', () => {
  it('account and version when it can start; else what is missing, in the user’s language', () => {
    useLocale.setState({ locale: 'de' })
    const line = (over: Partial<AgentAvailability>) => agentLine(getT(), agent(over))
    expect(line({ signedIn: true, account: 'Max plan', version: '1.2.3' })).toBe('Max plan · v1.2.3')
    expect(line({ version: '1.2.3' })).toBe('v1.2.3') // a CLI that can't tell
    expect(line({ signedIn: false })).toBe('Melde dich einmal im Terminal an: gemini')
    expect(line({ kind: 'claude-code', signedIn: false, ready: false, hintCode: 'sign-in' })).toBe('Melde dich einmal im Terminal an: claude auth login')
    expect(line({ installed: false, ready: false, hintCode: 'install' })).toBe('Installiere ihn und prüfe dann erneut.')
    expect(line({ kind: 'codex', signedIn: true, ready: false, hintCode: 'needs-node' })).toBe('Braucht Node.js für die Verbindung mit Mindeck.')
    // an older core on the other end sends English words only
    expect(line({ ready: false, hint: 'Not installed (gemini)' })).toBe('Not installed (gemini)')
    expect(line({ ready: false })).toBe('')
    expect([signedOut(agent({ signedIn: false })), signedOut(agent({})), signedOut(agent({ installed: false, signedIn: false }))]).toEqual([true, false, false])
  })
})
