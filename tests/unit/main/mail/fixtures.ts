/** Test mail: raw RFC 5322 messages, made up — no real person's address. */
export interface RawOptions {
  from?: string
  to?: string
  subject?: string
  date?: Date
  messageId?: string
  inReplyTo?: string
  references?: string[]
  text?: string
  html?: string
  attachment?: { filename: string; contentType: string; content: string }
  headers?: Record<string, string>
}

/** A header value with umlauts, as mail programs write it (RFC 2047). */
const word = (s: string): string => (/[^\x20-\x7e]/.test(s) ? `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=` : s)

const b64 = (s: string): string =>
  Buffer.from(s)
    .toString('base64')
    .replace(/.{76}/g, '$&\r\n')

/** A message as a server keeps it (CRLF lines). */
export function rawMail(o: RawOptions = {}): string {
  const head = [
    `From: ${o.from ?? 'Max Beispiel <max@example.com>'}`,
    `To: ${o.to ?? 'Test <testuser@example.com>'}`,
    `Subject: ${word(o.subject ?? 'Hallo')}`,
    `Date: ${(o.date ?? new Date()).toUTCString()}`,
    `Message-ID: ${o.messageId ?? `<${Math.random().toString(36).slice(2)}@example.com>`}`,
    ...(o.inReplyTo ? [`In-Reply-To: ${o.inReplyTo}`] : []),
    ...(o.references ? [`References: ${o.references.join(' ')}`] : []),
    ...Object.entries(o.headers ?? {}).map(([k, v]) => `${k}: ${v}`),
    'MIME-Version: 1.0'
  ]
  const text = o.text ?? 'Hallo, wie geht es dir?'
  const parts: string[] = [`Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(text)}`]
  if (o.html) parts.push(`Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(o.html)}`)
  // A part is its own headers, a blank line and its body: after the message's headers it is the message.
  if (parts.length === 1 && !o.attachment) return [...head, parts[0]].join('\r\n')
  const alt = parts.length > 1 ? `Content-Type: multipart/alternative; boundary="alt"\r\n\r\n${parts.map((p) => `--alt\r\n${p}`).join('\r\n')}\r\n--alt--` : parts[0]
  if (!o.attachment) return [...head, alt].join('\r\n')
  const a = o.attachment
  const file = `Content-Type: ${a.contentType}; name="${a.filename}"\r\nContent-Disposition: attachment; filename="${a.filename}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(a.content)}`
  return [...head, `Content-Type: multipart/mixed; boundary="mix"`, '', `--mix\r\n${alt}\r\n--mix\r\n${file}\r\n--mix--`].join('\r\n')
}

/** Gmail's folders, as hoodiecrow-imap's README sets them up. */
export function gmailStorage(inbox: { raw: string; flags?: string[]; internaldate?: Date; 'X-GM-THRID'?: string }[]): Record<string, unknown> {
  return {
    INBOX: { messages: inbox },
    '': {
      separator: '/',
      folders: {
        '[Gmail]': {
          flags: ['\\Noselect'],
          folders: {
            'All Mail': { 'special-use': '\\All' },
            Drafts: { 'special-use': '\\Drafts' },
            'Sent Mail': { 'special-use': '\\Sent' },
            Spam: { 'special-use': '\\Junk' },
            Trash: { 'special-use': '\\Trash' }
          }
        },
        Rechnungen: {}
      }
    }
  }
}
