import { describe, expect, it } from 'vitest'
import { en } from '@/lib/i18n/en'
import { de } from '@/lib/i18n/de'
import { legalUrl, SUPPORT_EMAIL, TERMS_VERSION, WEBSITE, withdrawUrl } from '@/lib/legal'

describe('legal pages and support', () => {
  it('links each legal page in the UI’s language: German at the root, English under /en', () => {
    expect(legalUrl('imprint', 'de')).toBe(`${WEBSITE}/imprint`)
    expect(legalUrl('privacy', 'en')).toBe(`${WEBSITE}/en/privacy`)
    // The website the cloud names (staging, a self-hosted cloud), with or without a trailing slash.
    expect(legalUrl('terms', 'de', 'https://staging.mindeck.test/')).toBe('https://staging.mindeck.test/terms')
    expect(legalUrl('withdrawal', 'en', 'https://staging.mindeck.test')).toBe('https://staging.mindeck.test/en/withdrawal')
    expect(withdrawUrl('de')).toBe('https://mindeck.de/withdraw')
    expect(withdrawUrl('en', 'https://staging.mindeck.test/')).toBe('https://staging.mindeck.test/en/withdraw')
  })

  it('names one support address wherever the UI sends people to support', () => {
    for (const t of [en, de]) {
      expect(t.cloud.suspendedIntro).toContain(SUPPORT_EMAIL)
      expect(t.agents.aiErrors['ai-blocked']).toContain(SUPPORT_EMAIL)
      expect(t.settings.cloudBlocked).toContain(SUPPORT_EMAIL)
    }
    expect(TERMS_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/) // the cloud stores it with the consent
  })
})
