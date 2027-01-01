import { randomUUID } from 'node:crypto'
import { simpleParser } from 'mailparser'
import { describe, expect, it } from 'vitest'
import {
  formatAddress,
  forwardSubject,
  markdownHtml,
  mimeHtml,
  mimeText,
  newMessageId,
  outgoingHtml,
  quoteHeader,
  quoteText,
  replyRecipients,
  replySubject,
  textHtml,
  threadHeaders,
  uniqueAddresses,
  type MimeInput
} from '@shared/mail/compose'
import { buildMime } from '../../../../electron/main/services/mail/build'

const me = { name: 'Max Beispiel', address: 'max@example.com' }
const lena = { name: 'Lena Berger', address: 'lena@example.org' }
const own = (a: string) => a.toLowerCase() === 'max@example.com'

describe('compose', () => {
  it('subjects: "Re:" and "Fwd:" once, other programs’ prefixes count', () => {
    expect(replySubject(' Angebot ')).toBe('Re: Angebot')
    for (const s of ['Re: Angebot', 'AW: Angebot', 'Aw:Angebot', 'Antw: Angebot', 'SV: x', 'VS: x', 'RE : x']) expect(replySubject(s)).toBe(s.trim())
    expect(replySubject('')).toBe('Re: ')
    expect(forwardSubject('Angebot')).toBe('Fwd: Angebot')
    for (const s of ['Fwd: x', 'FW: x', 'WG: x', 'TR: x']) expect(forwardSubject(s)).toBe(s)
  })

  it('addresses once each, the first spelling kept; formatted with or without a name', () => {
    expect(uniqueAddresses([lena, { address: 'LENA@example.org' }, me])).toEqual([lena, me])
    expect(formatAddress(lena)).toBe('Lena Berger <lena@example.org>')
    expect(formatAddress({ address: 'a@example.com' })).toBe('a@example.com')
  })

  it('reply: to the sender, or their Reply-To; to all: everyone else, never oneself; one’s own mail: its recipients', () => {
    const cc = [{ address: 'team@example.org' }, me, { address: 'TEAM@example.org' }]
    const original = { from: lena, to: [me, { address: 'anna@example.org' }], cc, replyTo: [] }
    expect(replyRecipients(original, 'reply', own)).toEqual({ to: [lena], cc: [] })
    expect(replyRecipients({ ...original, replyTo: [{ address: 'support@example.org' }] }, 'reply', own)).toEqual({ to: [{ address: 'support@example.org' }], cc: [] })
    expect(replyRecipients(original, 'replyAll', own)).toEqual({ to: [lena, { address: 'anna@example.org' }], cc: [{ address: 'team@example.org' }] })
    // Cc already among the recipients: once.
    expect(replyRecipients({ ...original, cc: [lena] }, 'replyAll', own).cc).toEqual([])
    // A reply to what one sent: to its recipients (the sender is oneself).
    const mine = { from: me, to: [lena], cc: [{ address: 'anna@example.org' }], replyTo: [] }
    expect(replyRecipients(mine, 'reply', own)).toEqual({ to: [lena], cc: [] })
    expect(replyRecipients(mine, 'replyAll', own)).toEqual({ to: [lena], cc: [{ address: 'anna@example.org' }] })
    // A mail to oneself: the reply to oneself.
    expect(replyRecipients({ from: me, to: [me], cc: [], replyTo: [] }, 'replyAll', own)).toEqual({ to: [me], cc: [] })
    // No sender at all: nobody yet.
    expect(replyRecipients({ to: [], cc: [], replyTo: [] }, 'reply', own)).toEqual({ to: [], cc: [] })
  })

  it('thread headers: In-Reply-To the original, References its own and the last 19 before', () => {
    const refs = Array.from({ length: 30 }, (_, i) => `<r${i}@x>`)
    const h = threadHeaders({ messageId: '<o@x>', references: [...refs, '<o@x>'] })
    expect(h.inReplyTo).toBe('<o@x>')
    expect(h.references).toHaveLength(20)
    expect(h.references.at(-1)).toBe('<o@x>')
    expect(h.references[0]).toBe('<r11@x>')
    expect(threadHeaders({ references: ['<a@x>'] })).toEqual({ references: ['<a@x>'] })
  })

  it('the quote’s header in German and English; a forward’s header lines with Cc when there is one', () => {
    const original = { from: lena, to: [me], cc: [], subject: 'Entwurf', date: Date.UTC(2026, 11, 23, 13, 5) }
    expect(quoteHeader('reply', original, 'de', 'Europe/Berlin')).toBe('Am 23.12.2026 um 14:05 schrieb Lena Berger <lena@example.org>:')
    expect(quoteHeader('replyAll', original, 'en', 'UTC')).toBe('On Dec 23, 2026, at 01:05 PM, Lena Berger <lena@example.org> wrote:')
    expect(quoteHeader('forward', { ...original, cc: [{ address: 'a@example.org' }] }, 'de', 'Europe/Berlin').split('\n')).toEqual([
      '---------- Weitergeleitete Nachricht ----------',
      'Von: Lena Berger <lena@example.org>',
      'Datum: 23.12.2026, 14:05',
      'Betreff: Entwurf',
      'An: Max Beispiel <max@example.com>',
      'Cc: a@example.org'
    ])
    const en = quoteHeader('forward', { to: [], cc: [], subject: 'x' }, 'en', 'UTC')
    expect(en).toContain('---------- Forwarded message ----------\nFrom: —\nDate: Jan 1, 1970, 12:00 AM\nSubject: x\nTo: ')
    expect(en).not.toContain('Cc:')
  })

  it('text quoted with "> ", a quote in a quote with ">>"; text as HTML escaped, its lines kept', () => {
    expect(quoteText('Hallo\n\n> alt\nTschüss\n\n')).toBe('> Hallo\n>\n>> alt\n> Tschüss')
    expect(textHtml('a < b & "c"\nzwei\n')).toBe('a &lt; b &amp; &quot;c&quot;<br>\nzwei')
  })

  it('Markdown as mail is written: lines kept, HTML typed shows as text, links only to the web and mail', () => {
    expect(markdownHtml('Hallo **du**\nzweite Zeile\n')).toBe('<p>Hallo <strong>du</strong><br />zweite Zeile</p>\n')
    expect(markdownHtml('<script>alert(1)</script>')).toContain('&lt;script&gt;')
    expect(markdownHtml('a <b>fett</b>')).toBe('<p>a &lt;b&gt;fett&lt;/b&gt;</p>\n')
    expect(markdownHtml('[x](javascript:alert(1)) [y](https://example.org) <mailto:a@example.org>')).toBe('<p><a>x</a> <a href="https://example.org">y</a> <a href="mailto:a@example.org">mailto:a@example.org</a></p>\n')
    expect(markdownHtml('~~weg~~\n\n# Titel\n\n3. drei')).toBe('<p><del>weg</del></p>\n<h1>Titel</h1>\n<ol start="3">\n<li>drei</li>\n</ol>\n')
  })

  it('the original’s remote images go out as they were', () => {
    expect(outgoingHtml('<p><img alt="x" data-mindeck-src="https://example.org/a.png" width="2"><img src="data:image/gif;base64,R0"></p>')).toBe(
      '<p><img alt="x" src="https://example.org/a.png" width="2"><img src="data:image/gif;base64,R0"></p>'
    )
  })

  it('text and HTML parts: what was written, then a reply’s quote cited, a forward’s as it is', () => {
    const quote = { header: 'Am … schrieb Lena:', text: 'Wie wäre <es>?\n' }
    expect(mimeText({ text: 'Gern!\n\n', kind: 'new' })).toBe('Gern!\n')
    expect(mimeText({ text: 'Gern!', kind: 'reply', quote })).toBe('Gern!\n\nAm … schrieb Lena:\n> Wie wäre <es>?\n')
    expect(mimeText({ text: 'Zur Info', kind: 'forward', quote })).toBe('Zur Info\n\nAm … schrieb Lena:\nWie wäre <es>?\n')
    const reply = mimeHtml({ text: 'Gern!', kind: 'reply', quote })
    expect(reply).toContain('<p>Gern!</p>\n<br><div>Am … schrieb Lena:</div><blockquote type="cite" style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">Wie wäre &lt;es&gt;?</blockquote>')
    expect(reply).toMatch(/^<html><head><meta http-equiv="Content-Type" content="text\/html; charset=utf-8"><\/head><body><div style="font-family:[^"]+">/)
    expect(mimeHtml({ text: 'x', kind: 'forward', quote: { ...quote, html: '<b>Original</b>' } })).toContain('<br><div>Am … schrieb Lena:</div><br><div><b>Original</b></div>')
    expect(mimeHtml({ text: 'x', kind: 'new' })).not.toContain('blockquote')
  })

  it('a Message-ID in the sender’s domain', () => {
    expect(newMessageId('max@Example.com', randomUUID())).toMatch(/^<[0-9a-f-]{36}@example\.com>$/)
    expect(newMessageId('kaputt', randomUUID())).toMatch(/@mindeck\.invalid>$/)
  })

  it('the finished mail: umlauts, text and HTML, attachments, the reply’s headers — Bcc only in the copy kept', async () => {
    const input: MimeInput = {
      from: me,
      to: [lena],
      cc: [{ address: 'anna@example.org' }],
      bcc: [{ name: 'Geheim', address: 'bcc@example.org' }],
      subject: 'Re: Grüße aus Köln',
      text: 'Schöne **Grüße**',
      kind: 'reply',
      quote: { header: 'Am 23.12.2026 um 14:05 schrieb Lena Berger <lena@example.org>:', text: 'Hallo Max', html: '<p>Hallo <b>Max</b></p>' },
      inReplyTo: '<o@example.org>',
      references: ['<a@example.org>', '<o@example.org>'],
      messageId: '<id-1@example.com>',
      date: new Date(Date.UTC(2026, 11, 24, 9)),
      attachments: [{ filename: 'Rechnung März.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-1.4') }]
    }
    const sent = await simpleParser(await buildMime(input))
    expect(sent.subject).toBe('Re: Grüße aus Köln')
    expect(sent.from?.value).toEqual([{ name: 'Max Beispiel', address: 'max@example.com' }])
    expect(sent.to && !Array.isArray(sent.to) && sent.to.value).toEqual([{ name: 'Lena Berger', address: 'lena@example.org' }])
    expect(sent.cc && !Array.isArray(sent.cc) && sent.cc.value).toEqual([{ name: '', address: 'anna@example.org' }])
    expect(sent.bcc).toBeUndefined()
    expect(sent.messageId).toBe('<id-1@example.com>')
    expect(sent.inReplyTo).toBe('<o@example.org>')
    expect(sent.references).toEqual(['<a@example.org>', '<o@example.org>'])
    expect(sent.date?.toISOString()).toBe('2026-12-24T09:00:00.000Z')
    expect(sent.headers.get('x-mailer')).toBe('Mindeck')
    expect(sent.text).toBe('Schöne **Grüße**\n\nAm 23.12.2026 um 14:05 schrieb Lena Berger <lena@example.org>:\n> Hallo Max\n')
    expect(sent.html).toContain('<p>Schöne <strong>Grüße</strong></p>')
    expect(sent.html).toContain('<blockquote type="cite" style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex"><p>Hallo <b>Max</b></p></blockquote>')
    expect(sent.attachments.map((a) => [a.filename, a.contentType, a.content.toString()])).toEqual([['Rechnung März.pdf', 'application/pdf', '%PDF-1.4']])

    const kept = await simpleParser(await buildMime({ ...input, keepBcc: true, from: { address: 'max@example.com' }, references: [], inReplyTo: undefined, quote: undefined, attachments: [] }))
    expect(kept.bcc && !Array.isArray(kept.bcc) && kept.bcc.value).toEqual([{ name: 'Geheim', address: 'bcc@example.org' }])
    expect(kept.from?.value).toEqual([{ name: '', address: 'max@example.com' }])
    expect(kept.references).toBeUndefined()
    expect(kept.inReplyTo).toBeUndefined()
    expect(kept.attachments).toEqual([])
  })
})
