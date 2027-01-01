import { sha1 } from '@noble/hashes/legacy.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { utf8 } from '../crypto/bytes'
import type { RemoteEnvelope } from './types'

type Threaded = Pick<RemoteEnvelope, 'uid' | 'messageId' | 'inReplyTo' | 'references' | 'gmailThread'>

/**
 * The conversation a message starts or answers, without looking at others: Gmail's own
 * thread, else the first message its References name (the conversation's start), its
 * In-Reply-To, or itself. Hashed — it goes to the app as an opaque id.
 */
export function threadKey(env: Threaded, path: string): string {
  const root = env.gmailThread ? `gm:${env.gmailThread}` : (env.references[0] ?? env.inReplyTo ?? env.messageId)
  return bytesToHex(sha1(utf8(root ? root.toLowerCase() : `uid:${path}:${env.uid}`))).slice(0, 16)
}

/**
 * The messages of `target`'s conversation among `all`: Gmail's thread, or everything
 * linked to it by Message-ID, In-Reply-To and References — also when a reply names only
 * the message it answers (the chain is followed through the others).
 */
export function threadOf<T extends Threaded>(target: T, all: T[]): T[] {
  if (target.gmailThread) return all.filter((e) => e.gmailThread === target.gmailThread)
  const parent = new Map<string, string>()
  const find = (id: string): string => {
    let root = id
    while (parent.has(root) && parent.get(root) !== root) root = parent.get(root) as string
    parent.set(id, root)
    return root
  }
  const union = (a: string, b: string): void => {
    const [ra, rb] = [find(a), find(b)]
    if (ra !== rb) parent.set(ra, rb)
  }
  const ids = (e: T): string[] => [e.messageId, e.inReplyTo, ...e.references].filter((id): id is string => !!id).map((id) => id.toLowerCase())
  for (const e of all) {
    const [first, ...rest] = ids(e)
    if (!first) continue
    find(first)
    for (const id of rest) union(first, id)
  }
  const mine = ids(target)
  if (!mine.length) return [target]
  const root = find(mine[0])
  return all.filter((e) => e === target || ids(e).some((id) => find(id) === root))
}
