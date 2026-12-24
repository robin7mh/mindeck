/** Where a message is: the account, its folder, the folder's UIDVALIDITY and its UID there. */
export interface MailRef {
  accountId: string
  path: string
  uidValidity: string
  uid: number
}

/** A message's id for the app: opaque, and all the core needs to find it again. */
export function mailId(ref: MailRef): string {
  return Buffer.from(JSON.stringify([ref.accountId, ref.path, ref.uidValidity, ref.uid])).toString('base64url')
}

export function parseMailId(id: string): MailRef | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(id, 'base64url').toString('utf8'))
    if (!Array.isArray(value) || value.length !== 4) return null
    const [accountId, path, uidValidity, uid] = value as unknown[]
    if (typeof accountId !== 'string' || typeof path !== 'string' || typeof uidValidity !== 'string' || !Number.isInteger(uid) || (uid as number) < 1) return null
    return { accountId, path, uidValidity, uid: uid as number }
  } catch {
    return null
  }
}
