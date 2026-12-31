import {
  app,
  BrowserWindow,
  clipboard,
  Menu,
  nativeTheme,
  session,
  shell,
  WebContentsView,
  type HandlerDetails,
  type MenuItemConstructorOptions,
  type WebContents,
  type WebFrameMain,
  type WindowOpenHandlerResponse
} from 'electron'
import type { BrowserGo, BrowserPane, BrowserProfile, ViewBounds } from '@shared/types/browser'
import { siteOf } from '@shared/types/passwords'
import { labels } from '../../services/browser/labels'
import type { AutomationTarget, BrowserHost, BrowserHostEvents, FillLogin, MenuEntry, TabNavigation } from '../../services/browser/types'
import { hostOf, originOf } from '../../services/browser/url'
import { ExtensionPopup, loadExtension, unloadExtension } from './extensions'
import { FullscreenHint } from './fullscreenHint'
import { Gesture } from './gestures'
import { contextMenu, type ContextActions } from './menus'
import { clearPrivate, partitionOf, profileSession } from './partitions'
import { FILL_CHANNEL, isLoginMessage, LOGIN_CHANNEL } from './loginForms'
import { followSignIn, type SessionTarget } from './session'
import { isFullScreenKey, matchShortcut, workspaceKey } from './shortcuts'

/** Where views go before the browser was first on screen (agent tabs still need a size). */
const DEFAULT_BOUNDS: ViewBounds = { x: 0, y: 0, width: 1280, height: 800 }
/** CDP stays attached this long after an agent's last command. */
const DEBUGGER_IDLE_MS = 60_000
/** Favicons bigger than this are not worth carrying around. */
const MAX_FAVICON_BYTES = 32 * 1024
const MAC = process.platform === 'darwin'
/** A world of Mindeck's own in the page: its scripts can't have replaced the DOM's functions there (0 is the page's, 999 the preload's). */
const OWN_WORLD = 1001

/** The window's host of the moment — the browser session asks it (one window at a time). */
let current: SessionTarget | null = null

/** Popup size from window.open's features ("width=500,height=600"), within reason. */
export function popupSize(features: string): { width: number; height: number } {
  const get = (key: string, fallback: number) => {
    const m = new RegExp(`(?:^|,)\\s*${key}\\s*=\\s*(\\d+)`, 'i').exec(features)
    return m ? Math.max(320, Math.min(1600, Number(m[1]))) : fallback
  }
  return { width: get('width', 520), height: get('height', 680) }
}

/** Picture in picture for the video under the pointer (page coordinates) — or out of it again. */
export function pipScript(x: number, y: number): string {
  return `(() => {
  const video = document.elementsFromPoint(${x}, ${y}).find((e) => e instanceof HTMLVideoElement)
  if (!video) return
  if (document.pictureInPictureElement === video) return document.exitPictureInPicture()
  return video.requestPictureInPicture()
})()`
}

/** Native menu items from the core's entries. */
export function menuTemplate(entries: MenuEntry[]): MenuItemConstructorOptions[] {
  return entries.map((e): MenuItemConstructorOptions => {
    if ('separator' in e) return { type: 'separator' }
    if (e.submenu) return { label: e.label, enabled: e.enabled ?? true, submenu: menuTemplate(e.submenu) }
    return { label: e.label, enabled: e.enabled ?? true, click: () => e.run(), ...(e.checked !== undefined ? { type: 'checkbox', checked: e.checked } : {}) }
  })
}

/**
 * The browser's web views inside the Mindeck window (architecture §12.9):
 * one WebContentsView per tab, in the `persist:mindeck-browser` profile (or
 * a private tab's in-memory one, or the agents' container) — sandboxed, no
 * preload, no Node, nothing of Mindeck's bridge. Views sit on top of the UI;
 * the renderer tells where (`setBounds`) and freezes them as a picture while
 * its own menus or dialogs cover that area. In a split two views are on
 * screen, each in its own pane. A page in HTML fullscreen (a video) covers
 * the whole window until Escape, with a hint on top that says whose page it is.
 */
