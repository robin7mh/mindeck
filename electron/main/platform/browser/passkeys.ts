import type { Session } from 'electron'

/**
 * Passkeys: on macOS and Linux Electron answers no page's passkey request. It has no passkey
 * sheet, and Apple keeps iCloud's passkeys (Apple Passwords) to Safari, to browsers it
 * approved and to apps that a site names itself (app.configureWebAuthn). Unanswered, the
 * request hangs for good — past its own timeout — and "Sign in with a passkey" spins forever.
 *
 * So every page and frame gets the Permissions Policy that turns Web Authentication off:
 * Chromium itself then refuses at once (NotAllowedError), as for any page that turns it off,
 * and the sites offer the password, a code or the phone's prompt instead. Nothing in the
 * page is changed — PublicKeyCredential stays as Chrome has it. On Windows, Windows Hello
 * answers passkey requests itself: there they stay.
 */
const NO_PASSKEYS = 'publickey-credentials-get=(), publickey-credentials-create=()'

/** A document's response headers with Web Authentication turned off — after the page's own policy, so it wins. */
export function withoutPasskeys(headers: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  const policy: string[] = []
  for (const [name, values] of Object.entries(headers)) {
    if (name.toLowerCase() === 'permissions-policy') policy.push(...values)
    else out[name] = values
  }
  out['Permissions-Policy'] = [[...policy, NO_PASSKEYS].join(', ')]
  return out
}

/** Pages and frames of this profile refuse passkey requests at once (not on Windows). */
export function refusePasskeys(ses: Session, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32') return
  ses.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
    if (details.resourceType !== 'mainFrame' && details.resourceType !== 'subFrame') return callback({})
    callback({ responseHeaders: withoutPasskeys(details.responseHeaders ?? {}) })
  })
}
