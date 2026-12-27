import { create } from 'zustand'
import { useAppearance } from './theme'

/**
 * The Transparent background (Settings → Appearance): the desktop shows through the window
 * (electron/main/lib/seeThrough.ts). Only the desktop app on macOS and Windows 11 can; the phones
 * get the wallpaper from the core. `<html data-see-through>` is set only once the window really
 * is see-through, so the page never drops its ground over a window that kept its own; and
 * `<html data-solid-window>` once it is clear that this one never will be (the web UI, Windows 10,
 * Linux) — there Glass's gradient lies under the pale panels (index.css).
 */

interface SeeThroughState {
  /** Whether this window can show the desktop: the desktop app on macOS or Windows 11. */
  supported: boolean
}

export const useSeeThrough = create<SeeThroughState>(() => ({ supported: false }))

/** This window never shows the desktop: Transparent gets Glass's gradient under its panels. */
function solidWindow(): void {
  document.documentElement.dataset.solidWindow = ''
}

/** What the window was last asked for — so a change of accent or mode asks nothing again. */
let requested = false

/** Asks the window for see-through (or for its ground again) and marks <html> once it is see-through. */
function apply(on: boolean): void {
  const root = document.documentElement
  if (!on) delete root.dataset.seeThrough
  if (on === requested) return
  requested = on
  const bridge = window.mindeck
  // No desktop window (the web UI), or a main process from before Transparent.
  if (!bridge?.setSeeThrough) return
  bridge.setSeeThrough(on).then(
    (active) => {
      if (requested === on && active) root.dataset.seeThrough = ''
    },
    () => {
      /* an older main process: the window keeps its ground */
    }
  )
}

/** Follows the background: Transparent asks the window to show the desktop. Returns the unsubscribe. */
export function startSeeThrough(): () => void {
  const update = () => apply(useSeeThrough.getState().supported && useAppearance.getState().appearance.surface === 'clear')
  const offSupport = useSeeThrough.subscribe((state, before) => {
    if (state.supported !== before.supported) update()
  })
  const offAppearance = useAppearance.subscribe(update)
  // A desktop window whose main process predates Transparent has no such call: not offered.
  if (window.mindeck?.seeThroughSupported)
    void window.mindeck.seeThroughSupported().then(
      (supported) => (supported ? useSeeThrough.setState({ supported }) : solidWindow()),
      () => {
        /* an older main process: not offered */
        solidWindow()
      }
    )
  else solidWindow()
  return () => {
    offSupport()
    offAppearance()
  }
}

/** For tests: forget what the window was asked for. */
export function resetSeeThroughForTests(): void {
  requested = false
  delete document.documentElement.dataset.seeThrough
  delete document.documentElement.dataset.solidWindow
  useSeeThrough.setState({ supported: false })
}