export class ElectronBrowserHost implements BrowserHost {
  private readonly views = new Map<string, WebContentsView>()
  private readonly zooms = new Map<string, number>()
  /** Each tab's Chromium partition (its profile). */
  private readonly partitions = new Map<string, string>()
  private readonly idle = new Map<string, NodeJS.Timeout>()
  private readonly saveAs = new Set<string>()
  /** The frame of each tab's last login form — where a saved login goes — and its page (the tab's, or its sign-in popup's). */
  private readonly loginFrames = new Map<string, { frame: WebFrameMain; page: WebContents }>()
  private readonly extensionPopup: ExtensionPopup
  private readonly hint: FullscreenHint
  /** Windows pages wanted to open on their own, by tab and site: the last address each, while the user is asked. */
  private readonly unasked = new Map<string, string>()
  private shown?: string
  /** The other page of a split on screen. */
  private beside?: string
  /** Where the pages of a split go, by tab. */
  private panes = new Map<string, ViewBounds>()
  /** The tab whose page is in HTML fullscreen. */
  private fullscreen?: string
  private bounds: ViewBounds | null = null
  /** The browser's pane has the focus: its keys work while the Mindeck UI has the keyboard. */
  private keys = true
  private frozen = false
  /** Bumped by every freeze and unfreeze: a picture that arrives after an unfreeze does not freeze. */
  private freezeSeq = 0
  private readonly target: SessionTarget
  private readonly onMainInput = (event: Electron.Event, input: Electron.Input) => {
    if (!this.bounds || !this.keys) return
    const action = matchShortcut(input, MAC)
    if (!action) return
    event.preventDefault()
    this.events.shortcut(action)
  }
  private readonly onResize = () => this.layout()

  constructor(
    private readonly win: BrowserWindow,
    private readonly events: BrowserHostEvents
  ) {
    this.target = { events, tabOf: (contents) => this.tabOf(contents), takeSaveAs: (url) => this.saveAs.delete(url) }
    current = this.target
    profileSession(undefined, () => current)
    this.extensionPopup = new ExtensionPopup(win, (url) => events.openTab(url, { background: false }))
    this.hint = new FullscreenHint(win)
    // The browser's keys also work while the Mindeck UI (the address bar) has the focus.
    win.webContents.on('before-input-event', this.onMainInput)
    win.on('resize', this.onResize)
  }

  create(tabId: string, url: string, opts: { agent?: boolean; zoom?: number; muted?: boolean; profile?: BrowserProfile; history?: TabNavigation } = {}): void {
    profileSession(opts.profile, () => current)
    const partition = partitionOf(opts.profile)
    const view = new WebContentsView({
      webPreferences: {
        partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: true,
        safeDialogs: true,
        // The page preload in frames too (a login form in a frame of the page's own site) — it stays
        // sandboxed there, without Node, as in the page itself.
        nodeIntegrationInSubFrames: true,
        // An agent's tab keeps running while nobody looks at it.
        backgroundThrottling: !opts.agent
      }
    })
    view.setVisible(false)
    this.win.contentView.addChildView(view)
    this.views.set(tabId, view)
    this.partitions.set(tabId, partition)
    if (opts.zoom && opts.zoom !== 1) this.zooms.set(tabId, opts.zoom)
    const contents = view.webContents
    if (opts.muted) contents.setAudioMuted(true)
    this.wire(tabId, contents)
    this.layout()
    // Failures arrive as did-fail-load. A tab from the last session gets its back/forward list back
    // (and just its page, should the list not come back at all).
    const load = () => void contents.loadURL(url).catch(() => {})
    if (!opts.history) return load()
    void contents.navigationHistory.restore({ entries: opts.history.entries, index: opts.history.index }).catch(() => {
      if (!contents.isDestroyed() && !contents.getURL()) load()
    })
  }

  navigation(tabId: string): TabNavigation | undefined {
    const c = this.contents(tabId)
    if (!c) return undefined
    const entries = c.navigationHistory.getAllEntries().map((e) => ({ url: e.url, title: e.title }))
    return { entries, index: c.navigationHistory.getActiveIndex() }
  }

