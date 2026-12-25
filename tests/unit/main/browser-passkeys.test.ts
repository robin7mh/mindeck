import { describe, expect, it, vi } from 'vitest'
import { refusePasskeys, withoutPasskeys } from '../../../electron/main/platform/browser/passkeys'

type Listener = (details: { resourceType: string; responseHeaders?: Record<string, string[]> }, cb: (r: unknown) => void) => void

const profile = () => {
  const p = { listener: undefined as Listener | undefined, webRequest: { onHeadersReceived: vi.fn((_filter: unknown, fn: Listener) => (p.listener = fn)) } }
  return p
}

describe('passkeys in the browser', () => {
  it('turns Web Authentication off after the page’s own policy, so the page can’t turn it back on', () => {
    expect(withoutPasskeys({ 'content-type': ['text/html'] })).toEqual({
      'content-type': ['text/html'],
      'Permissions-Policy': ['publickey-credentials-get=(), publickey-credentials-create=()']
    })
    expect(withoutPasskeys({ 'permissions-policy': ['publickey-credentials-get=(self)', 'camera=()'], 'x-frame-options': ['DENY'] })).toEqual({
      'x-frame-options': ['DENY'],
      'Permissions-Policy': ['publickey-credentials-get=(self), camera=(), publickey-credentials-get=(), publickey-credentials-create=()']
    })
  })

  it('changes the documents of pages and frames only — and nothing on Windows, where Windows Hello answers', () => {
    const p = profile()
    refusePasskeys(p as never, 'darwin')
    expect(p.webRequest.onHeadersReceived).toHaveBeenCalledWith({ urls: ['http://*/*', 'https://*/*'] }, expect.any(Function))
    const answer = (resourceType: string, responseHeaders?: Record<string, string[]>) => {
      const cb = vi.fn()
      p.listener!({ resourceType, responseHeaders }, cb)
      return cb.mock.calls[0][0]
    }
    expect(answer('mainFrame', { a: ['1'] })).toEqual({ responseHeaders: { a: ['1'], 'Permissions-Policy': ['publickey-credentials-get=(), publickey-credentials-create=()'] } })
    expect(answer('subFrame')).toEqual({ responseHeaders: { 'Permissions-Policy': ['publickey-credentials-get=(), publickey-credentials-create=()'] } })
    expect(answer('script', { a: ['1'] })).toEqual({})

    const windows = profile()
    refusePasskeys(windows as never, 'win32')
    expect(windows.webRequest.onHeadersReceived).not.toHaveBeenCalled()
    const here = profile()
    refusePasskeys(here as never)
    expect(here.webRequest.onHeadersReceived).toHaveBeenCalledTimes(process.platform === 'win32' ? 0 : 1)
  })
})
