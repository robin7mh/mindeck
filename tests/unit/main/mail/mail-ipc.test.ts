import { describe, expect, it, vi } from 'vitest'
import { Router } from '../../../../electron/ipc/router'
import { registerMailIpc } from '../../../../electron/ipc/mail.ipc'
import type { MailAssist } from '../../../../electron/main/services/mail/assist'
import type { MailService } from '../../../../electron/main/services/mail/MailService'

/** Any method call answers with its name — enough to see which one ran with what. */
const recorder = () =>
  new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
    get: (target, key: string) => (target[key] ??= vi.fn((...args: unknown[]) => ({ called: key, args })))
  })

describe('mail channels', () => {
  const ipc = { transport: 'ipc' as const }
  const imap = { host: 'imap.example.com', port: 993, security: 'tls' as const }
  const smtp = { host: 'smtp.example.com', port: 587, security: 'starttls' as const }

  it('reach the mail service with validated payloads', async () => {
    const router = new Router()
    registerMailIpc(router, recorder() as unknown as MailService, recorder() as unknown as MailAssist)
    const input = { email: 'max@example.com', password: 'app-pw', name: 'Max', username: 'max', imap, smtp }
    const calls: [string, unknown, string, unknown[]][] = [
      ['mail:accounts', undefined, 'accounts', []],
      ['mail:discover', { email: 'max@example.com' }, 'discover', ['max@example.com']],
      ['mail:addAccount', input, 'addAccount', [input]],
      ['mail:updateAccount', { id: 'a', name: 'Arbeit' }, 'updateAccount', [{ id: 'a', name: 'Arbeit' }]],
      ['mail:signIn', { provider: 'google', email: 'max@gmail.com' }, 'signIn', [{ provider: 'google', email: 'max@gmail.com' }]],
      ['mail:cancelSignIn', undefined, 'cancelSignIn', []],
      ['mail:removeAccount', { id: 'a' }, 'removeAccount', ['a']],
      ['mail:sync', undefined, 'syncNow', [undefined, undefined]],
      ['mail:sync', { accountId: 'a', folder: 'INBOX' }, 'syncNow', ['a', 'INBOX']],
      ['mail:folders', { accountId: 'a' }, 'folders', ['a']],
      ['mail:list', { accountId: 'all', role: 'inbox', before: 5, limit: 50 }, 'list', [{ accountId: 'all', role: 'inbox', before: 5, limit: 50 }]],
      ['mail:thread', { id: 'm' }, 'thread', ['m']],
      ['mail:message', { id: 'm', images: true }, 'message', ['m', true]],
      ['mail:flag', { ids: ['m'], seen: true }, 'flag', [['m'], true, undefined]],
      ['mail:move', { ids: ['m'], to: { folder: 'Rechnungen' } }, 'move', [['m'], { folder: 'Rechnungen' }]],
      ['mail:list', { accountId: 'a', before: 5, beforeId: 'm' }, 'list', [{ accountId: 'a', before: 5, beforeId: 'm' }]],
      ['mail:delete', { ids: ['m'] }, 'remove', [['m']]],
      ['mail:search', { query: 'rechnung', accountId: 'a' }, 'search', ['rechnung', 'a']],
      ['mail:attachment', { id: 'm', part: '0', action: 'save' }, 'attachment', ['m', '0', 'save']],
      ['mail:allowImages', { address: 'news@shop.example' }, 'allowImages', ['news@shop.example']],
      ['mail:compose', { reply: { id: 'm', kind: 'replyAll' } }, 'compose', [{ reply: { id: 'm', kind: 'replyAll' } }]],
      ['mail:saveDraft', { id: 'd', to: [{ name: 'Lena', address: 'lena@example.org' }], quote: null, close: true }, 'saveDraft', [{ id: 'd', to: [{ name: 'Lena', address: 'lena@example.org' }], quote: null, close: true }]],
      ['mail:attach', { draftId: 'd', filename: 'a.pdf', contentType: 'application/pdf', data: 'JVBERg==' }, 'attach', ['d', 'a.pdf', 'application/pdf', 'JVBERg==', undefined]],
      ['mail:attachPiece', { draftId: 'd', upload: 'u', offset: 4, data: 'JVBERg==' }, 'attachPiece', ['d', 'u', 4, 'JVBERg==']],
      ['mail:attachFile', { draftId: 'd', path: '/Users/max/a.pdf' }, 'attachFile', ['d', '/Users/max/a.pdf']],
      ['mail:discardDraft', { id: 'd' }, 'discardDraft', ['d']],
      ['mail:send', { id: 'd', subject: 'Hallo' }, 'send', [{ id: 'd', subject: 'Hallo' }]],
      ['mail:undoSend', { id: 'd' }, 'undoSend', ['d']],
      ['mail:outbox', undefined, 'outbox', []],
      ['mail:contacts', { query: 'le', limit: 5 }, 'contacts', ['le', 5]],
      ['mail:updateAccount', { id: 'a', signature: '' }, 'updateAccount', [{ id: 'a', signature: '' }]],
      ['mail:attachmentRead', { id: 'm', part: '0' }, 'attachmentRead', ['m', '0', undefined]],
      ['mail:attachmentRead', { id: 'm', part: '1', offset: 4194304 }, 'attachmentRead', ['m', '1', 4194304]],
      ['mail:pushSettings', undefined, 'pushSettings', []],
      ['mail:agents', undefined, 'agents', []],
      ['mail:setAgent', { agent: 'codex', on: true }, 'setAgent', ['codex', true]],
      ['mail:rules', undefined, 'rules', []],
      ['mail:setRule', { from: '@kunde.example', projectId: null }, 'setRule', ['@kunde.example', null]],
      ['mail:projects', { projectId: 'p' }, 'projectMail', ['p', undefined]],
      ['mail:summary', { id: 'm' }, 'summary', ['m']],
      ['mail:draftReply', { id: 'm', wish: 'kurz' }, 'reply', ['m', 'kurz']],
      ['mail:cancelAssist', { id: 'm' }, 'cancel', ['m']],
      ['mail:note', { id: 'm' }, 'note', ['m']],
      ['mail:setPushSettings', { content: true }, 'setPushSettings', [{ content: true }]]
    ]
    for (const [channel, payload, method, args] of calls) {
      expect(await router.dispatch(channel, payload, ipc), channel).toEqual({ ok: true, data: { called: method, args } })
    }
    const bad: [string, unknown][] = [
      ['mail:addAccount', { ...input, imap: { host: 'imap.example.com; rm', port: 993, security: 'tls' } }],
      ['mail:addAccount', { ...input, smtp: { ...smtp, security: 'none' } }],
      ['mail:addAccount', { ...input, email: 'not-an-address' }],
      ['mail:list', { accountId: 'a', limit: 500 }],
      ['mail:signIn', { provider: 'yahoo' }],
      ['mail:setAgent', { agent: 'evil', on: true }],
      ['mail:setRule', { from: 'kunde', projectId: 'p' }],
      ['mail:move', { ids: [], to: 'archive' }],
      ['mail:delete', { ids: [] }],
      ['mail:move', { ids: ['m'], to: 'spam' }],
      ['mail:attachment', { id: 'm', part: '../x', action: 'open' }],
      ['mail:search', { query: '   ' }],
      ['mail:saveDraft', { id: 'd', to: [{ address: 'kein-at' }] }],
      ['mail:saveDraft', { id: 'd', subject: 'x'.repeat(999) }],
      ['mail:saveDraft', { id: 'd', quote: { header: 'x', text: 'y' } }],
      ['mail:attach', { draftId: 'd', filename: 'a', data: 'nicht base64!' }],
      ['mail:attachPiece', { draftId: 'd', upload: 'u', offset: -1, data: 'eA==' }],
      ['mail:attach', { draftId: 'd', filename: 'a', contentType: 'text/html; x', data: '' }],
      ['mail:compose', { reply: { id: 'm', kind: 'reply-to-all' } }],
      ['mail:contacts', { query: 'x', limit: 100 }],
      ['mail:attachmentRead', { id: 'm', part: '0', offset: -1 }],
      ['mail:setPushSettings', { content: 'yes' }]
    ]
    for (const [channel, payload] of bad) expect(await router.dispatch(channel, payload, ipc), channel).toMatchObject({ ok: false, error: { code: 'bad-request' } })
  })
})
