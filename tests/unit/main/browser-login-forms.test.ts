// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  asksForLogin,
  fillLogin,
  isLoginMessage,
  loginFields,
  readLogin,
  usable,
  watchLogins,
  type LoginMessage
} from '../../../electron/main/platform/browser/loginForms'

const page = (html: string) => {
  document.body.innerHTML = html
  return document
}
const input = (selector: string) => document.querySelector(selector) as HTMLInputElement

afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('login forms in the browser’s pages', () => {
  it('passes on only what a login form can say', () => {
    expect(isLoginMessage({ kind: 'form' })).toBe(true)
    expect(isLoginMessage({ kind: 'gone' })).toBe(true)
    expect(isLoginMessage({ kind: 'submit', username: 'u', password: 'p' })).toBe(true)
    expect(isLoginMessage({ kind: 'steal' })).toBe(false)
    expect(isLoginMessage({ kind: 'submit', password: 7 })).toBe(false)
    expect(isLoginMessage({ kind: 'submit', username: 'x'.repeat(5000) })).toBe(false)
    expect(isLoginMessage(null)).toBe(false)
    expect(isLoginMessage('form')).toBe(false)
  })

  it('counts only fields someone can type into', () => {
    page(`<input id="a"><input id="b" disabled><input id="c" readonly><input id="d" type="hidden"><input id="e" tabindex="-1">
      <input id="f" aria-hidden="true"><input id="g" style="display:none"><input id="h" style="visibility:hidden">`)
    expect(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].filter((id) => usable(input(`#${id}`)))).toEqual(['a'])
    // Chromium’s own word on whether it is on screen, where it has one
    const el = input('#a')
    el.checkVisibility = () => false
    expect(usable(el)).toBe(false)
  })

  it('finds the user name and the password of a login form', () => {
    page(`<form><input name="q" type="search"><input name="who"><input type="password" name="pw"></form>`)
    expect(loginFields(document)).toMatchObject({ username: input('[name=who]'), password: input('[name=pw]') })
    // a telling name or autocomplete wins over the field right before
    page(`<input name="login"><input name="code"><input type="password">`)
    expect(loginFields(document).username).toBe(input('[name=login]'))
    page(`<input id="x" autocomplete="username webauthn"><input name="other"><input type="password">`)
    expect(loginFields(document).username).toBe(input('#x'))
    page(`<input name="first"><input type="email" name="mail"><input name="extra"><input type="password">`)
    expect(loginFields(document).username).toBe(input('[name=mail]'))
    // a sign-up: its password is a new one — no current one to fill
    page(`<input name="nick"><input type="password" autocomplete="new-password">`)
    expect(loginFields(document)).toMatchObject({ username: input('[name=nick]'), password: undefined, passwords: [input('[type=password]')] })
    // only within the form asked about
    page(`<input name="user"><form id="f"><input type="password"></form>`)
    expect(loginFields(document, document.querySelector('#f')!).username).toBeUndefined()
  })

  it('knows a page that asks for a login — a password, or a sign-in’s first page', () => {
    expect(asksForLogin(page(`<input type="password">`))).toBe(true)
    expect(asksForLogin(page(`<input type="email" autocomplete="username webauthn">`))).toBe(true)
    expect(asksForLogin(page(`<input type="email" name="identifier">`))).toBe(true)
    expect(asksForLogin(page(`<input type="email" name="newsletter">`))).toBe(false)
    expect(asksForLogin(page(`<input type="text" name="q">`))).toBe(false)
    // Google’s first page hides a password field from people: it doesn’t count
    expect(asksForLogin(page(`<input type="email" name="search"><input type="password" name="hiddenPassword" aria-hidden="true" tabindex="-1">`))).toBe(false)
  })

  it('reads a sent login — the new password of a sign-up or a change', () => {
    page(`<input name="user" value=" robin "><input type="password" value="pw1">`)
    expect(readLogin(document)).toEqual({ username: 'robin', password: 'pw1' })
    page(`<input type="password" autocomplete="current-password" value="old"><input type="password" autocomplete="new-password" value="new1"><input type="password" autocomplete="new-password" value="new1">`)
    expect(readLogin(document)).toEqual({ username: '', password: 'new1' })
    // a sign-in’s first page: only the user name
    page(`<input type="email" autocomplete="username" value="me@example.com">`)
    expect(readLogin(document)).toEqual({ username: 'me@example.com', password: '' })
    expect(readLogin(page(`<input type="email" autocomplete="username">`))).toBeNull()
    expect(readLogin(page(`<input name="q" value="react"><input type="password">`))).toBeNull()
    expect(readLogin(page(`<input name="q" value="react">`))).toBeNull()
  })

  it('types a saved login in so the page’s scripts see it', () => {
    page(`<input name="user"><input type="password" name="pw">`)
    const seen: string[] = []
    document.addEventListener('input', (e) => seen.push(`input:${(e.target as HTMLInputElement).name}`))
    document.addEventListener('change', (e) => seen.push(`change:${(e.target as HTMLInputElement).name}`))
    expect(fillLogin(document, { username: 'robin', password: 's3cret' })).toBe(true)
    expect([input('[name=user]').value, input('[name=pw]').value]).toEqual(['robin', 's3cret'])
    expect(seen).toEqual(['input:user', 'change:user', 'input:pw', 'change:pw'])
    expect(document.activeElement).toBe(input('[name=pw]'))
    // a sign-in’s first page: the user name; its second: the password
    page(`<input type="email" autocomplete="username">`)
    expect(fillLogin(document, { username: 'me@example.com', password: 'x' })).toBe(true)
    expect(input('input').value).toBe('me@example.com')
    expect(document.activeElement).toBe(input('input'))
    page(`<input type="password">`)
    expect(fillLogin(document, { username: '', password: 'p' })).toBe(true)
    expect(input('input').value).toBe('p')
    expect(fillLogin(page(`<input name="q">`), { username: 'a', password: 'b' })).toBe(false)
  })

  it('tells Mindeck of a login form — also one a script adds later — and of each login sent', async () => {
    vi.useFakeTimers()
    const sent: LoginMessage[] = []
    page(`<p>nothing yet</p>`)
    const stop = watchLogins(document, (m) => sent.push(m))
    expect(sent).toEqual([])
    document.body.innerHTML = `<form><input name="user"><input type="password" name="pw"><button>Sign in</button></form>`
    await vi.advanceTimersByTimeAsync(300)
    expect(sent).toEqual([{ kind: 'form' }])
    document.body.append(document.createElement('span')) // the form is still there: said once
    await Promise.resolve()
    document.body.append(document.createElement('span')) // one look for changes in a row
    await vi.advanceTimersByTimeAsync(300)
    expect(sent).toHaveLength(1)
    document.querySelector('button')!.click() // nothing typed yet: nothing sent
    expect(sent).toHaveLength(1)

    input('[name=user]').value = 'robin'
    input('[name=pw]').value = 'pw1'
    document.querySelector('button')!.click() // the click — and the form's own submit after it
    document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    expect(sent.slice(1)).toEqual([{ kind: 'submit', username: 'robin', password: 'pw1' }])
    input('[name=pw]').value = 'pw2'
    input('[name=pw]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    input('[name=pw]').dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    document.querySelector('form')!.dispatchEvent(new MouseEvent('click', { bubbles: true })) // not on a button
    document.dispatchEvent(new MouseEvent('click'))
    expect(sent.slice(2)).toEqual([{ kind: 'submit', username: 'robin', password: 'pw2' }])

    // the form went; a sign-in's first page comes
    document.body.innerHTML = `<p>Loading…</p>`
    await vi.advanceTimersByTimeAsync(300)
    expect(sent.at(-1)).toEqual({ kind: 'gone' })
    document.body.innerHTML = `<div><input type="email" autocomplete="username"><div role="button">Next</div></div>`
    await vi.advanceTimersByTimeAsync(300)
    expect(sent.at(-1)).toEqual({ kind: 'form' })
    input('input').value = 'me@example.com'
    ;(document.querySelector('[role=button]') as HTMLElement).click()
    expect(sent.at(-1)).toEqual({ kind: 'identifier', username: 'me@example.com' })
    document.querySelector('[role=button]')!.textContent = 'x' // a change while nothing asks: looked at again later
    stop()
    ;(document.querySelector('[role=button]') as HTMLElement).click()
    document.body.innerHTML = `<input type="password">`
    await vi.advanceTimersByTimeAsync(300)
    expect(sent).toHaveLength(6) // stopped: nothing more
  })
})
