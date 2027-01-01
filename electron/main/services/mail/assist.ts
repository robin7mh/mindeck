import type { AskMail } from '@shared/mail/assist'
import { aiError, type LlmProvider } from '../ai/llm'

/** The user's own AI, asked once about a mail: no tools, whatever the mail says. */
export const askAbout = (ai: { provider(): Promise<LlmProvider>; model(): Promise<string> }): AskMail => async ({ system, user, maxTokens, signal }) => {
  const [provider, model] = await Promise.all([ai.provider(), ai.model()])
  const turn = await provider.stream({ model, effort: 'medium', system, messages: [{ role: 'user', blocks: [{ type: 'text', text: user }] }], tools: [], webTools: false, maxTokens, signal, kind: 'assistant' }, () => {})
  if (turn.stopReason === 'refusal') throw aiError('refused', 'The model declined this request')
  return turn.message.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('')
}
