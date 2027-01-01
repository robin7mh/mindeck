import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { tempDir } from './helpers'
import { PasswordService, UNLOCKED_MS, type Authenticator, type PasswordServiceDeps } from '../../../electron/main/services/passwords/PasswordService'

const KEY = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'

/** A keychain stand-in: reversible, and visibly not the plain text. */
const cipher = {
  encrypt: async (plain: string) => 'enc:' + Buffer.from(plain).toString('base64'),
  decrypt: async (stored: string) => {
    if (!stored.startsWith('enc:')) throw new Error('another keychain')
    return Buffer.from(stored.slice(4), 'base64').toString()
  }
}

async function setup(over: Partial<PasswordServiceDeps> & { touch?: boolean; macPassword?: string } = {}) {
  const dir = await tempDir()
  let now = 1_800_000_000_000
  const touch = { available: over.touch ?? true, answer: true }
  const auth: Authenticator = {
    touchId: () => touch.available,
    prompt: vi.fn(async () => touch.answer),
    password: vi.fn(async (pw: string) => pw === (over.macPassword ?? 'mac-pw'))
  }
  const publish = vi.fn()
  const fill = vi.fn((_tabId: string, _login: unknown) => true)
  const deps: PasswordServiceDeps = { file: join(dir, 'passwords.json'), cipher, auth, publish, fill, reason: () => 'show your passwords', now: () => now, ...over }
  const svc = new PasswordService(deps)
  return {
    svc,
    deps,
    auth,
    touch,
    publish,
    fill,
    file: deps.file,
    tick: (ms: number) => (now += ms),
    now: () => now,
    events: (name: string) => publish.mock.calls.filter((c) => c[0] === name).map((c) => c[1])
  }
}

const login = (over: Record<string, unknown> = {}) => ({ title: '', urls: ['https://github.com/login'], username: 'robin', password: 'kozdyj-3Hupxy-ribvih', notes: '', ...over })

