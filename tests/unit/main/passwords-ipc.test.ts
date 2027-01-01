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
  const phone = { transport: 'remote' as const, deviceId: 'phone', role: 'admin' as const }
  const login = { title: 'GitHub', urls: ['https://github.com'], username: 'robin', password: 'pw', notes: '' }

  it('reach the password service with validated payloads', async () => {
    const router = new Router()
    registerPasswordsIpc(router, recorder() as unknown as PasswordService)
    const calls: [string, unknown, string, unknown[]][] = [
      ['passwords:status', undefined, 'status', [undefined]],
      ['passwords:unlock', {}, 'unlock', [undefined, undefined]],
      ['passwords:unlock', { password: 'mac' }, 'unlock', ['mac', undefined]],
      ['passwords:devices', undefined, 'devices', []],
      ['passwords:forgetDevice', { id: 'phone' }, 'forgetDevice', ['phone', undefined]],
      ['passwords:forgetDevice', {}, 'forgetDevice', ['', undefined]],
      ['passwords:lock', undefined, 'lock', [undefined]],
      ['passwords:list', undefined, 'list', [undefined]],
      ['passwords:get', { id: 'a' }, 'get', ['a', undefined]],
      ['passwords:save', login, 'save', [login, undefined]],
      ['passwords:save', { ...login, id: 'a', otp: 'KEY' }, 'save', [{ ...login, id: 'a', otp: 'KEY' }, undefined]],
      ['passwords:remove', { id: 'a' }, 'remove', ['a', undefined]],
      ['passwords:restore', { id: 'a' }, 'restore', ['a', undefined]],
      ['passwords:purge', { id: 'a' }, 'purge', ['a', undefined]],
      ['passwords:codes', undefined, 'codes', [undefined]],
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
    // The desktop opens with Touch ID or the Mac's password — a device key is a phone's, and setting up is a phone's.
    expect(await router.dispatch('passwords:unlock', { key: 'k' }, ipc)).toMatchObject({ ok: false, error: { code: 'passwords-touch-id' } })
    expect(await router.dispatch('passwords:enroll', { password: 'mac' }, ipc)).toMatchObject({ ok: false, error: { code: 'passwords-desktop' } })
  })

  it('answer the owner’s phone as itself — its own unlock, its own key, only its own access to take back', async () => {
    const router = new Router()
    registerPasswordsIpc(router, recorder() as unknown as PasswordService)
    const calls: [string, unknown, string, unknown[]][] = [
      ['passwords:status', undefined, 'status', ['phone']],
      ['passwords:readMany', { ids: ['a'] }, 'readMany', [['a'], 'phone']],
      ['passwords:put', { entry: { id: 'a', title: 'A', urls: [], username: 'u', password: 'p', notes: '', created: 1, updated: 2 }, expected: '1:0' }, 'put', [{ id: 'a', title: 'A', urls: [], username: 'u', password: 'p', notes: '', created: 1, updated: 2 }, '1:0', 'phone']],
      ['passwords:enroll', { password: 'mac' }, 'enroll', ['mac', 'phone']],
      ['passwords:unlock', { key: 'k' }, 'unlockWithKey', ['k', 'phone']],
      ['passwords:unlock', { password: 'mac' }, 'unlock', ['mac', 'phone']],
      ['passwords:forgetDevice', { id: 'someone-else' }, 'forgetDevice', ['phone', 'phone']],
      ['passwords:lock', undefined, 'lock', ['phone']],
      ['passwords:list', undefined, 'list', ['phone']],
      ['passwords:get', { id: 'a' }, 'get', ['a', 'phone']],
      ['passwords:save', login, 'save', [login, 'phone']],
      ['passwords:remove', { id: 'a' }, 'remove', ['a', 'phone']],
      ['passwords:restore', { id: 'a' }, 'restore', ['a', 'phone']],
      ['passwords:purge', { id: 'a' }, 'purge', ['a', 'phone']],
      ['passwords:codes', undefined, 'codes', ['phone']]
    ]
    for (const [channel, payload, method, args] of calls) {
      expect(await router.dispatch(channel, payload, phone), channel).toEqual({ ok: true, data: { called: method, args } })
    }
    // A call that says no device: refused, never taken for the desktop.
    expect(await router.dispatch('passwords:list', undefined, { transport: 'remote', role: 'admin' })).toMatchObject({ ok: false, error: { code: 'passwords-no-device' } })
  })

  it('never answer a team member’s device, and keep import, export, the device list and the browser’s bars on the desktop', async () => {
    const router = new Router()
    registerPasswordsIpc(router, recorder() as unknown as PasswordService)
    for (const channel of ['passwords:list', 'passwords:get', 'passwords:unlock', 'passwords:enroll']) {
      const payload = channel === 'passwords:get' ? { id: 'a' } : channel === 'passwords:enroll' ? { password: 'mac' } : undefined
      const res = await router.dispatch(channel, payload, { transport: 'remote', deviceId: 'team', role: 'member' })
      expect(res, channel).toMatchObject({ ok: false, error: { code: 'admin-only' } })
    }
    for (const channel of ['passwords:export', 'passwords:import', 'passwords:devices', 'passwords:prompts', 'passwords:fill']) {
      const res = await router.dispatch(channel, undefined, phone)
      expect(res, channel).toMatchObject({ ok: false, error: { code: 'desktop-only' } })
    }
  })
})
