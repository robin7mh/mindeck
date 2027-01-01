import { classify, mailError } from './errors'
import type { MailCredentials } from './types'

/** How an account signs in now; `fresh`: the access token of last time was refused. Undefined: not available (the keychain is locked). */
export type GetCredentials = (fresh?: boolean) => Promise<MailCredentials | undefined>

const REFUSED = new Set(['mail-auth', 'mail-oauth', 'mail-app-password'])

/**
 * `run` with the account's credentials. An access token that is refused may just have ended
 * early: once more with a new one — refused again, the user has to sign in again.
 */
export async function withCredentials<T>(get: GetCredentials, run: (credentials: MailCredentials) => Promise<T>): Promise<T> {
  const first = await get()
  if (!first) throw mailError('mail-auth', 'The password is not available (the keychain is locked) — enter it again')
  try {
    return await run(first)
  } catch (err) {
    if (first.accessToken === undefined || !REFUSED.has(classify(err).code)) throw err
  }
  const again = (await get(true)) ?? first
  try {
    return await run(again)
  } catch (err) {
    const { code, message } = classify(err)
    throw REFUSED.has(code) ? mailError('mail-signin', message) : err
  }
}
