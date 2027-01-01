import { describe, expect, it, vi } from 'vitest'
import { htmlText, previewOf, safeCss, sanitize } from '@shared/mail/html'
import { parseMessage } from '../../../../electron/main/services/mail/parse'
import { inlineImages, privateHost } from '@shared/mail/images'
import { rawMail } from './fixtures'

describe('sanitize', () => {
  it('keeps the layout and takes out what could run, load or leave', () => {
    const { html, remoteImages } = sanitize(`<html><head><title>T</title><style>body{background:url(https://t.example/x.png)} @import url(x.css); .a{color:red}</style><base href="https://evil.example/"></head>
      <body onload="x()"><script>alert(1)</script><a href="javascript:alert(1)">bad</a><a href="https://ok.example/p" target="_self" rel="opener" onclick="x">ok</a><a href="mailto:a@example.com">mail</a><a href="/rel">rel</a>
      <img src="https://track.example/p.gif" width="1" data-mindeck-src="https://forged.example"><img src="cid:abc"><img src="data:image/png;base64,AAAA"><img src="/api/x"><img alt="none">
      <div style="background-image:url('/api/secret');width:expression(alert(1));color:blue">t</div><form action="https://x.example"><input name="a"></form><iframe src="https://x.example"></iframe>
      <table cellpadding="2"><tr><td colspan="2" nowrap>c</td></tr></table><font face="Arial" size="2">f</font></body></html>`)
    expect(remoteImages).toBe(1)
    expect(html).toContain('<style>body{background:none}  .a{color:red}</style>')
    expect(html).not.toMatch(/script|onload|onclick|javascript|<base|<form|<input|<iframe|forged|\/api\/|<title/)
    expect(html).toContain('<a>bad</a>')
    expect(html).toContain('<a href="https://ok.example/p" target="_blank" rel="noopener noreferrer">ok</a>')
    expect(html).toContain('<a href="mailto:a@example.com" target="_blank" rel="noopener noreferrer">mail</a>')
    expect(html).toContain('<a>rel</a>')
    expect(html).toContain('<img width="1" data-mindeck-src="https://track.example/p.gif" />')
    expect(html).toContain('<img src="data:image/png;base64,AAAA" />')
    expect(html).toContain('style="background-image:none;width:(alert(1));color:blue"')
    expect(html).toContain('<td colspan="2" nowrap>c</td>')
    expect(html).toContain('<font face="Arial" size="2">f</font>')
  })

  it('lets data: through CSS, nothing else', () => {
    expect(safeCss('a{background:url( "data:image/png;base64,AA" )} b{background:url(https://x.example/y)}')).toBe('a{background:url( "data:image/png;base64,AA" )} b{background:none}')
  })
})

describe('text', () => {
  it('takes the words out of HTML, entities decoded, lines kept', () => {
    expect(htmlText('<style>p{}</style><p>Hallo&nbsp;&amp; Tsch&uuml;ss</p><div>&#228;&#x1F600; &bogus; &amp;lt;b&gt;</div>Ende<br>!')).toBe('Hallo & Tschüss\nä😀 &bogus; &lt;b>\nEnde\n!')
    expect(previewOf('  a\n\n b   c ', 4)).toBe('a b ')
    expect(previewOf('x'.repeat(300))).toHaveLength(200)
  })
})

describe('parseMessage', () => {
  it('reads a plain text mail', async () => {
    const m = await parseMessage(Buffer.from(rawMail({ subject: 'Grüße', text: 'Hallo Welt', references: ['<r1@x>', '<r2@x>'], inReplyTo: '<r2@x>' })))
    expect(m).toMatchObject({ subject: 'Grüße', text: 'Hallo Welt', html: undefined, remoteImages: 0, references: ['<r1@x>', '<r2@x>'], inReplyTo: '<r2@x>' })
    expect(m.from).toEqual({ name: 'Max Beispiel', address: 'max@example.com' })
    expect(m.to).toEqual([{ name: 'Test', address: 'testuser@example.com' }])
    expect(m.date).toBeGreaterThan(0)
  })

  it('takes the text of an HTML-only mail from its safe HTML, and finds attachments and the unsubscribe address', async () => {
    const raw = [
      'From: news@shop.example',
      'To: undisclosed-recipients:;',
      'Cc: Team: a@example.com, "B" <b@example.com>;',
      'Reply-To: help@shop.example',
      'Bcc: Nur ein Name',
      'References: <>',
      'List-Unsubscribe: <mailto:unsub@shop.example>, <https://shop.example/u?x=1>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="m"',
      '',
      '--m',
      'Content-Type: multipart/related; boundary="r"',
      '',
      '--r',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>Neu im Shop</p><img src="cid:logo@x"><img src="https://shop.example/t.gif">',
      '--r',
      'Content-Type: image/png',
      'Content-ID: <logo@x>',
      'Content-Transfer-Encoding: base64',
      '',
      'iVBORw0KGgo=',
      '--r--',
      '--m',
      'Content-Type: application/octet-stream',
      'Content-Disposition: attachment',
      'Content-Transfer-Encoding: base64',
      '',
      'AAEC',
      '--m--'
    ].join('\r\n')
    const m = await parseMessage(Buffer.from(raw))
    expect(m.subject).toBe('')
    expect(m.date).toBeUndefined()
    expect(m.from).toEqual({ address: 'news@shop.example' })
    expect(m.to).toEqual([])
    expect(m.cc).toEqual([{ address: 'a@example.com' }, { name: 'B', address: 'b@example.com' }])
    expect(m.replyTo).toEqual([{ address: 'help@shop.example' }])
    expect(m.bcc).toEqual([])
    expect(m.references).toEqual([])
    expect(m.text).toBe('Neu im Shop')
    expect(m.html).toContain('src="data:image/png;base64,')
    expect(m.remoteImages).toBe(1)
    expect(m.attachments).toEqual([
      { part: '0', filename: 'attachment-1', contentType: 'image/png', size: 8, inline: true },
      { part: '1', filename: 'attachment-2', contentType: 'application/octet-stream', size: 3, inline: false }
    ])
    expect(m.files[1]).toEqual(Buffer.from([0, 1, 2]))
    expect(m.unsubscribe).toBe('https://shop.example/u?x=1')
  })

  it('offers a mailto: unsubscribe when there is no web one, and none for plain http', async () => {
    const mailto = await parseMessage(Buffer.from(rawMail({ headers: { 'List-Unsubscribe': '<mailto:leave@list.example>' } })))
    expect(mailto.unsubscribe).toBe('mailto:leave@list.example')
    const http = await parseMessage(Buffer.from(rawMail({ headers: { 'List-Unsubscribe': '<http://list.example/u>' } })))
    expect(http.unsubscribe).toBeUndefined()
    const empty = await parseMessage(Buffer.from(rawMail({ html: '  ', text: '' })))
    expect(empty).toMatchObject({ html: undefined, text: '' })
  })
})

