import { userInfo } from 'node:os'
import { systemPreferences } from 'electron'
import type { IPty } from 'node-pty'
import type { Authenticator } from '../services/passwords/PasswordService'

type Spawn = (file: string, args: string[], opts: { name: string; cols: number; rows: number; env: Record<string, string> }) => Pick<IPty, 'onData' | 'onExit' | 'write' | 'kill'>

/** How long the password check may take before it counts as refused. */
const CHECK_MS = 10_000

/**
 * Whether `password` is the Mac login password of `user`: `dscl` checks it,
 * reading it from a terminal of its own as if the user typed it — so it is
 * never an argument any process list could show.
 */
export async function checkLoginPassword(password: string, user: string, spawn?: Spawn, timeoutMs = CHECK_MS): Promise<boolean> {
  if (!password || /[\r\n]/.test(password)) return false
  // node-pty only once it is needed (it is the terminals' too).
  const start = spawn ?? (await import('node-pty')).spawn
  return new Promise((resolve) => {
    let pty: ReturnType<Spawn>
    try {
      pty = start('/usr/bin/dscl', ['/Local/Default', '-authonly', user], { name: 'dumb', cols: 80, rows: 4, env: { PATH: '/usr/bin:/bin' } })
    } catch {
      return resolve(false)
    }
    let typed = false
    let out = ''
    const timer = setTimeout(() => {
      pty.kill()
      resolve(false)
    }, timeoutMs)
    pty.onData((data) => {
      out += data
      if (typed || !/password:/i.test(out)) return
      typed = true
      pty.write(`${password}\r`)
    })
    pty.onExit(({ exitCode }) => {
      clearTimeout(timer)
      resolve(typed && exitCode === 0)
    })
  })
}

/**
 * Who may open Mindeck's passwords on this computer. macOS: Touch ID, and the
 * login password where there is no sensor (or the lid is closed). Elsewhere
 * none yet — there Mindeck keeps no passwords.
 */
export function electronAuthenticator(platform: NodeJS.Platform = process.platform): Authenticator | undefined {
  if (platform !== 'darwin') return undefined
  return {
    touchId: () => systemPreferences.canPromptTouchID(),
    prompt: (reason) =>
      systemPreferences.promptTouchID(reason).then(
        () => true,
        () => false
      ),
    password: (password) => checkLoginPassword(password, userInfo().username)
  }
}
