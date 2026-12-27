/**
 * Pane widths (CSS px) for Tailwind's `pane-*` variants (tailwind.config.ts):
 * like `sm:`…`2xl:`, but for the pane a module is in instead of the window —
 * a module next to another gets the layout of a narrow window. A pane lists
 * the steps it reaches in `data-pane`. Each is its window breakpoint minus
 * the shell beside the pane — the side navigation, which floats with a margin
 * and a border (12 px), and the workspace's padding — so a module alone in the
 * workspace gets the layout of its window (a 1280 px window: `xl`).
 */
export const PANE_STEPS = { sm: 524, md: 654, lg: 904, xl: 1014, '2xl': 1264 } as const

/** A pane lower than this (CSS px) is `short`: two stacked panes, or four, in a usual window. */
export const SHORT = 460
/** A wide pane of a split screen lower than this is `flat`: what stands stacked goes side by side. */
export const FLAT = 680

/**
 * The `data-pane` value of a pane `width`×`height` pixels large: the widths it
 * reaches, and `short` / `flat` when it is low — `strip` when it is both (`split`: next
 * to other panes; a module alone keeps its layout down to `short`). Not measured yet (0):
 * nothing.
 */
export function paneSteps(width: number, height = 0, split = false): string {
  const steps: string[] = Object.entries(PANE_STEPS)
    .filter(([, min]) => width >= min)
    .map(([step]) => step)
  const short = height > 0 && height < SHORT
  if (short) steps.push('short')
  if (width >= PANE_STEPS.md && (short || (split && height > 0 && height < FLAT))) steps.push('flat')
  if (short && width >= PANE_STEPS.md) steps.push('strip')
  return steps.join(' ')
}
