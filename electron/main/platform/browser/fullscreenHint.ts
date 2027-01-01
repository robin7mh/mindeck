import { WebContentsView, type BrowserWindow } from 'electron'

const SIZE = { width: 460, height: 44 }
const TOP = 28
/** Long enough to be read. */
const SHOWN_MS = 5_000

const escaped = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** The hint as a page of its own: no scripts, nothing loaded. */
export function hintPage(text: string): string {
  const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>html,body{margin:0;height:100%;background:transparent;overflow:hidden}body{display:flex;align-items:center;justify-content:center;font:500 13px -apple-system,"Segoe UI",system-ui,sans-serif}
p{margin:0;padding:10px 18px;border-radius:999px;background:rgba(18,20,24,.94);color:#fff;border:1px solid rgba(255,255,255,.18);max-width:420px;box-sizing:border-box;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}</style><p>${escaped(text)}</p>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

/**
 * Says over a page in fullscreen whose page it is and how to leave. It is a view of
 * Mindeck's own on top of the page, so the page can neither hide it nor write its own.
 */
export class FullscreenHint {
  private view?: WebContentsView
  private timer?: NodeJS.Timeout

  constructor(private readonly win: BrowserWindow) {}

  show(text: string): void {
    this.hide()
    const view = new WebContentsView({
      // Without focusOnNavigation: false the hint would take the keyboard (and its Escape) from the page.
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, transparent: true, focusOnNavigation: false }
    })
    view.setBackgroundColor('#00000000')
    this.view = view
    this.raise()
    void view.webContents.loadURL(hintPage(text)).catch(() => {})
    this.timer = setTimeout(() => this.hide(), SHOWN_MS)
  }

  /** On top of everything, in the middle of the window's upper edge. */
  raise(): void {
    if (!this.view) return
    const { width } = this.win.getContentBounds()
    this.win.contentView.addChildView(this.view)
    this.view.setBounds({ x: Math.max(0, Math.round((width - SIZE.width) / 2)), y: TOP, ...SIZE })
  }

  hide(): void {
    clearTimeout(this.timer)
    const view = this.view
    if (!view) return
    this.view = undefined
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view)
    if (!view.webContents.isDestroyed()) view.webContents.close()
  }
}
