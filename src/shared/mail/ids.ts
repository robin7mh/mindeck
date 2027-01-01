import { fromBase64, fromUtf8, toBase64Url, utf8 } from '../crypto/bytes'

/** Where a message is: the account, its folder, the folder's UIDVALIDITY and its UID there. */
export interface MailRef {
  accountId: string
  path: string
  uidValidity: string
  uid: number
}

/** A message's id for the app: opaque, and all the core needs to find it again. */
export function mailId(ref: MailRef): string {
  return toBase64Url(utf8(JSON.stringify([ref.accountId, ref.path, ref.uidValidity, ref.uid])))
}

export function parseMailId(id: string): MailRef | null {
  try {
    const value: unknown = JSON.parse(fromUtf8(fromBase64(id.replace(/-/g, '+').replace(/_/g, '/'))))
    if (!Array.isArray(value) || value.length !== 4) return null
    const [accountId, path, uidValidity, uid] = value as unknown[]
    if (typeof accountId !== 'string' || typeof path !== 'string' || typeof uidValidity !== 'string' || !Number.isInteger(uid) || (uid as number) < 1) return null
    return { accountId, path, uidValidity, uid: uid as number }
  } catch {
    return null
  }
}

/** A file name from a mail, safe in a folder of ours: no path, no control characters. */
export function safeFileName(name: string): string {
  const clean = name
    .replace(/[\\/]/g, '_')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 200)
  return clean || 'attachment'
}
