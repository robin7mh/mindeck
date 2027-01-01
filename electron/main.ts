import { app, BrowserWindow, crashReporter, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, powerSaveBlocker, protocol, session, shell, systemPreferences, Tray } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { release, type } from 'node:os'
import { pathToFileURL } from 'node:url'
import { migrateLegacyData, mindeckPaths } from './main/lib/paths'
import { onSystemAppearance, runtimeIcon, switchesDock, systemDark, type IconKind } from './main/lib/appIcon'
import { captureConsole, catchCrashes, Logger } from './main/lib/log'
import { electronCipher, electronPlatform, secretsProtected } from './main/platform/electron'
import { DesktopLifecycle, lifecycleLabels, usingMindeck, type LifecycleLabels } from './main/platform/lifecycle'
import { adoptLoginEnv, withUserBin } from './main/platform/loginEnv'
import { registerDesktopIpc } from './ipc/desktop.ipc'
import { createCore, type Core } from './main/core/createCore'
import { bindIpc } from './ipc/registry'
import { autoUpdater } from 'electron-updater'
import { cloudConfig } from './main/services/cloud/config'
import { manualUpdateFile, UpdateService } from './main/services/update/UpdateService'
import { createBrowserHost } from './main/platform/browser/host'
import { isFullScreenKey } from './main/platform/browser/shortcuts'
import { FILE_SCHEME, serveFile } from './main/platform/fileProtocol'
import { appMenuTemplate } from './main/platform/menu'
import { applySeeThrough, seeThroughSupported, seeThroughWindowOptions } from './main/lib/seeThrough'
import { guardSession } from './main/platform/sessionGuard'
import { TRIAL_IDLE_MS } from '@shared/types/cloud'

/** A 1×1 picture for drags whose file has no icon. */
const DRAG_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

/** After this long without keyboard or mouse, the trial clock pauses. */
const IDLE_SECONDS = TRIAL_IDLE_MS / 1000
/** The longest a quit waits for the core to save and stop. */
const DISPOSE_TIMEOUT_MS = 5000

// The fuses keep a signed Mindeck from running as anyone else's Node (electron-builder.yml) — but
// Chromium's own switches are no fuse: with a debugging one, whoever started the app would drive its
// window, bridge included, under Mindeck's name and permissions; with a launcher one, Chromium starts
// their program as or around its own helpers. This runs first: on macOS no helper has started by then
// (tried, on a copy with the release fuses). On Linux the zygote starts earlier, so a zygote prefix may
// have run already (not tried).
const REFUSED_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'renderer-cmd-prefix', 'gpu-launcher', 'utility-cmd-prefix', 'browser-subprocess-path', 'zygote-cmd-prefix']
if (app.isPackaged && REFUSED_SWITCHES.some((name) => app.commandLine.hasSwitch(name))) app.exit(1)

// ~/Mindeck/{data,vault,logs} holds everything — every location derives from paths.ts.
const paths = mindeckPaths()

// Everything the main process says, and every crash it survives, lands in
// ~/Mindeck/logs (rotated); native crashes leave a minidump there — nothing is uploaded.
const logger = new Logger({ dir: paths.logsDir })
captureConsole(logger)
catchCrashes(logger)
app.setPath('crashDumps', join(paths.logsDir, 'crashes'))
crashReporter.start({ uploadToServer: false })

// One Mindeck at a time: a second start (a shortcut, the dock while it runs in the
// background) brings the running one up instead of opening the same data twice.
const primary = app.requestSingleInstanceLock()
if (!primary) app.quit()

// Started from the Finder, the Dock or Spotlight, Mindeck has launchd's bare environment: the user's
// shell is asked for theirs while Electron gets ready, and the core starts with it — agents, git and
// the language servers find what the user's terminal finds (platform/loginEnv.ts).
const loginEnv = primary ? adoptLoginEnv() : undefined

// main/preload are bundled as CommonJS (Electron's well-supported default), so
// __dirname is natively available — no import.meta shim needed.

// electron-vite injects the dev server URL in development. Never in a packaged app: the variable would
// put anyone's page into the window, with the full bridge, without changing a byte of the signed app.
const DEV_SERVER_URL = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']

let mainWindow: BrowserWindow | null = null
let core: Core | null = null
let updates: UpdateService | null = null
/** When the window last lost the focus — the trial still counts a short while after. */
let lastFocusAt = 0

