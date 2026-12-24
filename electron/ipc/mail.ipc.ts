import type { Router } from './router'
import type { MailService } from '../main/services/mail/MailService'

/** Binds the mail:* contract channels to MailService (who may call which: CHANNEL_ACCESS). */
export function registerMailIpc(router: Router, mail: MailService): void {
  router.register('mail:accounts', () => mail.accounts())
  router.register('mail:discover', ({ email }) => mail.discover(email))
  router.register('mail:addAccount', (input) => mail.addAccount(input))
  router.register('mail:updateAccount', (update) => mail.updateAccount(update))
  router.register('mail:removeAccount', ({ id }) => mail.removeAccount(id))
  router.register('mail:sync', ({ accountId, folder }) => mail.syncNow(accountId, folder))
  router.register('mail:folders', ({ accountId }) => mail.folders(accountId))
  router.register('mail:list', (req) => mail.list(req))
  router.register('mail:thread', ({ id }) => mail.thread(id))
  router.register('mail:message', ({ id, images }) => mail.message(id, images))
  router.register('mail:flag', ({ ids, seen, flagged }) => mail.flag(ids, seen, flagged))
  router.register('mail:move', ({ ids, to }) => mail.move(ids, to))
  router.register('mail:search', ({ query, accountId }) => mail.search(query, accountId))
  router.register('mail:attachment', ({ id, part, action }) => mail.attachment(id, part, action))
  router.register('mail:allowImages', ({ address }) => mail.allowImages(address))
}
