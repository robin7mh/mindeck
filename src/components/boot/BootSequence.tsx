import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { MindeckMark } from '@/components/brand/MindeckMark'
import { cn } from '@/lib/cn'

/** How long the start screen stays before it fades to the shell. */
export const BOOT_TOTAL_MS = 900

/** When the first logo of this window began to come in (performance.now()). */
let firstAt: number | undefined

/**
 * The logo with the name under it, centred — on the start screen and on the screens before it
 * (StartScreen). One entrance per window: a later one picks the animation up where the one before
 * it stood (a negative delay), so waiting for the core, the license check and the start screen
 * read as one picture coming in, never a logo that starts over. The caption (what is being
 * waited for) hangs under it without moving it, and shows only when the wait takes a while.
 */
function StartMark({ caption }: { caption?: string }) {
  const [elapsed] = useState(() => Math.round(performance.now() - (firstAt ??= performance.now())))
  return (
    <div className="relative flex flex-col items-center gap-4">
      <div className="start-mark" style={{ animationDelay: `${-elapsed}ms` }}>
        <MindeckMark size={64} />
      </div>
      <div
        className="start-name font-sans text-[15px] font-semibold tracking-wide text-text-primary"
        style={{ animationDelay: `${150 - elapsed}ms` }}
      >
        Mindeck
      </div>
      {caption && (
        <div role="status" className="start-caption absolute top-full mt-8 flex items-center gap-2 whitespace-nowrap font-mono text-[12px] text-text-muted">
          <Loader2 size={14} className="animate-spin text-cyan" /> {caption}
        </div>
      )}
    </div>
  )
}

/** What the window shows while Mindeck waits (for its core, for the license): the start screen's picture, standing. */
export function StartScreen({ caption }: { caption?: string }) {
  return (
    <div className="fixed inset-0 flex items-center justify-center bg-void">
      <StartMark caption={caption} />
    </div>
  )
}

/**
 * Start screen: the logo and the name on the plain background; once `leaving`, the whole screen
 * fades to the shell and lets clicks through, and `onGone` says it is invisible, so the parent
 * can drop it. It fades itself (a CSS transition) rather than through AnimatePresence, whose
 * exit put it back at full opacity for one frame before removing it: a flash of the start screen
 * over the open app. A click skips it. With reduced motion nothing moves (index.css).
 */
export function BootSequence({ leaving, onSkip, onGone }: { leaving: boolean; onSkip: () => void; onGone: () => void }) {
  return (
    <div
      data-boot
      className={cn(
        'fixed inset-0 z-50 flex items-center justify-center bg-void transition-opacity duration-300 ease-out',
        leaving && 'pointer-events-none opacity-0'
      )}
      onClick={onSkip}
      onTransitionEnd={leaving ? onGone : undefined}
    >
      <StartMark />
    </div>
  )
}
