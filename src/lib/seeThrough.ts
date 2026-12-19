import { create } from 'zustand'
import { useAppearance } from './theme'

/**
 * See-through (Settings → Appearance, with Glass): the desktop shines through the window —
 * blurred by macOS's vibrancy or Windows 11's Acrylic (electron/main/lib/seeThrough.ts).
 * This device's choice alone, like light or dark: the web UI and the phone can't show what
 * lies behind them. `<html data-see-through>` is set only once the window really is
 * see-through, so the page never drops its ground over a window that kept its own.
 */

const KEY = 'mindeck.seeThrough'

function load(): boolean {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

function save(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? '1' : '0')
  } catch {
    /* the choice just won't survive a restart */
  }
}

interface SeeThroughState {
  /** What the user picked (it applies with Glass only). */
  wanted: boolean
  /** Whether this window can be see-through: the desktop app on macOS or Windows 11. */
  supported: boolean
  set: (on: boolean) => void
}

export const useSeeThrough = create<SeeThroughState>((set) => ({
  wanted: load(),
  supported: false,
  set: (on) => {
    save(on)
    set({ wanted: on })
  }
}))

/** What the window was last asked for — so a change of accent or mode asks nothing again. */
let requested = false

/** Asks the window for see-through (or for its ground again) and marks <html> once it is see-through. */
function apply(on: boolean): void {
  const root = document.documentElement
  if (!on) delete root.dataset.seeThrough
  if (on === requested) return
  requested = on
  const bridge = window.mindeck
  // No desktop window (the web UI), or a main process from before see-through.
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

/** Follows the choice and the background (see-through belongs to Glass). Returns the unsubscribe. */
export function startSeeThrough(): () => void {
  const update = () => {
    const { wanted, supported } = useSeeThrough.getState()
    apply(supported && wanted && useAppearance.getState().appearance.surface === 'glass')
  }
  const offChoice = useSeeThrough.subscribe(update)
  const offAppearance = useAppearance.subscribe(update)
  // A desktop window whose main process predates see-through has no such call: not offered.
  if (window.mindeck?.seeThroughSupported)
    void window.mindeck.seeThroughSupported().then(
      (supported) => useSeeThrough.setState({ supported }),
      () => {
        /* an older main process: not offered */
      }
    )
  return () => {
    offChoice()
    offAppearance()
  }
}

/** For tests: forget what the window was asked for. */
export function resetSeeThroughForTests(): void {
  requested = false
  delete document.documentElement.dataset.seeThrough
}
