import type { Input, WebContents } from 'electron'

/** How long one click or key lets a page open a window — Chromium's own limit for what follows a gesture. */
const GESTURE_MS = 5_000

/**
 * The user's last real input on a page. Electron lets every page open windows whenever it
 * likes; Mindeck asks for a click or a key first, as Chrome does. Scripts can't fake one:
 * it is counted here, not in the page — clicks in frames of other sites (Google's sign-in
 * button) and an agent's clicks included.
 */
export class Gesture {
  private at = -Infinity

  constructor(contents: WebContents) {
    contents.on('before-mouse-event', (_event, mouse) => {
      if (mouse.type === 'mouseDown' || mouse.type === 'mouseUp') this.at = Date.now()
    })
  }

  /** A key that reached the page. Escape leaves things; it opens nothing. */
  key(input: Input): void {
    if (input.type === 'keyDown' && input.key !== 'Escape') this.at = Date.now()
  }

  /** Whether the page may open a window now. One gesture, one window. */
  take(): boolean {
    const fresh = Date.now() - this.at <= GESTURE_MS
    this.at = -Infinity
    return fresh
  }
}
