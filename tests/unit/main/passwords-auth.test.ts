import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  canTouch: true,
  touch: vi.fn(async (_reason: string) => {}),
  spawned: [] as { file: string; args: string[]; env: Record<string, string> }[]
}))

/** A terminal running dscl: says "Password:", then ends as the test decides. */
function fakePty() {
  const pty = {
    data: undefined as undefined | ((d: string) => void),
    exit: undefined as undefined | ((e: { exitCode: number }) => void),
    written: [] as string[],
    killed: false,
    onData: (fn: (d: string) => void) => (pty.data = fn),
    onExit: (fn: (e: { exitCode: number }) => void) => (pty.exit = fn),
    write: (s: string) => pty.written.push(s),
    kill: () => (pty.killed = true)
  }
  return pty
}

let last = fakePty()
vi.mock('electron', () => ({ systemPreferences: { canPromptTouchID: () => h.canTouch, promptTouchID: (r: string) => h.touch(r) } }))
vi.mock('node-pty', () => ({
  spawn: (file: string, args: string[], opts: { env: Record<string, string> }) => {
    h.spawned.push({ file, args, env: opts.env })
    last = fakePty()
    return last
  }
}))

import { checkLoginPassword, electronAuthenticator } from '../../../electron/main/platform/authenticator'

afterEach(() => {
  vi.useRealTimers()
  h.spawned = []
})

describe('opening the passwords: Touch ID, or the Mac’s login password', () => {
  it('macOS asks Touch ID — and says so when it can’t; other systems keep no passwords yet', async () => {
    expect(electronAuthenticator('linux')).toBeUndefined()
    expect(electronAuthenticator('win32')).toBeUndefined()
    const auth = electronAuthenticator('darwin')!
    expect(auth.touchId()).toBe(true)
    h.canTouch = false
    expect(auth.touchId()).toBe(false)
    expect(await auth.prompt('show your passwords')).toBe(true)
    expect(h.touch).toHaveBeenLastCalledWith('show your passwords')
    h.touch.mockRejectedValueOnce(new Error('cancelled'))
    expect(await auth.prompt('x')).toBe(false)
  })

  it('checks the login password with dscl on a terminal of its own — never as an argument', async () => {
    const auth = electronAuthenticator('darwin')!
    const ok = auth.password('s3cret pass')
    await vi.waitFor(() => expect(h.spawned).toHaveLength(1))
    expect(h.spawned).toEqual([{ file: '/usr/bin/dscl', args: ['/Local/Default', '-authonly', expect.any(String)], env: { PATH: '/usr/bin:/bin' } }])
    expect(JSON.stringify(h.spawned)).not.toContain('s3cret')
    last.data!('Pass')
    expect(last.written).toEqual([])
    last.data!('word: ')
    last.data!('\r\n')
    expect(last.written).toEqual(['s3cret pass\r']) // typed once
    last.exit!({ exitCode: 0 })
    expect(await ok).toBe(true)

    const wrong = checkLoginPassword('nope', 'robin')
    await vi.waitFor(() => expect(h.spawned).toHaveLength(2))
    last.data!('Password:')
    last.exit!({ exitCode: 255 })
    expect(await wrong).toBe(false)
    // dscl ended before it asked: nothing was checked
    const early = checkLoginPassword('x', 'robin')
    await vi.waitFor(() => expect(h.spawned).toHaveLength(3))
    last.exit!({ exitCode: 0 })
    expect(await early).toBe(false)
  })

  it('refuses at once what no login password can be, a dscl that won’t start, or one that hangs', async () => {
    expect(await checkLoginPassword('', 'robin')).toBe(false)
    expect(await checkLoginPassword('a\nb', 'robin')).toBe(false)
    expect(h.spawned).toEqual([])
    const broken = () => {
      throw new Error('no pty')
    }
    expect(await checkLoginPassword('x', 'robin', broken)).toBe(false)
    const hanging = checkLoginPassword('x', 'robin', undefined, 50)
    await vi.waitFor(() => expect(h.spawned).toHaveLength(1))
    expect(await hanging).toBe(false)
    expect(last.killed).toBe(true)
  })
})
