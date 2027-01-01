import { intlLocale } from '@/lib/i18n'

/** Today the time, yesterday "Yesterday", this week the day, else the date — as Apple Mail lists it. */
export function listDate(ms: number, now: number = Date.now()): string {
  const locale = intlLocale()
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0)
  const days = Math.round((day(now) - day(ms)) / 86_400_000)
  if (days <= 0) return new Date(ms).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  if (days === 1) {
    const text = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-1, 'day')
    return text[0].toUpperCase() + text.slice(1)
  }
  if (days < 7) return new Date(ms).toLocaleDateString(locale, { weekday: 'long' })
  return new Date(ms).toLocaleDateString(locale, { day: '2-digit', month: '2-digit', year: '2-digit' })
}
