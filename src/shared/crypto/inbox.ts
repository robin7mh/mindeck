// Jobs a phone leaves for a core that is off ("when the Mac is back"): sealed here for that one core, kept by
// Mindeck Cloud, which can't read them. One key per paired device, handed out over the paired connection.
import { deriveKey, seal, unseal, type Random } from './seal'
import { fromBase64, fromUtf8, toBase64, utf8 } from './bytes'

/** What may be left for later: starting an agent, and writing to one. */
export const INBOX_CHANNELS = ['agents:create', 'agents:send'] as const

export interface InboxJob {
  channel: (typeof INBOX_CHANNELS)[number]
  /** The call's request, as the phone would have made it. */
  payload: unknown
  /** When it was sent (ISO): an old one is not started any more. */
  at: string
}

export interface InboxAnswer {
  /** The session that was started, or written to. */
  sessionId?: string
  error?: { code: string; message: string }
}

/** How a phone reaches a core's inbox: the core as Mindeck Cloud knows it, and the key of the two. */
export interface InboxKey {
  core: string
  key: string
}

/** Bound to the job, the core and the direction: nobody in between can hand one thing over as another. */
const about = (what: 'job' | 'answer', id: string, core: string) => `mindeck inbox ${what} ${id} ${core}`

const sealFor = (what: 'job' | 'answer', key: InboxKey, id: string, value: unknown, random: Random) =>
  toBase64(seal(deriveKey(fromBase64(key.key), `inbox ${what}`), utf8(JSON.stringify(value)), about(what, id, key.core), random))

/** Null when it was made with another key, for another job or core, or changed on the way. */
function openFor(what: 'job' | 'answer', key: InboxKey, id: string, blob: string): unknown {
  try {
    return JSON.parse(fromUtf8(unseal(deriveKey(fromBase64(key.key), `inbox ${what}`), fromBase64(blob), about(what, id, key.core))))
  } catch {
    return null
  }
}

export const sealJob = (key: InboxKey, id: string, job: InboxJob, random: Random): string => sealFor('job', key, id, job, random)
export const openJob = (key: InboxKey, id: string, blob: string): unknown => openFor('job', key, id, blob)
export const sealAnswer = (key: InboxKey, id: string, answer: InboxAnswer, random: Random): string => sealFor('answer', key, id, answer, random)
export const openAnswer = (key: InboxKey, id: string, blob: string): InboxAnswer | null => openFor('answer', key, id, blob) as InboxAnswer | null
