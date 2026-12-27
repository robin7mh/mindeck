import type { Config } from 'tailwindcss'
import plugin from 'tailwindcss/plugin'
import { PANE_STEPS } from './src/features/workspace/steps'

/**
 * Colors map to CSS variables declared in src/index.css so the whole app has a
 * single source of truth. Never hardcode hex in components — use these tokens.
 */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        void: 'rgb(var(--bg-void) / <alpha-value>)',
        // Surfaces and lines pass through Glass's fill and strength (src/lib/glass.ts): Glass paints a
        // panel with `--fill-panel` at `--fill-panel-a` times the class's own opacity (`bg-panel/60`).
        // Every other background sets neither, so they are the plain tokens.
        surface: 'rgb(var(--fill-surface, var(--bg-surface)) / calc(<alpha-value> * var(--fill-surface-a, 1)))',
        panel: 'rgb(var(--fill-panel, var(--bg-panel)) / calc(<alpha-value> * var(--fill-panel-a, 1)))',
        elevated: 'rgb(var(--fill-elevated, var(--bg-elevated)) / calc(<alpha-value> * var(--fill-elevated-a, 1)))',
        hud: 'rgb(var(--border-hud) / calc(<alpha-value> * var(--border-hud-a, 1)))',
        'hud-strong': 'rgb(var(--border-hud-strong) / calc(<alpha-value> * var(--border-hud-strong-a, 1)))',
        cyan: 'rgb(var(--accent-cyan) / <alpha-value>)',
        blue: 'rgb(var(--accent-blue) / <alpha-value>)',
        purple: 'rgb(var(--accent-purple) / <alpha-value>)',
        amber: 'rgb(var(--accent-amber) / <alpha-value>)',
        green: 'rgb(var(--accent-green) / <alpha-value>)',
        danger: 'rgb(var(--accent-danger) / <alpha-value>)',
        'text-primary': 'rgb(var(--text-primary) / <alpha-value>)',
        'text-secondary': 'rgb(var(--text-secondary) / <alpha-value>)',
        'text-muted': 'rgb(var(--text-muted) / <alpha-value>)'
      },
      fontFamily: {
        sans: ['Inter Variable', 'Inter', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'monospace']
      },
      boxShadow: {
        // Focus/selection ring instead of a neon glow.
        glow: '0 0 0 3px rgb(var(--accent-cyan) / 0.18)',
        'glow-sm': '0 0 0 2px rgb(var(--accent-cyan) / 0.14)',
        panel: '0 1px 2px rgb(0 0 0 / 0.12), 0 12px 32px -16px rgb(0 0 0 / 0.45)'
      },
      letterSpacing: {
        label: '0'
      },
      keyframes: {
        // Transform + opacity only: the compositor runs it without repainting.
        // (An animated box-shadow repainted — and re-blurred the backdrop — every frame.)
        pulseDot: {
          '0%': { opacity: '0.55', transform: 'scale(1)' },
          '70%, 100%': { opacity: '0', transform: 'scale(2.25)' }
        },
        // The browser's loading line: slides across while a page loads (transform only).
        loadbar: {
          '0%': { transform: 'translateX(-100%)' },
          '100%': { transform: 'translateX(300%)' }
        },
        flicker: {
          '0%, 100%': { opacity: '1' },
          '92%': { opacity: '1' },
          '94%': { opacity: '0.72' },
          '96%': { opacity: '1' }
        }
      },
      animation: {
        // Stepped: a smooth infinite loop makes Chromium composite the whole
        // window at 60 fps (~20 % of a core in GPU + renderer); 8 steps ≈ 4 fps.
        'pulse-dot': 'pulseDot 2.2s steps(8, end) infinite',
        flicker: 'flicker 6s linear infinite',
        loadbar: 'loadbar 1.1s ease-in-out infinite'
      }
    }
  },
  plugins: [
    // `pane-lg:flex`: like `lg:`, but for the width of the module's pane (see steps.ts).
    plugin(({ addVariant }) => {
      for (const step of Object.keys(PANE_STEPS)) addVariant(`pane-${step}`, `[data-pane~="${step}"] &`)
      // `pane-max-sm:hidden`: only in a pane narrower than the step.
      for (const step of ['md', 'sm']) addVariant(`pane-max-${step}`, `[data-pane]:not([data-pane~="${step}"]) &`)
      // Low panes: `low` is any of them, `short` in any width, `flat` in wide ones, `strip` both (the later one wins).
      addVariant('pane-low', ':is([data-pane~="short"], [data-pane~="flat"]) &')
      for (const step of ['short', 'flat', 'strip']) addVariant(`pane-${step}`, `[data-pane~="${step}"] &`)
    })
  ]
} satisfies Config