/** Loads Mindeck's page into the window (again, after a crash). */
function loadApp(win: BrowserWindow): void {
  if (DEV_SERVER_URL) void win.loadURL(DEV_SERVER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

/** The running app's icon of `kind` in the system's appearance (the white tile in light mode, the dark one in dark mode). */
function appIcon(kind: IconKind): string {
  const dark = systemDark({ platform: process.platform, nativeTheme, systemPreferences })
  return runtimeIcon(kind, dark, { packaged: app.isPackaged, resourcesPath: process.resourcesPath, root: join(__dirname, '../..') })
}

/** The tray icon, at the size the platform's tray draws. */
function trayImage() {
  const size = process.platform === 'win32' ? 16 : 22
  return nativeImage.createFromPath(appIcon('tray')).resize({ width: size, height: size })
}

/** The tray while Mindeck runs in the background — its icon follows the system's appearance (followAppearance). */
let tray: Tray | null = null

/** The tray icon while Mindeck runs in the background (Windows/Linux). */
function createTray(l: LifecycleLabels, actions: { show(): void; quit(): void }): Tray {
  tray = new Tray(trayImage())
  tray.setToolTip(l.tooltip)
  tray.setContextMenu(Menu.buildFromTemplate([{ label: l.show, click: actions.show }, { type: 'separator' }, { label: l.quit, click: actions.quit }]))
  tray.on('click', actions.show)
  return tray
}

/**
 * The icons follow the system's appearance where the system does not do it itself: the Dock in
 * `npm run dev` (Electron's own app) and on macOS before 26, the taskbar's window icon and the tray
 * on Windows and Linux. A packaged app on macOS 26+ has its Assets.car — the system switches it.
 */
function followAppearance(): void {
  const dock = process.platform === 'darwin' && switchesDock(app.isPackaged, process.getSystemVersion())
  const apply = () => {
    if (dock) app.dock?.setIcon(appIcon('dock'))
    if (process.platform !== 'darwin') mainWindow?.setIcon(appIcon('window'))
    if (tray && !tray.isDestroyed()) tray.setImage(trayImage())
  }
  apply()
  onSystemAppearance({ platform: process.platform, nativeTheme, systemPreferences }, apply)
}

/** The work closing the window would end: live agent sessions, and terminals running a program (a shell at its prompt loses nothing). */
function running() {
  return { agents: core?.agents.list().filter((s) => s.live).length ?? 0, terminals: core?.terminal.list().filter((t) => t.running).length ?? 0 }
}

/** Closing the window, quitting, a crashed window — and the agents and terminals that keep running. */
/** The UI's language, for the system's own dialogs. */
const uiLocale = (): 'de' | 'en' => core?.browser.hostEvents().locale() ?? 'en'

const lifecycle = new DesktopLifecycle({
  platform: process.platform,
  running,
  closeBehavior: () => core?.settings.get().closeBehavior ?? 'ask',
  remember: async (closeBehavior) => core?.settings.update({ closeBehavior }),
  ask: (options) => {
    const parent = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : null
    return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options)
  },
  locale: uiLocale,
  createTray,
  quit: () => app.quit(),
  reload: () => {
    if (mainWindow && !mainWindow.isDestroyed()) loadApp(mainWindow)
  }
})

// Previews in the Files module (images, video, audio) come from local files through this scheme.
protocol.registerSchemesAsPrivileged([{ scheme: FILE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }])

/** Mindeck's own page — the only one its window ever shows, and the only one IPC answers. */
function isAppUrl(url: string): boolean {
  return DEV_SERVER_URL ? url.startsWith(DEV_SERVER_URL) : url.startsWith(pathToFileURL(join(__dirname, '../renderer/index.html')).href)
}

/**
 * A link clicked in the UI (an agent's answer, a note): web addresses open in
 * Mindeck's browser (or the system's, as the user prefers), mail in the mail
 * app — and nothing else leaves the app.
 */
function openLink(url: string): void {
  if (/^https?:\/\//i.test(url)) {
    if (!core?.browser.openFromApp(url)) void shell.openExternal(url)
  } else if (/^mailto:/i.test(url)) {
    void shell.openExternal(url)
  }
}

/** Broadcast a push event to every live renderer. */
function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.webContents.isDestroyed()) win.webContents.send(channel, payload)
  }
}

