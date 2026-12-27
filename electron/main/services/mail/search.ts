import type { CachedEnvelope } from './cache'

/** Lower case, accents off: "Müller" finds "muller" and "MÜLLER". */
export function fold(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
}

export function searchTerms(query: string): string[] {
  return fold(query).split(/\s+/).filter(Boolean)
}

/** Every word somewhere in the subject, the people or the first words of the text. */
export function matches(env: CachedEnvelope, terms: string[]): boolean {
  const people = [env.from, ...env.to, ...env.cc].flatMap((a) => (a ? [a.name ?? '', a.address] : []))
  const haystack = fold([env.subject, ...people, env.preview].join(' '))
  return terms.every((t) => haystack.includes(t))
}
