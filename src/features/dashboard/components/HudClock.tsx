/**
 * Large, calm digital clock. Inter (not the mono font, whose zero is dotted) in
 * a light weight and the secondary text color — present, but it doesn't glare.
 */
export function HudClock({ now }: { now: Date }) {
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  const ss = String(now.getSeconds()).padStart(2, '0')

  return (
    <div className="flex flex-col items-center" aria-label={`${hh}:${mm}:${ss}`}>
      <div
        // Sized by the window; in a low pane by the pane (`pane-short`, `pane-flat`).
        className="font-sans text-[length:clamp(64px,14vh,136px)] font-extralight leading-none tracking-tight text-text-secondary tabular-nums pane-short:text-[30px] pane-flat:text-[64px]"
      >
        {hh}:{mm}
      </div>
      <div className="mt-2 font-sans text-[16px] font-medium pane-short:hidden pane-flat:mt-1 pane-flat:block pane-flat:text-[13px] tracking-[0.08em] text-text-muted tabular-nums">{ss}</div>
    </div>
  )
}
