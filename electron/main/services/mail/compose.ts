import { randomUUID } from 'node:crypto'
import { Marked } from 'marked'
import MailComposer from 'nodemailer/lib/mail-composer'
import sanitizeHtml from 'sanitize-html'
import type { MailAddress, MailDraftKind, MailQuote } from '@shared/types/mail'
import { REMOTE_SRC } from './parse'

/** A reply's subject: "Re: " once — "AW:", "Antw:", "SV:" from other mail programs count as one. */
export function replySubject(subject: string): string {
  const s = subject.trim()
  return /^(re|aw|antw|sv|vs)\s*:/i.test(s) ? s : `Re: ${s}`
}

export function forwardSubject(subject: string): string {
  const s = subject.trim()
  return /^(fwd?|wg|tr)\s*:/i.test(s) ? s : `Fwd: ${s}`
}

/** Addresses once each (case aside), the first spelling kept. */
export function uniqueAddresses(list: MailAddress[]): MailAddress[] {
  const seen = new Set<string>()
  return list.filter((a) => {
    const key = a.address.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** What a reply goes to — the sender (their Reply-To, if they give one); to all: everyone else too, never oneself. A reply to one's own mail goes to its recipients. */
export function replyRecipients(
  original: { from?: MailAddress; to: MailAddress[]; cc: MailAddress[]; replyTo: MailAddress[] },
  kind: 'reply' | 'replyAll',
  own: (address: string) => boolean
): { to: MailAddress[]; cc: MailAddress[] } {
  const mine = !!original.from && own(original.from.address)
  const primary = mine ? original.to : original.replyTo.length ? original.replyTo : original.from ? [original.from] : []
  if (kind === 'reply') return { to: uniqueAddresses(primary), cc: [] }
  const to = uniqueAddresses([...primary, ...(mine ? [] : original.to)]).filter((a) => !own(a.address))
  const taken = new Set(to.map((a) => a.address.toLowerCase()))
  const cc = uniqueAddresses(original.cc).filter((a) => !own(a.address) && !taken.has(a.address.toLowerCase()))
  // A mail to oneself: the reply goes to oneself.
  return { to: to.length || cc.length ? to : uniqueAddresses(primary), cc }
}

/** In-Reply-To and References for a reply: the conversation's last 20 ids and the original's own. */
export function threadHeaders(original: { messageId?: string; references: string[] }): { inReplyTo?: string; references: string[] } {
  if (!original.messageId) return { references: original.references.slice(-20) }
  return { inReplyTo: original.messageId, references: [...original.references.filter((r) => r !== original.messageId).slice(-19), original.messageId] }
}

export function formatAddress(a: MailAddress): string {
  return a.name ? `${a.name} <${a.address}>` : a.address
}

function dateTime(ms: number, locale: 'de' | 'en', timeZone?: string): { date: string; time: string } {
  const at = new Date(ms)
  const tag = locale === 'de' ? 'de-DE' : 'en-US'
  return {
    date: at.toLocaleDateString(tag, locale === 'de' ? { day: '2-digit', month: '2-digit', year: 'numeric', timeZone } : { dateStyle: 'medium', timeZone }),
    time: at.toLocaleTimeString(tag, { hour: '2-digit', minute: '2-digit', timeZone })
  }
}

/** The line above a reply's quote, or a forward's header lines — in the app's language. */
export function quoteHeader(
  kind: Exclude<MailDraftKind, 'new'>,
  original: { from?: MailAddress; to: MailAddress[]; cc: MailAddress[]; subject: string; date?: number },
  locale: 'de' | 'en',
  timeZone?: string
): string {
  const { date, time } = dateTime(original.date ?? 0, locale, timeZone)
  const from = original.from ? formatAddress(original.from) : '—'
  const de = locale === 'de'
  if (kind !== 'forward') return de ? `Am ${date} um ${time} schrieb ${from}:` : `On ${date}, at ${time}, ${from} wrote:`
  const lines = [
    de ? '---------- Weitergeleitete Nachricht ----------' : '---------- Forwarded message ----------',
    `${de ? 'Von' : 'From'}: ${from}`,
    `${de ? 'Datum' : 'Date'}: ${date}, ${time}`,
    `${de ? 'Betreff' : 'Subject'}: ${original.subject}`,
    `${de ? 'An' : 'To'}: ${original.to.map(formatAddress).join(', ')}`
  ]
  if (original.cc.length) lines.push(`Cc: ${original.cc.map(formatAddress).join(', ')}`)
  return lines.join('\n')
}

/** Text quoted for a reply: "> " before each line. */
export function quoteText(text: string): string {
  return text
    .replace(/\s+$/, '')
    .split(/\r?\n/)
    .map((line) => (line.startsWith('>') ? `>${line}` : line ? `> ${line}` : '>'))
    .join('\n')
}

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Text as HTML: escaped, its lines kept. */
export function textHtml(text: string): string {
  return escapeHtml(text.replace(/\s+$/, '')).replace(/\r?\n/g, '<br>\n')
}

// Markdown as people write mail: a line break is one, HTML typed in shows as text.
const markdown = new Marked({ gfm: true, breaks: true, async: false })
markdown.use({ renderer: { html: ({ text }) => escapeHtml(text) } })

/** What the user wrote, as HTML (Markdown), made safe: links to the web and mail only. */
export function markdownHtml(text: string): string {
  const html = markdown.parse(text.replace(/\s+$/, '')) as string
  return sanitizeHtml(html, {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, 'del', 'h1', 'h2'],
    allowedAttributes: { a: ['href'], ol: ['start'], code: ['class'] },
    allowedSchemes: ['http', 'https', 'mailto']
  })
}

/** The original's safe HTML as it goes out in a quote: its remote images as they were (the recipient's program decides). */
export function outgoingHtml(html: string): string {
  return html.replace(new RegExp(`(<img\\b[^>]*?)\\s${REMOTE_SRC}="([^"]*)"`, 'gi'), '$1 src="$2"')
}

/** A quote as the mail carries it: the header and the original, its HTML if it had some. */
export interface OutgoingQuote extends MailQuote {
  html?: string
}

export interface MimeInput {
  from: MailAddress
  to: MailAddress[]
  cc: MailAddress[]
  bcc: MailAddress[]
  subject: string
  text: string
  kind: MailDraftKind
  quote?: OutgoingQuote
  inReplyTo?: string
  references: string[]
  messageId: string
  date: Date
  attachments: { filename: string; contentType: string; content: Buffer }[]
  /** Bcc in the headers too (the copy in Sent, a draft) — never in what goes to the recipients. */
  keepBcc?: boolean
}

const BODY_STYLE = 'font-family:-apple-system,BlinkMacSystemFont,&quot;Segoe UI&quot;,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5'
const CITE_STYLE = 'margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex'

/** The text part: what was written, then the quote ("> " in a reply, as it is in a forward). */
export function mimeText(input: Pick<MimeInput, 'text' | 'kind' | 'quote'>): string {
  const own = input.text.replace(/\s+$/, '')
  if (!input.quote) return `${own}\n`
  const quoted = input.kind === 'forward' ? input.quote.text.replace(/\s+$/, '') : quoteText(input.quote.text)
  return `${own}\n\n${input.quote.header}\n${quoted}\n`
}

/** The HTML part: what was written (Markdown), then the quote — a reply's cited, a forward's below its header. */
export function mimeHtml(input: Pick<MimeInput, 'text' | 'kind' | 'quote'>): string {
  let body = markdownHtml(input.text)
  if (input.quote) {
    const original = input.quote.html ?? textHtml(input.quote.text)
    const header = `<div>${textHtml(input.quote.header)}</div>`
    body += input.kind === 'forward' ? `<br>${header}<br><div>${original}</div>` : `<br>${header}<blockquote type="cite" style="${CITE_STYLE}">${original}</blockquote>`
  }
  return `<html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"></head><body><div style="${BODY_STYLE}">${body}</div></body></html>`
}

/** A Message-ID in the sender's own domain. */
export function newMessageId(from: string): string {
  const domain = from.split('@')[1]?.toLowerCase() || 'mindeck.invalid'
  return `<${randomUUID()}@${domain}>`
}

/** The finished mail: text and HTML (multipart/alternative), its attachments, the reply's headers. */
export async function buildMime(input: MimeInput): Promise<Buffer> {
  const node = new MailComposer({
    from: { name: input.from.name ?? '', address: input.from.address },
    to: input.to.map((a) => ({ name: a.name ?? '', address: a.address })),
    cc: input.cc.map((a) => ({ name: a.name ?? '', address: a.address })),
    bcc: input.bcc.map((a) => ({ name: a.name ?? '', address: a.address })),
    subject: input.subject,
    text: mimeText(input),
    html: mimeHtml(input),
    messageId: input.messageId,
    date: input.date,
    inReplyTo: input.inReplyTo,
    references: input.references.length ? input.references : undefined,
    attachments: input.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: a.content })),
    headers: { 'X-Mailer': 'Mindeck' }
  }).compile()
  node.keepBcc = !!input.keepBcc
  return node.build()
}