  destroy(tabId: string): void {
    const view = this.views.get(tabId)
    if (!view) return
    this.views.delete(tabId)
    this.zooms.delete(tabId)
    this.partitions.delete(tabId)
    this.loginFrames.delete(tabId)
    if (this.fullscreen === tabId) {
      this.fullscreen = undefined
      this.hint.hide()
    }
    clearTimeout(this.idle.get(tabId))
    this.idle.delete(tabId)
    // On window close the window is gone already; its views' pages still need closing.
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view)
    if (!view.webContents.isDestroyed()) view.webContents.close()
  }

  load(tabId: string, url: string): void {
    void this.contents(tabId)?.loadURL(url).catch(() => {})
  }

  go(tabId: string, action: BrowserGo): void {
    const c = this.contents(tabId)
    if (!c) return
    if (action === 'back') c.navigationHistory.goBack()
    else if (action === 'forward') c.navigationHistory.goForward()
    else if (action === 'reload') c.reload()
    else if (action === 'hardReload') c.reloadIgnoringCache()
    else c.stop()
  }

  show(tabId: string | undefined, beside?: string): void {
    // Another tab comes up: the fullscreen page leaves fullscreen.
    if (this.fullscreen && this.fullscreen !== tabId && this.fullscreen !== beside) this.exitFullscreen(this.fullscreen)
    this.shown = tabId
    this.beside = beside
    this.layout()
  }

  setBounds(bounds: ViewBounds | null, focused = true, panes: BrowserPane[] = []): void {
    this.bounds = bounds
    this.keys = focused
    this.panes = new Map(panes.map((p) => [p.id, p.bounds]))
    this.layout()
  }

  async freeze(): Promise<Record<string, string> | null> {
    const views = this.visible()
    if (!views.length || this.frozen) return null
    const seq = ++this.freezeSeq
    const images = await Promise.all(views.map(([, view]) => view.webContents.capturePage()))
    if (seq !== this.freezeSeq || images.every((image) => image.isEmpty())) return null
    this.frozen = true
    this.layout()
    const shots: Record<string, string> = {}
    views.forEach(([id], i) => {
      if (!images[i].isEmpty()) shots[id] = `data:image/jpeg;base64,${images[i].toJPEG(85).toString('base64')}`
    })
    return shots
  }

  unfreeze(): void {
    this.freezeSeq += 1
    this.frozen = false
    this.layout()
  }

  find(tabId: string, text: string, opts: { forward: boolean; next: boolean }): void {
    // Electron's `findNext` means "start a new search".
    this.contents(tabId)?.findInPage(text, { forward: opts.forward, findNext: !opts.next })
  }

  stopFind(tabId: string): void {
    this.contents(tabId)?.stopFindInPage('clearSelection')
  }

  setZoom(tabId: string, factor: number): void {
    this.zooms.set(tabId, factor)
    this.contents(tabId)?.setZoomFactor(factor)
  }

  setMuted(tabId: string, muted: boolean): void {
    this.contents(tabId)?.setAudioMuted(muted)
  }

  devtools(tabId: string): void {
    const c = this.contents(tabId)
    if (!c) return
    if (c.isDevToolsOpened()) c.closeDevTools()
    else c.openDevTools({ mode: 'detach' })
  }

  print(tabId: string): void {
    this.contents(tabId)?.print()
  }

  popup(entries: MenuEntry[]): void {
    Menu.buildFromTemplate(menuTemplate(entries)).popup({ window: this.win })
  }

  focusUi(): void {
    this.win.webContents.focus()
  }

  setTheme(theme: 'dark' | 'light' | 'system'): void {
    nativeTheme.themeSource = theme
  }

  clearPrivate(): void {
    void clearPrivate().catch((err) => console.error('[browser] clearing the private profile failed', err))
  }

  loadExtension(path: string): Promise<{ id: string }> {
    return loadExtension(path)
  }

  unloadExtension(id: string): void {
    unloadExtension(id)
  }

  openPopup(url: string, anchor: ViewBounds): void {
    this.extensionPopup.open(url, anchor)
  }

  automation(tabId: string): AutomationTarget {
    const view = this.views.get(tabId)
    if (!view) throw Object.assign(new Error('The tab has no page loaded'), { code: 'not-loaded' })
    const c = view.webContents
    return {
      cdp: async <T>(method: string, params?: Record<string, unknown>) => {
        if (!c.debugger.isAttached()) c.debugger.attach('1.3')
        this.keepAttached(tabId, c)
        return (await c.debugger.sendCommand(method, params)) as T
      },
      capture: async () => {
        let image = await c.capturePage(undefined, { stayHidden: true })
        if (image.getSize().width > 1600) image = image.resize({ width: 1600 })
        const { width, height } = image.getSize()
        return { png: image.toPNG().toString('base64'), width, height }
      }
    }
  }

  fillLogin(tabId: string, login: FillLogin): boolean {
    const target = this.loginFrames.get(tabId)
    const frame = target?.frame
    // Only into the page the login is for — the frame may have gone to another site since.
    if (!frame || frame.isDestroyed() || siteOf(frame.url) !== login.site) return false
    frame.send(FILL_CHANNEL, { username: login.username, password: login.password })
    // A sign-in popup went behind the window when its bar was clicked: back in front, filled in.
    if (target.page !== this.contents(tabId)) BrowserWindow.fromWebContents(target.page)?.focus()
    return true
  }

  dispose(): void {
    this.extensionPopup.close()
    this.hint.hide()
    if (!this.win.isDestroyed()) {
      this.win.webContents.removeListener('before-input-event', this.onMainInput)
      this.win.removeListener('resize', this.onResize)
    }
    for (const id of [...this.views.keys()]) this.destroy(id)
    if (current === this.target) current = null
  }

  // --- internals ------------------------------------------------------------------

  private contents(tabId: string): WebContents | undefined {
    return this.views.get(tabId)?.webContents
  }

  private tabOf(contents: WebContents | null | undefined): string | undefined {
    for (const [id, view] of this.views) if (view.webContents === contents) return id
    return undefined
  }

  /** The tabs whose views are on screen: the shown one, and the one beside it once its pane is known. */
  private onScreen(): string[] {
    if (!this.bounds) return []
    return [this.shown, this.beside && this.panes.has(this.beside) ? this.beside : undefined].filter((id): id is string => !!id && this.views.has(id))
  }

  private visible(): [string, WebContentsView][] {
    return this.onScreen().map((id) => [id, this.views.get(id)!])
  }

  /**
   * Every view gets the place (hidden ones too, so pictures of them have a size) — in a split, the
   * pages on screen get their panes; only those are visible. A page in fullscreen gets the whole
   * window instead, over everything else.
   */
  private layout(): void {
    const zoom = this.win.webContents.getZoomFactor()
    const scale = (b: ViewBounds) => ({ x: Math.round(b.x * zoom), y: Math.round(b.y * zoom), width: Math.round(b.width * zoom), height: Math.round(b.height * zoom) })
    const rect = scale(this.bounds ?? DEFAULT_BOUNDS)
    const shown = new Set(this.onScreen())
    const full = this.fullscreen ? this.views.get(this.fullscreen) : undefined
    if (full) {
      const { width, height } = this.win.getContentBounds()
      this.win.contentView.addChildView(full) // on top
      full.setBounds({ x: 0, y: 0, width, height })
      full.setVisible(true)
      this.hint.raise()
    }
    for (const [id, view] of this.views) {
      if (view === full) continue
      const pane = shown.has(id) ? this.panes.get(id) : undefined
      view.setBounds(pane ? scale(pane) : rect)
      view.setVisible(!full && !this.frozen && shown.has(id))
    }
  }

  private exitFullscreen(tabId: string): void {
    void this.contents(tabId)
      ?.executeJavaScriptInIsolatedWorld(OWN_WORLD, [{ code: 'document.fullscreenElement && document.exitFullscreen()' }], true)
      .catch(() => {})
  }

  private onFullscreen(tabId: string, on: boolean): void {
    // A page nobody looks at may not take the window over.
    if (on && !this.onScreen().includes(tabId)) return this.exitFullscreen(tabId)
    if (on) {
      this.fullscreen = tabId
      const url = this.contents(tabId)!.getURL()
      this.hint.show(labels(this.events.locale()).fullscreen(hostOf(url) || url))
    } else if (this.fullscreen === tabId) {
      this.fullscreen = undefined
      this.hint.hide()
    }
    this.layout()
  }

  private keepAttached(tabId: string, c: WebContents): void {
    clearTimeout(this.idle.get(tabId))
    this.idle.set(
      tabId,
      setTimeout(() => {
        this.idle.delete(tabId)
        if (!c.isDestroyed() && c.debugger.isAttached()) c.debugger.detach()
      }, DEBUGGER_IDLE_MS)
    )
  }

  private nav(c: WebContents, url: string) {
    return { url, canGoBack: c.navigationHistory.canGoBack(), canGoForward: c.navigationHistory.canGoForward() }
  }

  private wire(tabId: string, c: WebContents): void {
    const ev = this.events
    const gesture = new Gesture(c)
    c.setWindowOpenHandler((details) => this.windowOpen(tabId, c, gesture, details))
    c.on('did-create-window', (child) => this.popupWindow(tabId, child))
    followSignIn(c)
    this.watchLogins(tabId, c)
    c.on('did-start-loading', () => ev.loading(tabId, true))
    c.on('did-stop-loading', () => ev.loading(tabId, false))
    c.on('did-navigate', (_e, url) => {
      // Chromium zooms per site; Mindeck remembers the user's zoom per tab and site.
      const zoom = this.zooms.get(tabId)
      if (zoom) c.setZoomFactor(zoom)
      ev.navigated(tabId, this.nav(c, url))
      // A page that comes back with its old title (a restored tab, a reload) reports none: its entry knows it.
      const title = c.navigationHistory.getEntryAtIndex(c.navigationHistory.getActiveIndex())?.title
      if (title) ev.title(tabId, title)
    })
    c.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (isMainFrame) ev.navigated(tabId, { ...this.nav(c, url), inPage: true })
    })
    c.on('page-title-updated', (_e, title) => ev.title(tabId, title))
    c.on('page-favicon-updated', (_e, favicons) => void this.favicon(tabId, favicons[0]))
    c.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      // -3 (ERR_ABORTED): the user went elsewhere or stopped — not a failure.
      if (isMainFrame && code !== -3) ev.failed(tabId, { code, description, url })
    })
    c.on('render-process-gone', () => ev.crashed(tabId))
    c.on('audio-state-changed', (e) => ev.audible(tabId, e.audible))
    c.on('media-started-playing', () => ev.media(tabId, true))
    c.on('media-paused', () => ev.media(tabId, false))
    c.on('enter-html-full-screen', () => this.onFullscreen(tabId, true))
    c.on('leave-html-full-screen', () => this.onFullscreen(tabId, false))
    // Element hiding of the ad blocker, as a user style sheet (no script in the page).
    c.on('dom-ready', () => {
      const css = ev.cosmetics(tabId, c.getURL())
      if (css) void c.insertCSS(css, { cssOrigin: 'user' }).catch(() => {})
    })
    c.on('login', (event, details, auth, callback) => {
      event.preventDefault()
      ev.login(tabId, { url: details.url, host: `${auth.host}:${auth.port}`, realm: auth.realm, isProxy: auth.isProxy }, (credentials) =>
        credentials ? callback(credentials.username, credentials.password) : callback()
      )
    })
    c.on('zoom-changed', (_e, direction) => ev.zoomed(tabId, direction))
    c.on('found-in-page', (_e, r) => ev.found({ tabId, active: r.activeMatchOrdinal, matches: r.matches }))
    c.on('console-message', (e) =>
      ev.console(tabId, { level: e.level, message: e.message, ...(e.sourceId ? { source: e.sourceId } : {}), ...(e.lineNumber ? { line: e.lineNumber } : {}), at: new Date().toISOString() })
    )
    c.on('context-menu', (_e, params) =>
      this.popup(contextMenu(params, this.actions(tabId, c), labels(ev.locale()), ev.searchLabel(), app.getApplicationNameForProtocol('https://')))
    )
    c.on('focus', () => {
      if (this.visible().some(([id]) => id === tabId)) return ev.focused(tabId)
      // A page that loads takes the focus. One nobody sees (a background tab, an agent's) gives it back — and doesn't bring the
      // browser up. Not while another app is in front: focusing would fetch Mindeck's window.
      if (!this.win.isDestroyed() && this.win.isFocused()) this.focusUi()
    })
    c.on('before-input-event', (event, input) => {
      if (this.fullscreen === tabId && input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault()
        return this.exitFullscreen(tabId)
      }
      if (isFullScreenKey(input, MAC)) {
        event.preventDefault()
        return this.win.setFullScreen(!this.win.isFullScreen())
      }
      // The workspace's keys (move between panes, split, close …) are the UI's, wherever the keyboard is —
      // except over a fullscreen page, which would stay on top while the keyboard (and its Escape) left it.
      const key = this.fullscreen === tabId ? null : workspaceKey(input, MAC)
      if (key) {
        event.preventDefault()
        this.win.webContents.focus()
        return ev.workspaceKey(key)
      }
      const action = matchShortcut(input, MAC)
      if (!action) return gesture.key(input)
      event.preventDefault()
      ev.shortcut(action, tabId)
    })
  }

  /** The favicon as a data URL, fetched in the page's own profile (the Mindeck UI loads no remote images). */
  private async favicon(tabId: string, url: string | undefined): Promise<void> {
    if (!url) return this.events.favicon(tabId, undefined)
    if (url.startsWith('data:')) return this.events.favicon(tabId, url.length <= MAX_FAVICON_BYTES * 1.4 ? url : undefined)
    try {
      // In the tab's own profile: a private tab's icon is fetched with its cookies, not the user's.
      const res = await session.fromPartition(this.partitions.get(tabId)!).fetch(url)
      const type = (res.headers.get('content-type')?.split(';')[0] || 'image/x-icon').trim().toLowerCase()
      // Only pictures: some servers answer /favicon.ico with an HTML page.
      if (!res.ok || !type.startsWith('image/')) return
      const bytes = Buffer.from(await res.arrayBuffer())
      if (!bytes.length || bytes.length > MAX_FAVICON_BYTES) return
      this.events.favicon(tabId, `data:${type};base64,${bytes.toString('base64')}`)
    } catch {
      // no icon then
    }
  }

  /**
   * A page may open a window after a click or a key, or when the user allowed its site to. Otherwise the
   * user is asked — once, however many windows the page tries; the last one opens then, as a tab.
   */
  private mayOpen(tabId: string, page: WebContents, gesture: Gesture, url: string): boolean {
    if (gesture.take()) return true
    const origin = originOf(page.getURL()) || page.getURL()
    if (this.events.permissionCheck(origin, 'popup')) return true
    const key = `${tabId} ${origin}`
    const asked = this.unasked.has(key)
    this.unasked.set(key, url)
    if (asked) return false
    this.events.permission({ tabId, origin, kind: 'popup' }, (allow) => {
      const last = this.unasked.get(key)!
      this.unasked.delete(key)
      if (allow && /^https?:/i.test(last)) this.events.openTab(last, { background: false, opener: tabId })
    })
    return false
  }

  /** Popups with an opener (sign in with Google, GitHub, Apple) stay real windows; every other new window becomes a tab. */
  private windowOpen(tabId: string, page: WebContents, gesture: Gesture, details: HandlerDetails): WindowOpenHandlerResponse {
    const { url, disposition, features } = details
    if (!this.mayOpen(tabId, page, gesture, url)) return { action: 'deny' }
    if (disposition === 'new-window' && features && /^(https?:|about:blank)/i.test(url)) {
      return {
        action: 'allow',
        outlivesOpener: false,
        overrideBrowserWindowOptions: {
          ...popupSize(features),
          autoHideMenuBar: true,
          // The same profile as its opener — a private tab's sign-in popup is private too.
          webPreferences: { partition: this.partitions.get(tabId)!, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: true }
        }
      }
    }
    if (/^https?:/i.test(url)) this.events.openTab(url, { background: disposition === 'background-tab', opener: tabId })
    return { action: 'deny' }
  }

  /**
   * The login forms (the page preload, loginForms.ts) of a tab's page — its frames of the same site
   * included — or of its sign-in popup, which counts as the tab's. The address is the frame's own,
   * not what a page says.
   */
  private watchLogins(tabId: string, page: WebContents): void {
    page.on('ipc-message', (event, channel, msg) => {
      const frame = event.senderFrame
      if (channel !== LOGIN_CHANNEL || !frame || !isLoginMessage(msg)) return
      // A frame inside the page only of the page's own site: another site's login form in it stays out of the bars.
      if (frame.parent && siteOf(frame.url) !== siteOf(page.getURL())) return
      const current = this.loginFrames.get(tabId)
      if (msg.kind === 'gone') {
        // Another frame's form going says nothing of the one the bar is for.
        if (current && !current.frame.isDestroyed() && current.frame.frameToken !== frame.frameToken) return
        this.loginFrames.delete(tabId)
      }
      if (msg.kind === 'form') this.loginFrames.set(tabId, { frame, page })
      this.events.loginPage(tabId, { kind: msg.kind, url: frame.url, ...(msg.username !== undefined ? { username: msg.username } : {}), ...(msg.password !== undefined ? { password: msg.password } : {}) })
    })
  }

  private popupWindow(tabId: string, child: BrowserWindow): void {
    const page = child.webContents
    // A popup has no address bar: its title says whose page it is, whatever the page calls itself.
    // An empty one is still its opener's.
    const name = (title: string) => {
      const host = hostOf(page.getURL()) || hostOf(this.contents(tabId)?.getURL() ?? '')
      child.setTitle([host, title].filter(Boolean).join(' — '))
    }
    child.on('page-title-updated', (event, title) => {
      event.preventDefault()
      name(title)
    })
    page.on('did-navigate', () => name(''))
    name('')
    followSignIn(page)
    this.watchLogins(tabId, page)
    // The popup closed with the login form the tab's bar is for: the bar goes with it.
    page.once('destroyed', () => {
      if (this.loginFrames.get(tabId)?.page !== page) return
      this.loginFrames.delete(tabId)
      this.events.loginPage(tabId, { kind: 'gone', url: '' })
    })
    const gesture = new Gesture(page)
    page.on('before-input-event', (_event, input) => gesture.key(input))
    page.setWindowOpenHandler(({ url }) => {
      if (this.mayOpen(tabId, page, gesture, url) && /^https?:/i.test(url)) this.events.openTab(url, { background: false })
      return { action: 'deny' }
    })
  }

  private actions(tabId: string, c: WebContents): ContextActions {
    return {
      openTab: (url) => this.events.openTab(url, { background: true, opener: tabId }),
      openPrivate: (url) => this.events.openTab(url, { background: false, private: true }),
      saveAs: (url) => {
        this.saveAs.add(url)
        c.downloadURL(url)
      },
      pictureInPicture: (x, y) => {
        const zoom = c.getZoomFactor()
        void c.executeJavaScript(pipScript(Math.round(x / zoom), Math.round(y / zoom)), true).catch(() => {})
      },
      handoff: (url) => void shell.openExternal(url),
      copyText: (text) => clipboard.writeText(text),
      saveImage: (url) => c.downloadURL(url),
      copyImage: (x, y) => c.copyImageAt(x, y),
      edit: (action) => c[action](),
      replaceMisspelling: (word) => c.replaceMisspelling(word),
      addToDictionary: (word) => void c.session.addWordToSpellCheckerDictionary(word),
      search: (text) => this.events.command(tabId, 'search', text),
      back: () => c.navigationHistory.goBack(),
      forward: () => c.navigationHistory.goForward(),
      reload: () => c.reload(),
      canGoBack: c.navigationHistory.canGoBack(),
      canGoForward: c.navigationHistory.canGoForward(),
      sendToAgent: () => this.events.command(tabId, 'sendToAgent'),
      inspect: (x, y) => c.inspectElement(x, y)
    }
  }
}

export function createBrowserHost(win: BrowserWindow, events: BrowserHostEvents): ElectronBrowserHost {
  return new ElectronBrowserHost(win, events)
}