/** The window's own ground — the --bg-void the renderer picks by default (OS appearance). */
function solidBackground(): string {
  return nativeTheme.shouldUseDarkColors ? '#04060b' : '#eef2f7'
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    show: false,
    // macOS keeps its native traffic lights, centered in the 48px top bar;
    // elsewhere the window is frameless and TopStatusBar draws the controls.
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 16, y: 17 } }
      : { frame: false }),
    // Matches --bg-void of the theme the renderer will pick by default (OS appearance) — on macOS
    // a transparent window whose page paints the ground, for the Transparent background (lib/seeThrough.ts).
    ...seeThroughWindowOptions(process.platform, solidBackground()),
    // Windows and Linux: the taskbar's icon, in the system's appearance (macOS takes the Dock's).
    ...(process.platform === 'darwin' ? {} : { icon: appIcon('window') }),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  mainWindow = win

  // The browser's web views live in this window (the core starts before any window).
  const browserHost = createBrowserHost(win, core!.browser.hostEvents())
  core!.browser.attach(browserHost)

  win.on('ready-to-show', () => win.show())
  // With agents or terminals running, closing hides the window (or asks) instead.
  win.on('close', (event) => lifecycle.onClose(win, event))
  win.on('closed', () => {
    // It really closed: nothing was running, or Mindeck is quitting.
    core?.terminal.killAll()
    core?.browser.detach()
    browserHost.dispose()
    if (mainWindow === win) mainWindow = null
  })

  // Emit maximize state changes so the renderer can swap the maximize/restore icon.
  const emitMaxState = () => win.webContents.send('window:maximized-changed', win.isMaximized())
  win.on('maximize', emitMaxState)
  win.on('unmaximize', emitMaxState)

  // ⌃⌘F / F11: full screen, before the page and the menu see the key (the pages' own views do the same).
  const mac = process.platform === 'darwin'
  win.webContents.on('before-input-event', (event, input) => {
    if (!isFullScreenKey(input, mac)) return
    event.preventDefault()
    win.setFullScreen(!win.isFullScreen())
  })

  // macOS hides the traffic lights in fullscreen; the top bar drops their gap.
  const emitFullScreen = () => win.webContents.send('window:fullscreen-changed', win.isFullScreen())
  win.on('enter-full-screen', emitFullScreen)
  win.on('leave-full-screen', emitFullScreen)

  // Pause telemetry sampling while the window is hidden/minimized (save energy).
  win.on('minimize', () => core?.system.setPaused(true))
  win.on('restore', () => core?.system.setPaused(false))
  win.on('hide', () => core?.system.setPaused(true))
  win.on('show', () => core?.system.setPaused(false))
  win.on('blur', () => (lastFocusAt = Date.now()))

  // The renderer crashed or hangs: Mindeck's work runs in this process — bring the window back.
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[window] the renderer is gone (${details.reason}, exit code ${details.exitCode})`)
    void lifecycle.onRendererGone(details.reason)
  })
  win.on('unresponsive', () => {
    console.warn('[window] the renderer is not responding')
    void lifecycle.onUnresponsive()
  })
  win.on('responsive', () => lifecycle.onResponsive())

  // The editor vetoes unloading while files have unsaved edits — ask the user.
  win.webContents.on('will-prevent-unload', (event) => {
    const labels = lifecycleLabels(uiLocale())
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: [labels.discard, labels.cancel],
      defaultId: 1,
      cancelId: 1,
      message: labels.unsaved,
      detail: labels.unsavedDetail
    })
    if (choice === 0) event.preventDefault()
    else lifecycle.cancelQuit() // the window stays: so does Mindeck
  })

  // The window never navigates away from Mindeck: links go to the browser (or their app) instead.
  win.webContents.setWindowOpenHandler(({ url }) => {
    openLink(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (isAppUrl(url)) return
    event.preventDefault()
    openLink(url)
  })
  // Nor does a redirect take it elsewhere.
  win.webContents.on('will-redirect', (event, url) => {
    if (!isAppUrl(url)) event.preventDefault()
  })

  loadApp(win)
}

// --- Window control IPC (invoked from preload bridge) ---
ipcMain.on('window:minimize', () => mainWindow?.minimize())
ipcMain.on('window:toggle-maximize', () => {
  if (!mainWindow) return
  mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize()
})
ipcMain.on('window:close', () => mainWindow?.close())
ipcMain.on('window:toggle-fullscreen', () => mainWindow?.setFullScreen(!mainWindow.isFullScreen()))
ipcMain.handle('window:is-maximized', () => mainWindow?.isMaximized() ?? false)
ipcMain.handle('window:is-fullscreen', () => mainWindow?.isFullScreen() ?? false)
// The Transparent background (Settings → Appearance): the desktop through the window.
ipcMain.handle('window:see-through-supported', () => seeThroughSupported(process.platform, release()))
ipcMain.handle('window:set-see-through', (event, on: unknown) => {
  if (!mainWindow || !isAppUrl(event.senderFrame?.url ?? '')) return false
  return applySeeThrough(mainWindow, on === true, { platform: process.platform, release: release(), solid: solidBackground() })
})

// Files dragged out of the Files module: an OS drag, so Finder, mail or chat apps take them.
ipcMain.on('files:start-drag', (event, paths: unknown) => {
  if (!isAppUrl(event.senderFrame?.url ?? '')) return
  const files = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string' && isAbsolute(p) && existsSync(p)).slice(0, 1000) : []
  if (!files.length) return
  void app
    .getFileIcon(files[0], { size: 'normal' })
    // macOS wants an icon, however small.
    .catch(() => nativeImage.createFromDataURL(DRAG_ICON))
    .then((icon) => event.sender.startDrag({ file: files[0], files, icon }))
})

/** Something for the user (an agent needs them, new mail): told — unless they are looking at Mindeck already. A click shows the window (and what `onClick` opens). */
function notify(title: string, body: string, onClick?: () => void): void {
  if (!Notification.isSupported() || BrowserWindow.getFocusedWindow()) return
  const n = new Notification({ title, body })
  n.on('click', () => {
    if (mainWindow) lifecycle.reveal(mainWindow)
    onClick?.()
  })
  n.show()
}

/** The app with this bundle id comes to the front (the player's cover was clicked); Mindeck itself shows its window. */
function openMacApp(bundle: string): Promise<void> {
  if (bundle === 'de.mindeck.desktop' || bundle === 'com.github.Electron') {
    app.focus({ steal: true })
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => execFile('/usr/bin/open', ['-b', bundle], (err) => (err ? reject(err) : resolve())))
}

async function startCore(): Promise<void> {
  const legacyDir = join(app.getPath('userData'), 'mindeck')
  try {
    if (migrateLegacyData(paths, legacyDir)) console.log(`[data] copied ${legacyDir} → ${paths.dataDir}`)
  } catch (err) {
    console.error('[data] migration from the old data folder failed — starting fresh\n', err)
  }

  await loginEnv
  withUserBin()
  const cipher = await electronCipher()
  core = await createCore({
    mode: 'desktop',
    version: app.getVersion(),
    paths,
    platform: electronPlatform,
    cipher,
    // What plays on this Mac (scripts/build-music-adapter.mjs builds the adapter).
    music:
      process.platform === 'darwin'
        ? { adapterDir: app.isPackaged ? join(process.resourcesPath, 'music') : join(__dirname, '../music'), openApp: openMacApp }
        : undefined,
    // The embedded network API (opt-in) serves the packaged renderer as web UI.
    webRoot: join(__dirname, '../renderer'),
    notify,
    isFocused: () => !!BrowserWindow.getFocusedWindow(),
    // The packaged app needs a license; `npm run dev` only with MINDECK_LICENSE=required.
    cloud: cloudConfig(app.isPackaged),
    released: app.isPackaged,
    // The trial counts only while Mindeck is in front of someone — not while it runs in the background.
    isUserActive: () => usingMindeck(mainWindow, lastFocusAt, Date.now(), powerMonitor.getSystemIdleTime() >= IDLE_SECONDS),
    isUserAway: () => powerMonitor.getSystemIdleTime() >= IDLE_SECONDS
  })
  core.hub.subscribe(broadcast)
  const c = core

  // Self-update only where it can work: the packaged app (GitHub Releases).
  updates = new UpdateService({
    updater: app.isPackaged ? autoUpdater : null,
    currentVersion: app.getVersion(),
    onStatus: (status) => broadcast('update:status', status),
    // A .deb and a Mac build signed ad hoc can't replace themselves: the user downloads the new version.
    manualDownload: manualUpdateFile(process.platform, process.arch, process.resourcesPath)
  })
  const u = updates
  core.router.register('update:status', () => u.status())
  core.router.register('update:check', () => u.check())
  core.router.register('update:install', async () => {
    if (u.status().state === 'ready' && !(await lifecycle.mayRestart())) return
    u.install()
  })
  u.start()

  registerDesktopIpc(core.router, {
    logger,
    settings: core.settings,
    secretsEncrypted: !!cipher && secretsProtected(),
    openPath: (path) => shell.openPath(path),
    licensesFile: app.isPackaged ? join(process.resourcesPath, 'THIRD_PARTY_NOTICES.txt') : undefined,
    diagnostics: () => ({
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      os: `${type()} ${release()}`,
      versions: process.versions,
      locale: app.getLocale(),
      packaged: app.isPackaged,
      license: c.cloud.status().state,
      running: running(),
      uptime: process.uptime(),
      home: app.getPath('home')
    })
  })

  bindIpc(core.router, isAppUrl)
  await core.server.start()
  watchPower(c)
}

/** The blocker that keeps the Mac from sleeping on its own (Settings → "Keep the Mac awake"), while one runs. */
let awakeBlocker: number | undefined

/**
 * Away access and the Mac's sleep: the cloud tells phones "the Mac sleeps"
 * instead of "offline", and right after waking the relay is dialled anew (the
 * old connection died with the network). With "keep awake" on, the Mac does
 * not go to sleep on its own while it is on power and away access runs —
 * closing the lid (without an external display) still sends it to sleep.
 */
function watchPower(c: Core): void {
  powerMonitor.on('suspend', () => c.server.relaySleep())
  powerMonitor.on('resume', () => {
    c.server.relayWake()
    c.mail.resume()
    void c.inbox.look()
  })
  const check = () => {
    const status = c.server.status()
    const relay = status.relay?.state
    const wanted = status.config.keepAwake && (relay === 'online' || relay === 'connecting') && !powerMonitor.isOnBatteryPower()
    if (wanted && awakeBlocker === undefined) awakeBlocker = powerSaveBlocker.start('prevent-app-suspension')
    if (!wanted && awakeBlocker !== undefined) {
      powerSaveBlocker.stop(awakeBlocker)
      awakeBlocker = undefined
    }
  }
  for (const event of ['on-ac', 'on-battery', 'resume'] as const) powerMonitor.on(event as 'resume', check)
  // Often enough that the switch in Settings takes effect at once, cheap enough to not matter.
  setInterval(check, 5_000).unref()
  check()
}

app.whenReady().then(async () => {
  if (!primary) return
  // Mindeck's page gets full screen and the clipboard (Paste reads it) — no microphone, camera, location or screen.
  guardSession(session.defaultSession, isAppUrl)
  protocol.handle(FILE_SCHEME, (request) =>
    serveFile(request, {
      thumbnail: async (path, size) => {
        const image = await nativeImage.createThumbnailFromPath(path, { width: size, height: size })
        return image.isEmpty() ? null : image.toPNG()
      }
    })
  )
  // Mindeck's own menu: Electron's default one would reload the UI on ⌘R and close the window on ⌘W.
  Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate(process.platform, !app.isPackaged)))
  followAppearance()
  try {
    await startCore()
  } catch (err) {
    // No window, no tray: a Mindeck left running would only hold the single-instance lock, and
    // every later start would end at once. Say why, then really end.
    console.error('[app] the core failed to start', err)
    dialog.showErrorBox('Mindeck could not start', `${err instanceof Error ? err.message : String(err)}\n\nDetails are in the log: ${paths.logsDir}`)
    app.exit(1)
    return
  }
  createWindow()
  // The Dock (macOS), or a second start: the window back — a new one if it really closed.
  const bringBack = () => (mainWindow ? lifecycle.reveal(mainWindow) : createWindow())
  app.on('activate', bringBack)
  app.on('second-instance', bringBack)
})

// ⌘Q, the tray, the app menu, an update: confirm while agents or terminals run.
app.on('before-quit', (event) => lifecycle.onBeforeQuit(event))

// Ctrl+C where Mindeck was started (npm run dev), `kill`, that terminal closing: quit
// without asking — no one is at the window to answer, and Mindeck must not linger.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => lifecycle.quitNow())

// A helper process (GPU, network, a utility) ended unexpectedly — for the log. While
// quitting, Mindeck ends its own helpers (tsserver, the lint worker): that is no news.
app.on('child-process-gone', (_event, details) => {
  if (details.reason === 'clean-exit' || (details.reason === 'killed' && lifecycle.isQuitting)) return
  console.warn(`[app] ${details.type}${details.name ? ` (${details.name})` : ''} process gone: ${details.reason}, exit code ${details.exitCode}`)
})

// will-quit, not before-quit: closing the windows can still be cancelled (unsaved
// editor changes), and the core must survive that. The quit waits (a while) for the
// core to put its work on disk — the browser's session says it ended well, the
// history and the logs get their last lines — then goes on.
app.on('will-quit', (event) => {
  const stopping = core
  if (!stopping) return
  event.preventDefault()
  core = null
  updates?.dispose()
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<void>((done) => (timer = setTimeout(done, DISPOSE_TIMEOUT_MS)))
  const disposed = stopping.dispose().catch((err) => console.error('[app] shutting the core down failed', err))
  void Promise.race([disposed, deadline]).then(() => {
    clearTimeout(timer)
    // From a later task: Electron takes a new quit only once this will-quit has returned
    // (a core with nothing to save is done before that).
    setImmediate(() => app.quit())
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
