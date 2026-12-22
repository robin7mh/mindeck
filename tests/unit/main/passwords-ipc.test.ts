import { describe, expect, it, vi } from 'vitest'
import { Router } from '../../../electron/ipc/router'
import { registerPasswordsIpc } from '../../../electron/ipc/passwords.ipc'
import type { PasswordService } from '../../../electron/main/services/passwords/PasswordService'

/** Any method call answers with its name — enough to see which one ran with what. */
const recorder = () =>
  new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
    get: (target, key: string) => (target[key] ??= vi.fn((...args: unknown[]) => ({ called: key, args })))
  })

describe('passwords channels', () => {
  const ipc = { transport: 'ipc' as const }
  const login = { title: 'GitHub', urls: ['https://github.com'], username: 'robin', password: 'pw', notes: '' }

  it('reach the password service with validated payloads', async () => {
    const router = new Router()
    registerPasswordsIpc(router, recorder() as unknown as PasswordService)
    const calls: [string, unknown, string, unknown[]][] = [
      ['passwords:status', undefined, 'status', []],
      ['passwords:unlock', {}, 'unlock', [undefined]],
      ['passwords:unlock', { password: 'mac' }, 'unlock', ['mac']],
      ['passwords:lock', undefined, 'lock', []],
      ['passwords:list', undefined, 'list', []],
      ['passwords:get', { id: 'a' }, 'get', ['a']],
      ['passwords:save', login, 'save', [login]],
      ['passwords:save', { ...login, id: 'a', otp: 'KEY' }, 'save', [{ ...login, id: 'a', otp: 'KEY' }]],
      ['passwords:remove', { id: 'a' }, 'remove', ['a']],
      ['passwords:restore', { id: 'a' }, 'restore', ['a']],
      ['passwords:purge', { id: 'a' }, 'purge', ['a']],
      ['passwords:codes', undefined, 'codes', []],
      ['passwords:import', { csv: 'a,b' }, 'import', ['a,b']],
      ['passwords:export', undefined, 'export', []],
      ['passwords:prompts', undefined, 'prompts', []],
      ['passwords:fill', { tabId: 't', id: 'a' }, 'fill', ['t', 'a']],
      ['passwords:answer', { id: 'o', answer: 'never' }, 'answerOffer', ['o', 'never']],
      ['passwords:dismiss', { tabId: 't' }, 'dismissLogin', ['t']]
    ]
    for (const [channel, payload, method, args] of calls) {
      expect(await router.dispatch(channel, payload, ipc), channel).toEqual({ ok: true, data: { called: method, args } })
    }
    expect(await router.dispatch('passwords:answer', { id: 'o', answer: 'maybe' }, ipc)).toMatchObject({ ok: false, error: { code: 'bad-request' } })
    expect(await router.dispatch('passwords:save', { ...login, urls: 'https://github.com' }, ipc)).toMatchObject({ ok: false, error: { code: 'bad-request' } })
    expect(await router.dispatch('passwords:fill', { tabId: '', id: 'a' }, ipc)).toMatchObject({ ok: false, error: { code: 'bad-request' } })
  })

  it('never answer a paired device — the passwords stay on the desktop', async () => {
    const router = new Router()
    registerPasswordsIpc(router, recorder() as unknown as PasswordService)
    for (const channel of ['passwords:list', 'passwords:get', 'passwords:export', 'passwords:unlock']) {
      const res = await router.dispatch(channel, channel === 'passwords:get' ? { id: 'a' } : undefined, { transport: 'remote', deviceId: 'phone', role: 'admin' })
      expect(res, channel).toMatchObject({ ok: false })
    }
  })
})
