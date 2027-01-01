import sanitizeHtml from 'sanitize-html'
import type { MailAddress, MailAttachment } from '../types/mail'

/** A raw message as Mindeck shows it. */
export interface ParsedMessage {
  from?: MailAddress
  to: MailAddress[]
  cc: MailAddress[]
  bcc: MailAddress[]
  replyTo: MailAddress[]
  subject: string
  date?: number
  messageId?: string
  inReplyTo?: string
  references: string[]
  /** Safe HTML: remote images not loaded (`data-mindeck-src`), `cid:` images inlined; absent for a text mail. */
  html?: string
  text: string
  remoteImages: number
  attachments: MailAttachment[]
  /** The parts' bytes, by `part`. */
  files: Uint8Array[]
  unsubscribe?: string
}

/** Where a remote image waits until the user shows images (the core fetches it, `inlineImages`). */
export const REMOTE_SRC = 'data-mindeck-src'

const TAGS = [
  ...sanitizeHtml.defaults.allowedTags,
  'img',
  'style',
  'font',
  'center',
  'span',
  'u',
  's',
  'strike',
  'sub',
  'sup',
  'small',
  'big',
  'col',
  'colgroup',
  'h1',
  'h2'
]
const LAYOUT = ['style', 'class', 'id', 'align', 'valign', 'width', 'height', 'bgcolor', 'color', 'dir', 'lang', 'title', 'border']
const ATTRIBUTES: Record<string, string[]> = {
  '*': LAYOUT,
  a: [...LAYOUT, 'href', 'name', 'target', 'rel'],
  img: [...LAYOUT, 'src', 'alt', REMOTE_SRC],
  table: [...LAYOUT, 'cellpadding', 'cellspacing'],
  td: [...LAYOUT, 'colspan', 'rowspan', 'nowrap'],
  th: [...LAYOUT, 'colspan', 'rowspan', 'nowrap'],
  font: [...LAYOUT, 'face', 'size']
}

/** CSS may load nothing from outside (`url(…)` — tracking images, fonts, and the app's own address in the web UI); data: stays. */
export function safeCss(css: string): string {
  return css.replace(/url\((?!\s*['"]?\s*data:)[^)]*\)/gi, 'none').replace(/@import[^;]*;?/gi, '').replace(/expression\s*\(/gi, '(')
}

/**
 * An HTML mail made safe to show (in the app's sandboxed frame, and on the phone's
 * WebView without JavaScript): no scripts, forms, frames or base, links only to the web
 * or mail and opened outside, images only inlined — remote ones wait in REMOTE_SRC.
 */
export function sanitize(html: string): { html: string; remoteImages: number } {
  let remoteImages = 0
  const clean = sanitizeHtml(html, {
    allowedTags: TAGS,
    allowedAttributes: ATTRIBUTES,
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: { img: ['data', 'http', 'https'] },
    allowProtocolRelative: false,
    // <style> is kept for the mail's layout: its text is made safe below, the frame runs no scripts.
    allowVulnerableTags: true,
    nonTextTags: ['script', 'noscript', 'textarea', 'option', 'title', 'template', 'object', 'iframe'],
    transformTags: {
      a: (tagName, attribs) => {
        const { href = '', ...rest } = attribs
        delete rest.target
        delete rest.rel
        return { tagName, attribs: /^(https?:|mailto:)/i.test(href) ? { ...rest, href, target: '_blank', rel: 'noopener noreferrer' } : rest }
      },
      img: (tagName, attribs) => {
        const { src = '', ...rest } = attribs
        delete rest[REMOTE_SRC]
        if (/^data:image\//i.test(src)) return { tagName, attribs: { ...rest, src } }
        if (/^https?:\/\//i.test(src)) {
          remoteImages++
          return { tagName, attribs: { ...rest, [REMOTE_SRC]: src } }
        }
        return { tagName, attribs: rest }
      }
    }
  })
  // <style> and inline styles load nothing either (sanitize-html passes their CSS through as it is).
  const safe = clean
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_, open: string, css: string, close: string) => open + safeCss(css) + close)
    .replace(/style="([^"]*)"/g, (_, css: string) => `style="${safeCss(css)}"`)
  return { html: safe, remoteImages }
}

const ESCAPED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"' }

/** The words of an HTML mail (for its preview and the search), without the HTML — sanitize-html decodes the entities, but for these four. */
export function htmlText(html: string): string {
  const text = sanitizeHtml(html.replace(/<(br|\/p|\/div|\/tr|\/h\d|\/li)\b[^>]*>/gi, '$&\n'), {
    allowedTags: [],
    allowedAttributes: {},
    nonTextTags: ['style', 'script', 'head', 'title', 'noscript', 'template']
  })
  return text
    .replace(/&(amp|lt|gt|quot);/g, (_, name: string) => ESCAPED[name])
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim()
}

/** The first words, one line — a list's preview. */
export function previewOf(text: string, length = 200): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, length)
}

/** What a mail shows: its HTML made safe, and its text (taken from the safe HTML where the mail has none). */
export function bodyOf(html: string | undefined, text: string | undefined): Pick<ParsedMessage, 'html' | 'text' | 'remoteImages'> {
  const safe = html?.trim() ? sanitize(html) : undefined
  return { html: safe?.html, text: text?.trim() ? text : safe ? htmlText(safe.html) : '', remoteImages: safe?.remoteImages ?? 0 }
}
