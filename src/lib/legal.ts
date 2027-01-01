import type { Locale } from '@/lib/i18n'

/**
 * The legal side of Mindeck in one place: which terms the app shows at sign-up, where the legal
 * pages live on the website, and how buyers reach support.
 */

/**
 * The version of the terms the sign-up shows (sent as `termsVersion`; the cloud stores it with the
 * consent). Raise it whenever the terms on the website change.
 */
export const TERMS_VERSION = '2027-01-01'

/** Where buyers reach a person (Impressum, About, the error texts that say "contact support"). */
export const SUPPORT_EMAIL = 'support@mindeck.de'

/** The website, when the cloud hasn't named it (dev builds, before the first connection). */
export const WEBSITE = 'https://mindeck.de'

export type LegalPage = 'imprint' | 'privacy' | 'terms' | 'withdrawal'

/** A legal page of the website in the UI's language: German at the root, English under /en. */
export function legalUrl(page: LegalPage, locale: Locale, webUrl: string = WEBSITE): string {
  return `${webUrl.replace(/\/+$/, '')}${locale === 'en' ? '/en' : ''}/${page}`
}

/** The website's form to withdraw from a purchase (§ 356a BGB). */
export function withdrawUrl(locale: Locale, webUrl: string = WEBSITE): string {
  return `${webUrl.replace(/\/+$/, '')}${locale === 'en' ? '/en' : ''}/withdraw`
}

/** The account page of the website, where the user signs in to manage account and license. */
export function accountUrl(locale: Locale, webUrl: string = WEBSITE): string {
  return `${webUrl.replace(/\/+$/, '')}${locale === 'en' ? '/en' : ''}/account`
}
