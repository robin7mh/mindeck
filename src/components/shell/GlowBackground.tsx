/** The app's backdrop behind everything: the plain background color, or Glass's gradient (index.css, `.app-backdrop`). */
export function GlowBackground() {
  return <div className="app-backdrop pointer-events-none fixed inset-0 -z-10 bg-void" aria-hidden />
}
