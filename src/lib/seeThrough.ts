import { create } from 'zustand'
import { useAppearance } from './theme'

/**
 * The Transparent background (Settings → Appearance): the desktop shows through the window
 * (electron/main/lib/seeThrough.ts). Only the desktop app on macOS and Windows 11 can; the web
 * UI and the phone see Glass instead. `<html data-see-through>` is set only once the window
 * really is see-through, so the page never drops its ground over a window that kept its own.
 * On macOS a window becomes transparent only when it is created: then `restart` says so.
 */

interface SeeThroughState {
  /** Whether this window can show the desktop: the desktop app on macOS or Windows 11. */
  supported: boolean
  /** Transparent is chosen, but the window shows it only after a restart of Mindeck (macOS). */
  restart: boolean
}

export const useSeeThrough = create<SeeThroughState>(() => ({ supported: false, restart: false }))

/** What the window was last asked for — so a change of accent or mode asks nothing again. */
let requested = false

/** Asks the window for see-through (or for its ground again) and marks <html> once it is see-through. */
function apply(on: boolean): void {
  const root = document.documentElement
  if (!on) {
    delete root.dataset.seeThrough
    useSeeThrough.setState({ restart: false })
  }
  if (on === requested) return
  requested = on
  const bridge = window.mindeck
  // No desktop window (the web UI), or a main process from before Transparent.
  if (!bridge?.setSeeThrough) return
  bridge.setSeeThrough(on).then(
    ({ active, restart }) => {
      if (requested !== on) return
      if (active) root.dataset.seeThrough = ''
      useSeeThrough.setState({ restart })
    },
    () => {
      /* an older main process: the window keeps its ground */
    }
  )
}

/** Starts Mindeck again, so the window comes back transparent (macOS). */
export function relaunchForSeeThrough(): void {
  window.mindeck?.relaunch?.()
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
      (supported) => useSeeThrough.setState({ supported }),
      () => {
        /* an older main process: not offered */
      }
    )
  return () => {
    offSupport()
    offAppearance()
  }
}

/** For tests: forget what the window was asked for. */
export function resetSeeThroughForTests(): void {
  requested = false
  delete document.documentElement.dataset.seeThrough
  useSeeThrough.setState({ supported: false, restart: false })
}