describe('images', () => {
  it('knows the addresses a mail must not reach', () => {
    for (const h of ['localhost', 'a.localhost', 'printer.local', '127.0.0.1', '10.1.2.3', '0.0.0.0', '169.254.1.1', '192.168.0.10', '172.16.0.1', '172.31.255.1', '100.64.0.1', '[::1]', '::', 'fd00::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1'])
      expect(privateHost(h)).toBe(true)
    for (const h of ['example.com', 'fcbayern.example', '172.32.0.1', '100.128.0.1', '8.8.8.8', '2001:db8::1']) expect(privateHost(h)).toBe(false)
  })

  it('fetches remote images into data: URLs — only public, only images, not too big', async () => {
    const png = new Uint8Array([137, 80, 78, 71])
    const fetcher = vi.fn(async (url: URL) => {
      const u = String(url)
      if (u.includes('fail')) throw new Error('offline')
      if (u.includes('404')) return new Response('', { status: 404 })
      if (u.includes('html')) return new Response('<p>', { headers: { 'content-type': 'text/html' } })
      if (u.includes('huge')) return new Response(png, { headers: { 'content-type': 'image/png', 'content-length': '999999999' } })
      if (u.includes('big')) return new Response(new Uint8Array(20), { headers: { 'content-type': 'image/gif' } })
      if (u.includes('notype')) return new Response(png)
      return new Response(png, { headers: { 'content-type': 'image/png; charset=binary' } })
    }) as unknown as typeof fetch
    const html = [
      '<img data-mindeck-src="https://cdn.example/a.png?x=1&amp;y=2">',
      '<img data-mindeck-src="https://cdn.example/a.png?x=1&amp;y=2">',
      '<img data-mindeck-src="https://fail.example/x">',
      '<img data-mindeck-src="https://cdn.example/404">',
      '<img data-mindeck-src="https://cdn.example/html">',
      '<img data-mindeck-src="https://cdn.example/huge">',
      '<img data-mindeck-src="https://cdn.example/big">',
      '<img data-mindeck-src="https://cdn.example/notype">',
      '<img data-mindeck-src="http://192.168.1.1/router.png">',
      '<img data-mindeck-src="ftp://cdn.example/x.png">',
      '<img data-mindeck-src="not a url">'
    ].join('')
    const out = await inlineImages(html, { fetch: fetcher, maxBytes: 10 })
    expect(out.match(/src="data:image\/png;base64,iVBORw=="/g)).toHaveLength(2)
    expect(fetcher).toHaveBeenCalledTimes(7)
    expect(String(vi.mocked(fetcher).mock.calls[0][0])).toBe('https://cdn.example/a.png?x=1&y=2')
    for (const left of ['fail.example', '404', 'html', 'huge', 'big', 'notype', '192.168.1.1', 'ftp:', 'not a url']) expect(out).toContain(left)
    expect(await inlineImages('<img data-mindeck-src="https://cdn.example/a"><img data-mindeck-src="https://cdn.example/b">', { fetch: fetcher, max: 1 })).toMatch(/^<img src="data:/)
  })

  it('uses the global fetch by default', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/gif' } }))
    expect(await inlineImages('<img data-mindeck-src="https://cdn.example/a.gif">')).toBe('<img src="data:image/gif;base64,AQ==">')
    spy.mockRestore()
  })
})
