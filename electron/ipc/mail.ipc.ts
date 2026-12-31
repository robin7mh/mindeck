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
  router.register('mail:delete', ({ ids }) => mail.remove(ids))
  router.register('mail:search', ({ query, accountId }) => mail.search(query, accountId))
  router.register('mail:attachment', ({ id, part, action }) => mail.attachment(id, part, action))
  router.register('mail:attachmentRead', ({ id, part, offset }) => mail.attachmentRead(id, part, offset))
  router.register('mail:allowImages', ({ address }) => mail.allowImages(address))
  router.register('mail:pushSettings', () => mail.pushSettings())
  router.register('mail:setPushSettings', (update) => mail.setPushSettings(update))
  router.register('mail:compose', (req) => mail.compose(req))
  router.register('mail:saveDraft', (update) => mail.saveDraft(update))
  router.register('mail:attach', ({ draftId, filename, contentType, data }) => mail.attach(draftId, filename, contentType, data))
  router.register('mail:attachFile', ({ draftId, path }) => mail.attachFile(draftId, path))
  router.register('mail:discardDraft', ({ id }) => mail.discardDraft(id))
  router.register('mail:send', (update) => mail.send(update))
  router.register('mail:undoSend', ({ id }) => mail.undoSend(id))
  router.register('mail:outbox', () => mail.outbox())
  router.register('mail:contacts', ({ query, limit }) => mail.contacts(query, limit))
}
