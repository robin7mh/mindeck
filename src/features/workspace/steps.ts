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

/** The `data-pane` value of a pane `width` pixels wide. */
export function paneSteps(width: number): string {
  return Object.entries(PANE_STEPS)
    .filter(([, min]) => width >= min)
    .map(([step]) => step)
    .join(' ')
}
