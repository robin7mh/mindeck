import type { OAuthClient, OAuthClients } from './oauth'

// Mindeck's registrations with Google and Microsoft (docs/RELEASE.md), baked in at build time from
// MINDECK_GOOGLE_CLIENT_ID / _SECRET and MINDECK_MICROSOFT_CLIENT_ID. Without one, "Sign in with …"
// isn't offered and the provider's hint says what works instead.
declare const __MINDECK_MAIL_CLIENTS__: OAuthClients | undefined

/** The `define` for a build (electron.vite.config.ts). */
export function mailClientsDefine(env: NodeJS.ProcessEnv = process.env): { __MINDECK_MAIL_CLIENTS__: string } {
  return { __MINDECK_MAIL_CLIENTS__: JSON.stringify(mailClients(env, undefined)) }
}

/** What the environment says (dev), else what was built in. */
export function mailClients(env: NodeJS.ProcessEnv = process.env, baked = typeof __MINDECK_MAIL_CLIENTS__ === 'undefined' ? undefined : __MINDECK_MAIL_CLIENTS__): OAuthClients {
  const google: OAuthClient | undefined = env.MINDECK_GOOGLE_CLIENT_ID ? { id: env.MINDECK_GOOGLE_CLIENT_ID, ...(env.MINDECK_GOOGLE_CLIENT_SECRET ? { secret: env.MINDECK_GOOGLE_CLIENT_SECRET } : {}) } : baked?.google
  const microsoft: OAuthClient | undefined = env.MINDECK_MICROSOFT_CLIENT_ID ? { id: env.MINDECK_MICROSOFT_CLIENT_ID } : baked?.microsoft
  return { ...(google ? { google } : {}), ...(microsoft ? { microsoft } : {}) }
}