describe('PasswordService: the store and its lock', () => {
  it('keeps no passwords without the keychain and Touch ID (a headless core)', async () => {
    const { svc } = await setup({ cipher: undefined })
    expect(await svc.status()).toEqual({ available: false, locked: true, touchId: false, count: 0 })
    await expect(svc.unlock()).rejects.toMatchObject({ code: 'passwords-unavailable' })
    await expect(svc.list()).rejects.toMatchObject({ code: 'passwords-unavailable' })
    await expect(svc.fill('t', 'x')).rejects.toMatchObject({ code: 'passwords-unavailable' })
    await svc.pageForm('t', 'https://github.com/')
    await svc.pageSubmit('t', 'https://github.com/', 'u', 'p')
    expect(svc.prompts()).toEqual({ logins: [], offers: [] })
  })

  it('opens with Touch ID for a few minutes — each look keeps it open; locks on request', async () => {
    const { svc, auth, touch, tick, events } = await setup()
    expect(await svc.status()).toEqual({ available: true, locked: true, touchId: true, count: 0 })
    await expect(svc.list()).rejects.toMatchObject({ code: 'passwords-locked' })
    touch.answer = false
    await expect(svc.unlock()).rejects.toMatchObject({ code: 'passwords-denied' })
    touch.answer = true
    expect(await svc.unlock()).toMatchObject({ locked: false })
    expect(auth.prompt).toHaveBeenLastCalledWith('show your passwords')
    expect(events('passwords:changed').at(-1)).toMatchObject({ locked: false })
    tick(UNLOCKED_MS - 1)
    expect(await svc.list()).toEqual([]) // a look: open for another five minutes
    tick(UNLOCKED_MS - 1)
    expect((await svc.status()).locked).toBe(false)
    tick(1)
    expect((await svc.status()).locked).toBe(true)
    await svc.unlock()
    expect(await svc.lock()).toMatchObject({ locked: true })
    expect(events('passwords:changed').at(-1)).toMatchObject({ locked: true })
  })

  it('tells the UI when it locked on its own', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { svc, tick, events } = await setup()
      await svc.unlock()
      tick(UNLOCKED_MS)
      await vi.advanceTimersByTimeAsync(UNLOCKED_MS)
      expect(events('passwords:changed').at(-1)).toMatchObject({ locked: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it('without Touch ID (lid closed, no sensor): the Mac’s password — and a pause after five wrong ones', async () => {
    const { svc, tick } = await setup({ touch: false })
    await expect(svc.unlock()).rejects.toMatchObject({ code: 'passwords-touch-id' })
    for (let i = 0; i < 5; i++) await expect(svc.unlock('wrong')).rejects.toMatchObject({ code: 'passwords-denied' })
    await expect(svc.unlock('mac-pw')).rejects.toMatchObject({ code: 'passwords-wait' })
    tick(60_000)
    expect(await svc.unlock('mac-pw')).toMatchObject({ locked: false, touchId: false })
    await expect(svc.unlock('wrong')).rejects.toMatchObject({ code: 'passwords-denied' }) // the count started again
  })

  it('saves, changes, deletes, restores and removes logins — encrypted on disk, read back by the next start', async () => {
    const { svc, file, deps, tick, events } = await setup()
    await svc.unlock()
    const a = await svc.save(login())
    expect(a).toMatchObject({ title: 'github.com', urls: ['https://github.com/login'], username: 'robin', created: a.updated })
    expect(events('passwords:changed').at(-1)).toMatchObject({ count: 1 })
    await expect(svc.save(login({ otp: 'not a key!' }))).rejects.toMatchObject({ code: 'passwords-otp' })
    const b = await svc.save({ title: ' Mail ', urls: [' https://mail.dev ', ''], username: ' me ', password: 'short', notes: 'n', otp: ` ${KEY} ` })
    expect(b).toMatchObject({ title: 'Mail', urls: ['https://mail.dev'], username: 'me', otp: KEY })
    const c = await svc.save({ title: '', urls: [], username: 'only-me', password: 'short', notes: '' })
    expect(c.title).toBe('only-me')
    expect(await svc.list()).toEqual([
      expect.objectContaining({ title: 'github.com', hasOtp: false, weak: false, reused: false }),
      expect.objectContaining({ title: 'Mail', hasOtp: true, weak: true, reused: true }),
      expect.objectContaining({ title: 'only-me', weak: true, reused: true })
    ])
    tick(1000)
    const changed = await svc.save({ ...login({ password: 'new-Secret-pw9' }), id: a.id })
    expect(changed).toMatchObject({ id: a.id, created: a.created, updated: a.created + 1000, password: 'new-Secret-pw9' })
    // what is shown is a copy
    const got = await svc.get(a.id)
    got.urls.push('https://evil.dev')
    expect((await svc.get(a.id)).urls).toEqual(['https://github.com/login'])
    await expect(svc.get('nope')).rejects.toMatchObject({ code: 'passwords-not-found' })

    await svc.remove(c.id)
    expect((await svc.status()).count).toBe(2)
    expect((await svc.list()).find((s) => s.id === c.id)).toMatchObject({ deleted: expect.any(Number), reused: false })
    // a deleted login can still be edited (and stays deleted)
    expect(await svc.save({ ...login({ title: 'Later' }), id: c.id })).toMatchObject({ deleted: expect.any(Number) })
    await svc.restore(c.id)
    expect((await svc.get(c.id)).deleted).toBeUndefined()
    await expect(svc.purge(c.id)).rejects.toMatchObject({ code: 'passwords-not-deleted' })
    await svc.remove(c.id)
    await svc.purge(c.id)
    await expect(svc.get(c.id)).rejects.toMatchObject({ code: 'passwords-not-found' })

    const raw = await readFile(file, 'utf8')
    expect(raw).not.toContain('new-Secret-pw9')
    expect(JSON.parse(raw)).toMatchObject({ version: 1, data: expect.stringMatching(/^enc:/) })
    const next = new PasswordService({ ...deps })
    await next.unlock()
    expect((await next.list()).map((s) => s.title)).toEqual(['github.com', 'Mail'])
    // the real clock when none is given
    expect((await new PasswordService({ ...deps, now: undefined }).status()).locked).toBe(true)
  })

  it('a write that fails is reported — and the next one still goes through', async () => {
    const { svc, deps } = await setup()
    await svc.unlock()
    const failing = vi.spyOn(deps.cipher!, 'encrypt').mockRejectedValueOnce(new Error('keychain busy'))
    await expect(svc.save(login())).rejects.toThrow('keychain busy')
    failing.mockRestore()
    await svc.save(login({ username: 'next' }))
    expect(await svc.list()).toHaveLength(2)
  })

  it('forgets what was deleted over 30 days ago; a keychain that can’t open the file leaves it as it is', async () => {
    const { svc, file, deps, tick } = await setup()
    await svc.unlock()
    const a = await svc.save(login())
    await svc.remove(a.id)
    await svc.save(login({ username: 'kept' }))
    tick(30 * 86_400_000 + 1)
    const later = new PasswordService({ ...deps })
    await later.unlock()
    expect((await later.list()).map((s) => s.username)).toEqual(['kept'])
    await vi.waitFor(async () => expect(JSON.parse(await new PasswordService({ ...deps }).status().then(() => readFile(file, 'utf8'))).data).toBeDefined())

    const before = await readFile(file, 'utf8')
    const other = new PasswordService({ ...deps, cipher: { encrypt: cipher.encrypt, decrypt: async () => Promise.reject(new Error('no')) } })
    expect(await other.status()).toMatchObject({ available: true, count: 0 })
    await other.unlock()
    await expect(other.list()).rejects.toMatchObject({ code: 'passwords-unreadable' })
    await other.pageForm('t', 'https://github.com/')
    await other.pageSubmit('t', 'https://github.com/', 'u', 'p')
    expect(other.prompts()).toEqual({ logins: [], offers: [] })
    expect(await readFile(file, 'utf8')).toBe(before)
    // a store without logins in it reads as empty
    await writeFile(file, JSON.stringify({ version: 1, data: await cipher.encrypt('{}') }))
    const empty = new PasswordService({ ...deps })
    await empty.unlock()
    expect(await empty.list()).toEqual([])
    await writeFile(file, JSON.stringify({ version: 1 }))
    const bare = new PasswordService({ ...deps })
    await bare.unlock()
    expect(await bare.list()).toEqual([])
  })

  it('shows verification codes that run out on time; leaves out deleted logins and keys it can’t read', async () => {
    const { svc, now } = await setup()
    await svc.unlock()
    const a = await svc.save(login({ otp: `otpauth://totp/GitHub:robin?secret=${KEY}&period=30` }))
    const b = await svc.save(login({ username: 'old', otp: KEY }))
    await svc.remove(b.id)
    await svc.import(`Title,URL,Username,Password,OTPAuth\nBad,https://bad.dev,u,p,bad!key\n`)
    const codes = await svc.codes()
    expect(codes).toEqual([{ id: a.id, code: expect.stringMatching(/^\d{6}$/), period: 30, expires: Math.floor(now() / 30_000) * 30_000 + 30_000 }])
  })

  it('imports an export — new logins added, changed passwords and keys updated, the rest skipped — and exports like Apple', async () => {
    const { svc, publish } = await setup()
    await svc.unlock()
    await svc.save(login({ username: 'robin', password: 'old-Password-1' }))
    const csv = [
      'Title,URL,Username,Password,Notes,OTPAuth',
      'GitHub,https://github.com/,robin,new-Password-2,,',
      'GitHub,https://github.com/,robin,new-Password-2,,', // the same again: nothing new
      `Mail,https://mail.dev/,me,pw,,${KEY}`,
      ',,,,,',
      'NoSite,,someone,pw,,',
      'NoPassword,https://np.dev/,someone2,,,'
    ].join('\n')
    expect(await svc.import(csv)).toEqual({ added: 3, updated: 1, skipped: 1 })
    expect((await svc.import(csv)).updated).toBe(0)
    expect(await svc.import(`Title,URL,Username,Password,OTPAuth\nMail,https://mail.dev/,me,pw,otpauth://totp/m?secret=${KEY}`)).toEqual({ added: 0, updated: 1, skipped: 0 })
    publish.mockClear()
    expect(await svc.import('Title,URL,Username,Password\nGitHub,https://github.com/,robin,new-Password-2')).toEqual({ added: 0, updated: 0, skipped: 1 })
    expect(publish).not.toHaveBeenCalled() // nothing changed: nothing written
    const mail = (await svc.list()).find((s) => s.title === 'Mail')!
    await svc.remove(mail.id)
    expect(await svc.export()).toBe('Title,URL,Username,Password,Notes,OTPAuth\ngithub.com,https://github.com/login,robin,new-Password-2,,\nNoSite,,someone,pw,,\nNoPassword,https://np.dev/,someone2,,,\n')
  })
})

describe('PasswordService: the owner’s phones', () => {
  it('a phone is set up once with the Mac’s password, then opens its passwords with its own key — for itself only', async () => {
    const { svc, auth, tick, events } = await setup()
    expect(await svc.status('phone')).toEqual({ available: true, locked: true, touchId: false, count: 0, enrolled: false })
    // Touch ID is the Mac's: a phone can't ask for it, and has no key before it is set up.
    await expect(svc.unlock(undefined, 'phone')).rejects.toMatchObject({ code: 'passwords-touch-id' })
    expect(auth.prompt).not.toHaveBeenCalled()
    await expect(svc.unlockWithKey('guess', 'phone')).rejects.toMatchObject({ code: 'passwords-not-set-up' })
    await expect(svc.enroll('wrong', 'phone')).rejects.toMatchObject({ code: 'passwords-denied' })
    const { key, status } = await svc.enroll('mac-pw', 'phone')
    expect(key).toMatch(/^[\w-]{43}$/)
    expect(status).toEqual({ available: true, locked: false, touchId: false, count: 0, enrolled: true, store: expect.any(String) })
    // Open on the phone, not on the desktop — and the desktop hears of nothing but the store's change.
    expect(await svc.status()).toMatchObject({ locked: true })
    await expect(svc.list()).rejects.toMatchObject({ code: 'passwords-locked' })
    const saved = await svc.save(login(), 'phone')
    expect((await svc.list('phone')).map((e) => e.id)).toEqual([saved.id])
    expect((await svc.get(saved.id, 'phone')).password).toBe('kozdyj-3Hupxy-ribvih')
    expect(events('passwords:changed').every((s) => s.locked)).toBe(true)
    // A few minutes after its last look, the phone's are locked again; its key opens them.
    tick(UNLOCKED_MS)
    await expect(svc.list('phone')).rejects.toMatchObject({ code: 'passwords-locked' })
    expect(await svc.unlockWithKey(key, 'phone')).toMatchObject({ locked: false, enrolled: true })
    await svc.remove(saved.id, 'phone')
    await svc.restore(saved.id, 'phone')
    await svc.save(login({ id: saved.id, otp: KEY }), 'phone')
    expect((await svc.codes('phone')).map((c) => c.id)).toEqual([saved.id])
    await svc.remove(saved.id, 'phone')
    await svc.purge(saved.id, 'phone')
    // Another device has its own: not open, not set up.
    expect(await svc.status('tablet')).toMatchObject({ locked: true, enrolled: false })
    // The Mac's password opens a phone as well (its key lost, the phone reset).
    await svc.lock('phone')
    expect(await svc.unlock('mac-pw', 'phone')).toMatchObject({ locked: false })
  })

  it('wrong keys and passwords make that device wait — not the desktop; a new setup voids the old key', async () => {
    const { svc, tick } = await setup()
    const first = await svc.enroll('mac-pw', 'phone')
    for (let i = 0; i < 5; i++) await expect(svc.unlockWithKey('wrong', 'phone')).rejects.toMatchObject({ code: 'passwords-denied' })
    await expect(svc.unlockWithKey(first.key, 'phone')).rejects.toMatchObject({ code: 'passwords-wait' })
    await expect(svc.unlock('mac-pw', 'phone')).rejects.toMatchObject({ code: 'passwords-wait' })
    expect(await svc.unlock('mac-pw')).toMatchObject({ locked: false })
    tick(60_000)
    expect(await svc.unlockWithKey(first.key, 'phone')).toMatchObject({ locked: false })
    const second = await svc.enroll('mac-pw', 'phone')
    expect(second.key).not.toBe(first.key)
    await expect(svc.unlockWithKey(first.key, 'phone')).rejects.toMatchObject({ code: 'passwords-denied' })
    expect(await svc.unlockWithKey(second.key, 'phone')).toMatchObject({ locked: false })
  })

  it('the desktop’s lock locks every phone; a phone’s lock only itself', async () => {
    const { svc } = await setup()
    await svc.unlock()
    await svc.enroll('mac-pw', 'phone')
    expect(await svc.lock('phone')).toMatchObject({ locked: true })
    expect(await svc.status()).toMatchObject({ locked: false })
    await svc.unlock('mac-pw', 'phone')
    await svc.lock()
    expect(await svc.status('phone')).toMatchObject({ locked: true })
  })

  it('lists the phones set up, by name — one no longer paired loses its key; the desktop or the phone itself takes a key back', async () => {
    const paired = [{ id: 'phone', name: 'iPhone' }, { id: 'tablet', name: 'iPad' }]
    const { svc, deps, file } = await setup({ devices: async () => paired })
    const phone = await svc.enroll('mac-pw', 'phone')
    await svc.enroll('mac-pw', 'tablet')
    await svc.enroll('mac-pw', 'old')
    await expect(svc.devices()).rejects.toMatchObject({ code: 'passwords-locked' })
    await svc.unlock()
    expect((await svc.devices()).map((d) => [d.id, d.name])).toEqual([['phone', 'iPhone'], ['tablet', 'iPad']])
    // Read back by the next start: the unpaired one is gone from the file too.
    await vi.waitFor(async () => expect(await readFile(file, 'utf8')).toBeDefined())
    const later = new PasswordService({ ...deps })
    expect(await later.unlockWithKey(phone.key, 'phone')).toMatchObject({ enrolled: true })
    await expect(later.unlockWithKey('x', 'old')).rejects.toMatchObject({ code: 'passwords-not-set-up' })
    // A device only takes its own back — no unlock needed for that.
    await expect(svc.forgetDevice('tablet', 'phone')).rejects.toMatchObject({ code: 'passwords-not-yours' })
    await svc.forgetDevice('phone', 'phone')
    expect(await svc.status('phone')).toMatchObject({ locked: true, enrolled: false })
    await expect(svc.unlockWithKey(phone.key, 'phone')).rejects.toMatchObject({ code: 'passwords-not-set-up' })
    await svc.forgetDevice('tablet')
    await svc.forgetDevice('nobody')
    expect(await svc.devices()).toEqual([])
    await svc.lock()
    await expect(svc.forgetDevice('tablet')).rejects.toMatchObject({ code: 'passwords-locked' })
  })

  it('without the list of paired devices (or when it fails) the phones keep their keys, named by id', async () => {
    const { svc } = await setup()
    await svc.enroll('mac-pw', 'phone')
    await svc.unlock()
    expect((await svc.devices()).map((d) => d.name)).toEqual(['phone'])
    const failing = await setup({ devices: () => Promise.reject(new Error('offline')) })
    await failing.svc.enroll('mac-pw', 'phone')
    await failing.svc.unlock()
    expect((await failing.svc.devices()).map((d) => d.name)).toEqual(['phone'])
  })
})

describe('PasswordService: the browser', () => {
  async function withLogins() {
    const s = await setup()
    await s.svc.unlock()
    const gh = await s.svc.save(login())
    const work = await s.svc.save(login({ username: 'work', password: 'work-Pass-77' }))
    const gone = await s.svc.save(login({ username: 'gone' }))
    await s.svc.remove(gone.id)
    await s.svc.lock()
    s.publish.mockClear()
    return { ...s, gh, work, gone }
  }

  it('offers the saved logins (user names only) where a tab shows a login form of their site', async () => {
    const { svc, gh, work, events } = await withLogins()
    await svc.pageForm('t1', 'https://github.com/session')
    const shown = { tabId: 't1', site: 'github.com', accounts: [{ id: gh.id, username: 'robin' }, { id: work.id, username: 'work' }] }
    expect(svc.prompts().logins).toEqual([shown])
    expect(events('passwords:prompts')).toEqual([{ logins: [shown], offers: [] }])
    await svc.pageForm('t1', 'https://github.com/session') // the same again: nothing new to tell
    expect(events('passwords:prompts')).toHaveLength(1)
    await svc.pageForm('t1', 'https://gitlab.com/') // another site, nothing saved for it
    expect(svc.prompts().logins).toEqual([])
    expect(events('passwords:prompts')).toHaveLength(2)
    await svc.pageForm('t2', 'about:blank')
    await svc.pageForm('t2', 'https://nothing.dev/')
    expect(events('passwords:prompts')).toHaveLength(2)
    await svc.pageForm('t1', 'https://github.com/')
    svc.dismissLogin('t1')
    svc.dismissLogin('t1')
    expect(svc.prompts().logins).toEqual([])
    expect(events('passwords:prompts')).toHaveLength(4)
  })

  it('types a login into its own site’s form — after Touch ID when locked, never into another site', async () => {
    const { svc, gh, work, gone, fill, touch, auth } = await withLogins()
    await svc.pageForm('t1', 'https://github.com/session')
    touch.answer = false
    await expect(svc.fill('t1', gh.id)).rejects.toMatchObject({ code: 'passwords-denied' })
    touch.answer = true
    await svc.fill('t1', gh.id)
    expect(auth.prompt).toHaveBeenCalledTimes(3) // the unlock to save them, the one refused, this one
    expect(fill).toHaveBeenLastCalledWith('t1', { site: 'github.com', username: 'robin', password: 'kozdyj-3Hupxy-ribvih' })
    await svc.fill('t1', work.id) // open now: no second Touch ID
    expect(auth.prompt).toHaveBeenCalledTimes(3)
    await expect(svc.fill('t1', gone.id)).rejects.toMatchObject({ code: 'passwords-wrong-site' })
    await expect(svc.fill('t9', gh.id)).rejects.toMatchObject({ code: 'passwords-wrong-site' })
    const other = await svc.save(login({ urls: ['https://gitlab.com'], username: 'x' }))
    await expect(svc.fill('t1', other.id)).rejects.toMatchObject({ code: 'passwords-wrong-site' })
    fill.mockReturnValueOnce(false)
    await expect(svc.fill('t1', gh.id)).rejects.toMatchObject({ code: 'passwords-no-form' })
  })

  it('locked without Touch ID: the bar asks for the Mac’s password first; no browser to type into: no form', async () => {
    const s = await setup({ touch: false, fill: undefined })
    await s.svc.unlock('mac-pw')
    const gh = await s.svc.save(login())
    await s.svc.lock()
    await s.svc.pageForm('t1', 'https://github.com/')
    await expect(s.svc.fill('t1', gh.id)).rejects.toMatchObject({ code: 'passwords-locked' })
    await s.svc.unlock('mac-pw')
    await expect(s.svc.fill('t1', gh.id)).rejects.toMatchObject({ code: 'passwords-no-form' })
  })

  it('offers to save a new login, to update a changed one; remembers a first page’s user name and “never”', async () => {
    const { svc, gh, tick, events } = await withLogins()
    await svc.pageSubmit('t1', 'https://github.com/session', 'robin', 'kozdyj-3Hupxy-ribvih') // saved like this already
    await svc.pageSubmit('t1', 'https://github.com/session', '', '') // no password sent
    await svc.pageSubmit('t1', 'about:blank', 'u', 'p')
    expect(svc.prompts().offers).toEqual([])
    await svc.pageSubmit('t1', 'https://github.com/session', 'robin', 'changed-Pass-1')
    expect(svc.prompts().offers).toEqual([{ id: expect.any(String), tabId: 't1', site: 'github.com', username: 'robin', update: true }])
    expect(JSON.stringify(events('passwords:prompts'))).not.toContain('changed-Pass-1')
    // A sign-in in two steps (Google): the user name from the first page.
    svc.pageIdentifier('t2', 'https://accounts.google.com/v3/signin/identifier', 'me@gmail.com')
    svc.pageIdentifier('t2', 'about:blank', 'ignored')
    svc.pageIdentifier('t2', 'https://accounts.google.com/', '')
    await svc.pageSubmit('t2', 'https://accounts.google.com/v3/signin/challenge/pwd', '', 'g-Secret-pw1')
    expect(svc.prompts().offers.find((o) => o.tabId === 't2')).toMatchObject({ site: 'google.com', username: 'me@gmail.com', update: false })
    // … not from another site's, nor after ten minutes
    await svc.pageSubmit('t2', 'https://gitlab.com/', '', 'x-Secret-pw2')
    expect(svc.prompts().offers.find((o) => o.tabId === 't2')).toMatchObject({ site: 'gitlab.com', username: '' })
    tick(10 * 60_000)
    await svc.pageSubmit('t2', 'https://accounts.google.com/pwd', '', 'g-Secret-pw1')
    expect(svc.prompts().offers.find((o) => o.tabId === 't2')).toMatchObject({ username: '' })

    // Saving needs no Touch ID: the changed password replaces the old one, a new login is added.
    const update = svc.prompts().offers.find((o) => o.tabId === 't1')!
    await svc.answerOffer(update.id, 'save')
    await svc.answerOffer(update.id, 'save') // answered already
    await svc.pageSubmit('t3', 'https://www.example.co.uk/login', 'new', 'n-Secret-pw3')
    await svc.answerOffer(svc.prompts().offers.find((o) => o.tabId === 't3')!.id, 'save')
    expect(svc.prompts().logins.find((l) => l.tabId === 't3')).toMatchObject({ site: 'example.co.uk', accounts: [{ username: 'new' }] })
    await svc.unlock()
    expect((await svc.get(gh.id)).password).toBe('changed-Pass-1')
    expect((await svc.list()).find((s) => s.username === 'new')).toMatchObject({ title: 'example.co.uk', urls: ['https://www.example.co.uk'] })

    // "Never for this site" — and "not now"
    await svc.answerOffer(svc.prompts().offers.find((o) => o.tabId === 't2')!.id, 'never')
    await svc.pageSubmit('t2', 'https://mail.google.com/', 'me', 'other-Pass-1')
    expect(svc.prompts().offers.find((o) => o.tabId === 't2')).toBeUndefined()
    await svc.pageSubmit('t4', 'https://gitlab.com/', 'a', 'b-Secret-pw4')
    await svc.pageSubmit('t6', 'https://gitlab.com/', 'c', 'd-Secret-pw4')
    await svc.answerOffer(svc.prompts().offers.find((o) => o.tabId === 't4')!.id, 'never')
    await svc.answerOffer(svc.prompts().offers.find((o) => o.tabId === 't6')!.id, 'never') // said already: once in the list
    await svc.pageSubmit('t5', 'https://gitlab.com/', 'a', 'b-Secret-pw4')
    expect(svc.prompts().offers).toEqual([])
    await svc.pageSubmit('t5', 'https://bitbucket.org/', 'a', 'b-Secret-pw4')
    await svc.answerOffer(svc.prompts().offers[0].id, 'dismiss')
    expect(svc.prompts().offers).toEqual([])
  })

  it('a tab that closes takes its bars and first-page user name with it', async () => {
    const { svc, events } = await withLogins()
    await svc.pageForm('t1', 'https://github.com/')
    await svc.pageSubmit('t2', 'https://gitlab.com/', 'a', 'b-Secret-pw4')
    svc.pageIdentifier('t3', 'https://accounts.google.com/', 'me')
    const before = events('passwords:prompts').length
    svc.forgetTab('t1')
    svc.forgetTab('t2')
    svc.forgetTab('t3')
    svc.forgetTab('t3')
    expect(svc.prompts()).toEqual({ logins: [], offers: [] })
    expect(events('passwords:prompts')).toHaveLength(before + 2)
    await svc.pageSubmit('t3', 'https://accounts.google.com/pwd', '', 'g-Secret-pw1')
    expect(svc.prompts().offers[0]).toMatchObject({ username: '' })
  })
})

describe('PasswordService: the copy on the owner’s phone', () => {
  it('gives whole logins at once and takes back what was changed there, unless it changed here too', async () => {
    const { svc, tick } = await setup()
    await expect(svc.readMany(['x'], 'phone')).rejects.toMatchObject({ code: 'passwords-locked' })
    await svc.enroll('mac-pw', 'phone')
    await svc.save(login({ username: 'andere' }), 'phone')
    const a = await svc.save(login(), 'phone')
    expect(await svc.readMany([a.id, 'gone'], 'phone')).toEqual([a])
    const known = `${a.updated}:0`
    tick(1000)
    const changed = await svc.put({ ...a, password: 'vom Handy', updated: a.updated + 500 }, known, 'phone')
    expect(await svc.get(changed.id, 'phone')).toMatchObject({ password: 'vom Handy', updated: a.updated + 500 })
    await expect(svc.put({ ...a, password: 'zu spät' }, known, 'phone')).rejects.toMatchObject({ code: 'conflict' })
    // Deleting counts as a change, though the login itself stays as it was.
    await svc.remove(a.id, 'phone')
    await expect(svc.put(changed, `${changed.updated}:0`, 'phone')).rejects.toMatchObject({ code: 'conflict' })
    // A phone whose clock stands still: another version all the same.
    const now = (await svc.get(a.id, 'phone')) as Required<Awaited<ReturnType<typeof svc.get>>>
    expect((await svc.put({ ...now, notes: 'x' }, `${now.updated}:${now.deleted}`, 'phone')).updated).toBe(now.updated + 1)
  })

  it('takes a new login from the phone once, and no nonsense for its code', async () => {
    const { svc } = await setup()
    await svc.enroll('mac-pw', 'phone')
    const made = { id: 'vom-handy', ...login({ title: 'X' }), created: 1, updated: 2 } as never
    await svc.put(made, undefined, 'phone')
    await expect(svc.put(made, undefined, 'phone')).rejects.toMatchObject({ code: 'conflict' })
    expect(await svc.put({ ...(made as object), id: 'd', otp: KEY } as never, undefined, 'phone')).toMatchObject({ otp: KEY })
    await expect(svc.put({ ...(made as object), id: 'b', otp: '!!' } as never, undefined, 'phone')).rejects.toMatchObject({ code: 'passwords-otp' })
    await expect(svc.put({ ...(made as object), id: 'c' } as never, '2:0', 'phone')).rejects.toMatchObject({ code: 'conflict' })
  })

  it('has a name for its store that stays, also one from before', async () => {
    const first = await setup()
    await first.svc.enroll('mac-pw', 'phone')
    const { store } = await first.svc.status('phone')
    expect(store).toBeTruthy()
    expect(await first.svc.status()).not.toHaveProperty('store')
    expect((await new PasswordService(first.deps).status('phone')).store).toBe(store)
    await writeFile(first.file, JSON.stringify({ version: 1, data: await cipher.encrypt(JSON.stringify({ entries: [], never: [], devices: [{ id: 'phone', hash: '', added: 1 }] })) }))
    const named = (await new PasswordService(first.deps).status('phone')).store
    expect(named).toBeTruthy()
    expect((await new PasswordService(first.deps).status('phone')).store).toBe(named)
  })
})
