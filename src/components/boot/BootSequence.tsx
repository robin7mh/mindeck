import { MotionConfig, motion } from 'framer-motion'
import { MindeckMark } from '@/components/brand/MindeckMark'
import { cn } from '@/lib/cn'

/** How long the start screen stays before it fades to the shell. */
export const BOOT_TOTAL_MS = 900

/** The shell's own easing (its panels enter with it), so the two read as one movement. */
const EASE = [0.22, 1, 0.36, 1] as const

/**
 * Start screen: the logo and the name fade in on the plain background; once `leaving`, the whole
 * screen fades to the shell and lets clicks through, and `onGone` says it is invisible, so the
 * parent can drop it. It fades itself (a CSS transition) rather than through AnimatePresence,
 * whose exit put it back at full opacity for one frame before removing it: a flash of the start
 * screen over the open app. A click skips it. With reduced motion the logo only fades, without
 * growing (MotionConfig drops the transforms).
 */
export function BootSequence({ leaving, onSkip, onGone }: { leaving: boolean; onSkip: () => void; onGone: () => void }) {
  return (
    <MotionConfig reducedMotion="user">
      <div
        data-boot
        className={cn(
          'fixed inset-0 z-50 flex items-center justify-center bg-void transition-opacity duration-300 ease-out',
          leaving && 'pointer-events-none opacity-0'
        )}
        onClick={onSkip}
        onTransitionEnd={leaving ? onGone : undefined}
      >
        <div className="flex flex-col items-center gap-4">
          <motion.div
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.45, ease: EASE }}
          >
            <MindeckMark size={64} />
          </motion.div>
          <motion.div
            className="font-sans text-[15px] font-semibold tracking-wide text-text-primary"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, delay: 0.15, ease: EASE }}
          >
            Mindeck
          </motion.div>
        </div>
      </div>
    </MotionConfig>
  )
}
