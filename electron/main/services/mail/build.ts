import MailComposer from 'nodemailer/lib/mail-composer'
import { mimeHtml, mimeText, type MimeInput } from '@shared/mail/compose'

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
    attachments: input.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: Buffer.from(a.content.buffer, a.content.byteOffset, a.content.length) })),
    headers: { 'X-Mailer': 'Mindeck' }
  }).compile()
  node.keepBcc = !!input.keepBcc
  return node.build()
}
