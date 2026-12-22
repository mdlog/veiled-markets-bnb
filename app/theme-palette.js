// The palettes of the app's two themes, light (the default) and dark (src/lib/theme.ts). Components keep their
// Tailwind classes (text-white, bg-white/[0.02], bg-surface-900, text-yellow-400, ...); what those classes mean follows
// the theme class on <html>, through the CSS variables this module writes (themeVariables) and the colour entries it
// gives tailwind.config.js. Every dark value is the app's original dark theme, unchanged.
//
// The light theme is not a recolour of each component but three rules:
// - neutrals invert: text-white is near-black text, white overlays (bg-white/x, border-white/x, divide-white/x) are
//   dark tints, strengthened (ov-gain, bd-gain) because a light page needs firmer lines than a dark one, black fills
//   (bg-black/x) are lighter tints (shade-gain), and the surface scale runs from page grey and white cards (950, 900)
//   to near-black text (50);
// - accent colours used as text darken (50–300 to the family's 800, 400–600 to its 700), so gold, green and red text
//   stays readable on white; accent backgrounds, borders and gradients keep their colour;
// - text that sits on a filled accent button keeps its colour: text-on-accent is always white, text-surface-950 dark.
import colors from 'tailwindcss/colors'

/** '#rrggbb' as the 'r g b' triplet Tailwind's <alpha-value> colours need. */
const rgb = (hex) => {
  const n = parseInt(hex.slice(1), 16)
  return `${n >> 16} ${(n >> 8) & 255} ${n & 255}`
}

const GOLD = {
  50: '#fdf9ed', 100: '#f8edd0', 200: '#f0d89d', 300: '#e7bf63', 400: '#c9a84c',
  500: '#b8922e', 600: '#9a7424', 700: '#7a5720', 800: '#674921', 900: '#583e21', 950: '#322110',
}
/** The app's own scales (brand, accent and gold are one gold), with Yes green and No coral. */
export const SCALES = {
  brand: GOLD,
  accent: GOLD,
  gold: GOLD,
  yes: {
    50: '#edfdf6', 100: '#d1fae5', 200: '#a7f3d0', 300: '#6ee7b7', 400: '#00dc82',
    500: '#00c472', 600: '#059669', 700: '#047857', 800: '#065f46', 900: '#064e3b',
  },
  no: {
    50: '#fff1f2', 100: '#ffe4e6', 200: '#fecdd3', 300: '#fda4af', 400: '#ff4757',
    500: '#f43f5e', 600: '#e11d48', 700: '#be123c', 800: '#9f1239', 900: '#881337',
  },
}

/** Surface scale, [dark, light]: page and cards (950–700), lines (600), then text from faint (500) to strong (50). */
const SURFACE = {
  50: ['#e8e6e3', '#111827'],
  100: ['#d1cdc7', '#1f2937'],
  200: ['#9ca3af', '#374151'],
  300: ['#5c6370', '#4b5563'],
  400: ['#3b4252', '#6b7280'],
  500: ['#323a4e', '#8b929e'],
  600: ['#252b3a', '#d1d5db'],
  700: ['#1c2130', '#e5e7eb'],
  800: ['#161a24', '#f1f3f5'],
  850: ['#11141b', '#fafbfc'],
  900: ['#0f1118', '#ffffff'],
  950: ['#0b0d12', '#f4f5f7'],
}

/** Other neutral and status tokens as 'r g b', [dark, light]. The ink/ivory/day/lamp names are the design tokens. */
const TOKENS = {
  fg: ['255 255 255', '17 24 39'],
  ov: ['255 255 255', '17 24 39'],
  shade: ['0 0 0', '17 24 39'],
  'ink-0': ['7 8 11', '244 245 247'],
  'ink-1': ['13 15 20', '255 255 255'],
  'ink-2': ['19 22 29', '250 251 252'],
  'ink-3': ['27 31 40', '241 243 245'],
  ivory: ['243 239 230', '24 22 20'],
  text: ['198 202 210', '55 65 81'],
  muted: ['144 151 163', '95 102 115'],
  faint: ['127 134 147', '125 132 145'],
  day: ['143 200 255', '29 111 191'],
  'day-dim': ['106 168 232', '37 99 165'],
  lamp: ['226 189 94', '154 116 36'],
  'lamp-dim': ['201 168 76', '122 87 32'],
  'veil-deep': ['42 36 19', '248 241 222'],
  yes: ['47 217 140', '5 128 82'],
  no: ['255 102 112', '200 30 60'],
  warn: ['245 176 74', '161 89 7'],
  danger: ['255 102 112', '200 30 60'],
  // Page and panel colours components wrote out in dark (inline styles, bg-[#…]): the same values in dark, the light
  // page grey and white cards in light.
  page: ['8 9 12', '244 245 247'],
  panel: ['13 15 20', '255 255 255'],
  'panel-hi': ['22 26 36', '255 255 255'],
  'panel-lo': ['12 14 19', '255 255 255'],
  card: ['16 20 31', '255 255 255'],
  'card-hi': ['18 23 38', '255 255 255'],
  sheet: ['15 20 32', '255 255 255'],
}

