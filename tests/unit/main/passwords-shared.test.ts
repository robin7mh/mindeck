import { afterEach, describe, expect, it, vi } from 'vitest'
import { exportCsv, importRows, isWeakPassword, parseCsv, signsInOn, siteOf, strongPassword, titleFor, type PasswordEntry } from '@shared/types/passwords'

afterEach(() => vi.restoreAllMocks())

describe('passwords: what the desktop and the phone share', () => {
  it('makes strong passwords like Apple: three groups of six, one capital, one digit, no look-alikes', () => {
    for (let i = 0; i < 200; i++) {
      const pw = strongPassword()
      expect(pw).toMatch(/^[a-zA-Z2-9]{6}-[a-zA-Z2-9]{6}-[a-zA-Z2-9]{6}$/)
      expect(pw.replace(/[^A-Z]/g, '')).toHaveLength(1)
      expect(pw.replace(/[^2-9]/g, '')).toHaveLength(1)
      expect(pw).not.toMatch(/[lIO01]/)
      expect(isWeakPassword(pw)).toBe(false)
    }
    // A draw above the even limit is drawn again (no modulo bias); capital and digit never share a place.
    let first = true
    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView>(box: T): T => {
      ;(box as unknown as Uint32Array)[0] = first ? 0xffff_ffff : 0
      first = false
      return box
    })
    expect(strongPassword()).toBe('A2aaaa-aaaaaa-aaaaaa')
  })

  it('knows the site of an address — subdomains belong to it, country domains count their second level', () => {
    expect(siteOf('https://accounts.google.com/v3/signin')).toBe('google.com')
    expect(siteOf('https://www.amazon.co.uk/ap/signin')).toBe('amazon.co.uk')
    expect(siteOf('https://shop.example.de/')).toBe('example.de')
    expect(siteOf('github.com/login')).toBe('github.com')
    expect(siteOf('http://localhost:5173/login')).toBe('localhost:5173')
    expect(siteOf('http://127.0.0.1:8080/')).toBe('127.0.0.1:8080')
    expect(siteOf('http://[::1]/')).toBe('[::1]')
    expect(siteOf('http://intranet/')).toBe('intranet')
    expect(siteOf('https://EXAMPLE.com./')).toBe('example.com')
    expect(siteOf('ftp://files.example.com/')).toBe('')
    expect(siteOf('https://')).toBe('')
    expect(siteOf('')).toBe('')
    expect(siteOf('http://a b/')).toBe('')
    expect(signsInOn(['https://accounts.google.com'], 'https://mail.google.com/mail')).toBe(true)
    expect(signsInOn(['https://github.com'], 'https://gitlab.com/')).toBe(false)
    expect(signsInOn([], 'https://github.com/')).toBe(false)
    expect(signsInOn(['https://github.com'], 'about:blank')).toBe(false)
    expect(titleFor('https://www.github.com/login')).toBe('github.com') // the website, as Apple names it
    expect(titleFor('https://Mail.Example.com./')).toBe('mail.example.com')
    expect(titleFor('no address')).toBe('no address')
    expect(titleFor('')).toBe('')
  })

  it('calls a password weak when it is short, well known, only digits, repeated or of one kind', () => {
    for (const weak of ['short', 'password', 'Passwort123', 'qwertz!', '12345678901', 'aaaaaaaaaaaa', 'abcdefghij', 'ABCDEFGHIJK']) expect(isWeakPassword(weak), weak).toBe(true)
    for (const fine of ['correct-horse-battery', 'abcdefghijkl', 'Tr0ub4dor&3', 'kozdyj-3Hupxy-ribvih']) expect(isWeakPassword(fine), fine).toBe(false)
  })

  it('reads CSV with quotes, doubled quotes, commas and line breaks inside fields', () => {
    expect(parseCsv('\uFEFFa,b\r\n"x, y","say ""hi"""\n"line\nbreak",\n\n')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
      ['line\nbreak', '']
    ])
    expect(parseCsv('a,b')).toEqual([['a', 'b']])
    expect(parseCsv('')).toEqual([])
  })

  it('imports the exports of Apple’s Passwords, Chrome, Firefox and Bitwarden', () => {
    const apple = 'Title,URL,Username,Password,Notes,OTPAuth\nGitHub,https://github.com/,robin,pw1,a note,otpauth://totp/x?secret=ABC\n,https://shop.example.de/,me@x.de,pw2,,\nEmpty,https://e.com/,,,,\n'
    expect(importRows(apple)).toEqual({
      logins: [
        { title: 'GitHub', urls: ['https://github.com/'], username: 'robin', password: 'pw1', notes: 'a note', otp: 'otpauth://totp/x?secret=ABC' },
        { title: 'shop.example.de', urls: ['https://shop.example.de/'], username: 'me@x.de', password: 'pw2', notes: '' }
      ],
      skipped: 1
    })
    const chrome = 'name,url,username,password,note\naccounts.google.com,https://accounts.google.com/,r@gmail.com, spaced ,\n'
    expect(importRows(chrome).logins).toEqual([{ title: 'accounts.google.com', urls: ['https://accounts.google.com/'], username: 'r@gmail.com', password: ' spaced ', notes: '' }])
    const firefox = 'url,username,password,httpRealm\nhttps://a.dev,u,p,\n'
    expect(importRows(firefox).logins).toEqual([{ title: 'a.dev', urls: ['https://a.dev'], username: 'u', password: 'p', notes: '' }])
    const bitwarden = 'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,,login,Mail,,,0,https://mail.dev,m,secret,TOTPKEY\n'
    expect(importRows(bitwarden).logins).toEqual([{ title: 'Mail', urls: ['https://mail.dev'], username: 'm', password: 'secret', notes: '', otp: 'TOTPKEY' }])
    // Without an address the login keeps no site; without a password column nothing can be imported.
    expect(importRows('username,password\nu,p\n').logins).toEqual([{ title: '', urls: [], username: 'u', password: 'p', notes: '' }])
    expect(importRows('title,url\nA,https://a.dev\n')).toEqual({ logins: [], skipped: 1 })
    expect(importRows('')).toEqual({ logins: [], skipped: 0 })
    expect(importRows('Title,URL,Username,Password,Notes\nRow,https://r.dev,u,p').logins).toEqual([{ title: 'Row', urls: ['https://r.dev'], username: 'u', password: 'p', notes: '' }])
    expect(siteOf('http://10.0.0.2/')).toBe('10.0.0.2')
    expect(importRows('Title,URL,Username,Password\nShort,https://s.dev,u')).toEqual({ logins: [{ title: 'Short', urls: ['https://s.dev'], username: 'u', password: '', notes: '' }], skipped: 0 })
  })

  it('exports like Apple’s Passwords — and reads its own export back', () => {
    const entry = (over: Partial<PasswordEntry>): PasswordEntry => ({ id: '1', title: 'A', urls: ['https://a.dev'], username: 'u', password: 'p', notes: '', created: 0, updated: 0, ...over })
    const csv = exportCsv([entry({ notes: 'two\nlines, "quoted"' }), entry({ id: '2', title: 'B', urls: [], password: ' x', otp: 'otpauth://totp/b?secret=K' })])
    expect(csv).toBe('Title,URL,Username,Password,Notes,OTPAuth\nA,https://a.dev,u,p,"two\nlines, ""quoted""",\nB,,u," x",,otpauth://totp/b?secret=K\n')
    expect(importRows(csv).logins.map((l) => [l.title, l.notes, l.password, l.otp])).toEqual([
      ['A', 'two\nlines, "quoted"', 'p', undefined],
      ['B', '', ' x', 'otpauth://totp/b?secret=K']
    ])
  })
})
