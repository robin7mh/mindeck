import type { Router } from './router'
import type { PasswordService } from '../main/services/passwords/PasswordService'

/** Binds the passwords:* contract channels (the desktop's password manager) to PasswordService. */
export function registerPasswordsIpc(router: Router, passwords: PasswordService): void {
  router.register('passwords:status', () => passwords.status())
  router.register('passwords:unlock', ({ password }) => passwords.unlock(password))
  router.register('passwords:lock', () => passwords.lock())
  router.register('passwords:list', () => passwords.list())
  router.register('passwords:get', ({ id }) => passwords.get(id))
  router.register('passwords:save', (input) => passwords.save(input))
  router.register('passwords:remove', ({ id }) => passwords.remove(id))
  router.register('passwords:restore', ({ id }) => passwords.restore(id))
  router.register('passwords:purge', ({ id }) => passwords.purge(id))
  router.register('passwords:codes', () => passwords.codes())
  router.register('passwords:import', ({ csv }) => passwords.import(csv))
  router.register('passwords:export', () => passwords.export())
  router.register('passwords:prompts', () => passwords.prompts())
  router.register('passwords:fill', ({ tabId, id }) => passwords.fill(tabId, id))
  router.register('passwords:answer', ({ id, answer }) => passwords.answerOffer(id, answer))
  router.register('passwords:dismiss', ({ tabId }) => passwords.dismissLogin(tabId))
}