/** Plain values, [dark, light]: overlay and border strength, and the line colours. */
const PLAIN = {
  'ov-gain': ['1', '1.6'],
  'bd-gain': ['1', '2.2'],
  'shade-gain': ['1', '0.4'],
  // The wallet menu's background opacity: see-through in dark as designed, solid in light (text behind would show).
  'menu-alpha-a': ['0.95', '1'],
  'menu-alpha-b': ['0.98', '1'],
  line: ['rgba(255, 255, 255, 0.08)', 'rgba(17, 24, 39, 0.1)'],
  'line-strong': ['rgba(255, 255, 255, 0.14)', 'rgba(17, 24, 39, 0.18)'],
}

/** The colour families whose text shades darken in light (the app's scales and Tailwind's own families it uses). */
const TEXT_FAMILIES = [
  'brand', 'accent', 'gold', 'yes', 'no',
  'yellow', 'amber', 'orange', 'red', 'rose', 'pink', 'fuchsia', 'purple', 'violet', 'indigo', 'blue', 'sky',
  'cyan', 'teal', 'emerald', 'green', 'lime', 'gray', 'slate', 'zinc', 'neutral', 'stone',
]
const family = (name) => SCALES[name] ?? colors[name]
/** The shade a text colour takes in light: 50–300 → 800, 400–600 → 700, darker shades unchanged. */
const lightTextShade = (shade) => (Number(shade) <= 300 ? 800 : Number(shade) <= 600 ? 700 : Number(shade))

const v = (name) => `rgb(var(--${name}) / <alpha-value>)`

/** Tailwind colour entries, for tailwind.config.js. */
export const palette = {
  /** theme.extend.colors: neutrals that follow the theme everywhere. */
  colors: {
    white: v('fg'),
    surface: Object.fromEntries(Object.keys(SURFACE).map((s) => [s, v(`surface-${s}`)])),
  },
  /** theme.extend.textColor: accent text darkens in light; text on a filled accent keeps its colour. */
  textColor: {
    ...Object.fromEntries(
      TEXT_FAMILIES.map((name) => [
        name,
        {
          ...(name === 'yes' || name === 'no' ? { DEFAULT: v(name) } : {}),
          ...Object.fromEntries(
            Object.keys(family(name)).map((s) => [s, Number(s) <= 600 ? v(`text-${name}-${s}`) : family(name)[s]]),
          ),
        },
      ]),
    ),
    surface: {
      ...Object.fromEntries(Object.keys(SURFACE).map((s) => [s, v(`surface-${s}`)])),
      950: SURFACE[950][0],
    },
    'on-accent': '#ffffff',
  },
  /**
   * White overlays: a dark tint in light. Black fills (inset panels bg-black/20, modal backdrops bg-black/60): black in
   * dark, a lighter dark tint in light.
   */
  backgroundColor: {
    white: 'rgb(var(--ov) / calc(<alpha-value> * var(--ov-gain)))',
    black: 'rgb(var(--shade) / calc(<alpha-value> * var(--shade-gain)))',
  },
  borderColor: {
    white: 'rgb(var(--ov) / calc(<alpha-value> * var(--bd-gain)))',
    line: 'var(--line)',
    'line-strong': 'var(--line-strong)',
  },
  divideColor: { white: 'rgb(var(--ov) / calc(<alpha-value> * var(--bd-gain)))' },
  ringColor: { white: 'rgb(var(--ov) / calc(<alpha-value> * var(--bd-gain)))' },
  /** The design tokens, for theme.extend.colors. */
  tokens: Object.fromEntries(Object.keys(TOKENS).map((t) => [t, v(t)])),
}

/** The CSS variables of one theme (0 = dark, 1 = light). */
function variables(i) {
  const out = {}
  for (const [s, pair] of Object.entries(SURFACE)) out[`--surface-${s}`] = rgb(pair[i])
  for (const [t, pair] of Object.entries(TOKENS)) out[`--${t}`] = pair[i]
  for (const [t, pair] of Object.entries(PLAIN)) out[`--${t}`] = pair[i]
  for (const name of TEXT_FAMILIES) {
    const f = family(name)
    for (const s of Object.keys(f)) {
      if (Number(s) <= 600) out[`--text-${name}-${s}`] = rgb(i === 0 ? f[s] : f[lightTextShade(s)])
    }
  }
  out['color-scheme'] = i === 0 ? 'dark' : 'light'
  return out
}

/**
 * The base CSS: light on :root (the default), dark under html.dark. The landing page (.vl) follows the theme too; its
 * own colours (page, panels, ivory text, glow and orrery) are in src/styles/landing.css and HeroOrrery.tsx.
 */
export function themeVariables() {
  return { ':root': variables(1), 'html.dark': variables(0) }
}
