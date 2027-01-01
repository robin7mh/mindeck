import { simpleParser, type AddressObject, type Attachment } from 'mailparser'
import { bodyOf, type ParsedMessage } from '@shared/mail/html'
import type { MailAddress, MailAttachment } from '@shared/types/mail'

function addressList(field?: AddressObject | AddressObject[]): MailAddress[] {
  const out: MailAddress[] = []
  const add = (list: AddressObject['value']): void => {
    for (const a of list) {
      if (a.group) add(a.group)
      else if (a.address) out.push(a.name ? { name: a.name, address: a.address } : { address: a.address })
    }
  }
  for (const f of field ? ([] as AddressObject[]).concat(field) : []) add(f.value)
  return out
}

function idList(value?: string | string[]): string[] {
  return value ? ([] as string[]).concat(value).flatMap((v) => v.match(/<[^<>\s]+>/g) ?? []) : []
}

function attachmentOf(a: Attachment, part: number): MailAttachment {
  return {
    part: String(part),
    filename: a.filename || `attachment-${part + 1}`,
    contentType: a.contentType,
    size: a.size,
    inline: !!a.related && a.contentDisposition !== 'attachment'
  }
}

/** The unsubscribe address a sender gives (List-Unsubscribe): the web one first. */
function unsubscribeOf(list: unknown): string | undefined {
  const entry = (list as { unsubscribe?: { url?: unknown; mail?: unknown } } | undefined)?.unsubscribe
  if (typeof entry?.url === 'string' && /^https:\/\//i.test(entry.url)) return entry.url
  if (typeof entry?.mail === 'string' && entry.mail.includes('@')) return `mailto:${entry.mail}`
  return undefined
}

/**
 * A raw message as Mindeck shows it. mailparser never turns HTML into text here
 * (that runs htmlparser2's deep-nesting paths): the text of an HTML-only mail is
 * taken from the sanitized HTML.
 */
export async function parseMessage(source: Uint8Array): Promise<ParsedMessage> {
  const mail = await simpleParser(Buffer.from(source.buffer, source.byteOffset, source.length), { skipHtmlToText: true, skipTextToHtml: true, skipTextLinks: true, maxInlinedImagesSize: 10 * 1024 * 1024 })
  return {
    from: addressList(mail.from)[0],
    to: addressList(mail.to),
    cc: addressList(mail.cc),
    bcc: addressList(mail.bcc),
    replyTo: addressList(mail.replyTo),
    subject: mail.subject ?? '',
    date: mail.date?.getTime(),
    messageId: mail.messageId,
    inReplyTo: idList(mail.inReplyTo)[0],
    references: idList(mail.references),
    ...bodyOf(mail.html || undefined, mail.text),
    attachments: mail.attachments.map(attachmentOf),
    files: mail.attachments.map((a) => a.content),
    unsubscribe: unsubscribeOf(mail.headers.get('list'))
  }
}
