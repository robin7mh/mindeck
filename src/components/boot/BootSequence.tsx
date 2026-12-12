import { MotionConfig, motion } from 'framer-motion'
import { MindeckMark } from '@/components/brand/MindeckMark'

/** How long the start screen stays before it fades to the shell. */
export const BOOT_TOTAL_MS = 900

/** The shell's own easing (its panels enter with it), so the two read as one movement. */
const EASE = [0.22, 1, 0.36, 1] as const

/**
 * Start screen: the logo and the name fade in on the plain background, then the whole screen
 * fades to the shell (the parent unmounts it once `booted`). A click skips it. With reduced
 * motion the logo only fades, without growing (MotionConfig drops the transforms).
 */
export function BootSequence({ onSkip }: { onSkip: () => void }) {
  return (
    <MotionConfig reducedMotion="user">
      <motion.div
        data-boot
        className="fixed inset-0 z-50 flex items-center justify-center bg-void"
        initial={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.3, ease: 'easeOut' }}
        onClick={onSkip}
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
      </motion.div>
    </MotionConfig>
  )
}
