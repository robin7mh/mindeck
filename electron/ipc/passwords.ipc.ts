import type { CallContext, Router } from './router'
import type { PasswordService } from '../main/services/passwords/PasswordService'

function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

/** Who asks: the desktop app (undefined), or the paired device the call came from. */
function deviceOf(ctx: CallContext): string | undefined {
  if (ctx.transport !== 'remote') return undefined
  if (!ctx.deviceId) throw coded('passwords-no-device', 'The passwords need to know which device asks')
  return ctx.deviceId
}

/**
 * Binds the passwords:* contract channels to PasswordService — for the desktop
 * app, and for the owner's phones (admin devices), each with its own unlock.
 */
export function registerPasswordsIpc(router: Router, passwords: PasswordService): void {
  router.register('passwords:status', (_, ctx) => passwords.status(deviceOf(ctx)))
  router.register('passwords:unlock', ({ password, key }, ctx) => {
    const device = deviceOf(ctx)
    if (key === undefined) return passwords.unlock(password, device)
    if (device === undefined) throw coded('passwords-touch-id', 'The desktop app opens the passwords with Touch ID or the Mac’s password')
    return passwords.unlockWithKey(key, device)
  })
  router.register('passwords:enroll', ({ password }, ctx) => {
    const device = deviceOf(ctx)
    if (device === undefined) throw coded('passwords-desktop', 'The desktop app needs no setting up')
    return passwords.enroll(password, device)
  })
  router.register('passwords:devices', () => passwords.devices())
  router.register('passwords:forgetDevice', ({ id }, ctx) => {
    const device = deviceOf(ctx)
    return passwords.forgetDevice(device ?? id ?? '', device)
  })
  router.register('passwords:lock', (_, ctx) => passwords.lock(deviceOf(ctx)))
  router.register('passwords:list', (_, ctx) => passwords.list(deviceOf(ctx)))
  router.register('passwords:get', ({ id }, ctx) => passwords.get(id, deviceOf(ctx)))
  router.register('passwords:readMany', ({ ids }, ctx) => passwords.readMany(ids, deviceOf(ctx)))
  router.register('passwords:put', ({ entry, expected }, ctx) => passwords.put(entry, expected, deviceOf(ctx)))
  router.register('passwords:save', (input, ctx) => passwords.save(input, deviceOf(ctx)))
  router.register('passwords:remove', ({ id }, ctx) => passwords.remove(id, deviceOf(ctx)))
  router.register('passwords:restore', ({ id }, ctx) => passwords.restore(id, deviceOf(ctx)))
  router.register('passwords:purge', ({ id }, ctx) => passwords.purge(id, deviceOf(ctx)))
  router.register('passwords:codes', (_, ctx) => passwords.codes(deviceOf(ctx)))
  router.register('passwords:import', ({ csv }) => passwords.import(csv))
  router.register('passwords:export', () => passwords.export())
  router.register('passwords:prompts', () => passwords.prompts())
  router.register('passwords:fill', ({ tabId, id }) => passwords.fill(tabId, id))
  router.register('passwords:answer', ({ id, answer }) => passwords.answerOffer(id, answer))
  router.register('passwords:dismiss', ({ tabId }) => passwords.dismissLogin(tabId))
}
