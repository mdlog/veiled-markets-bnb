// The Veiled Markets theme (brand gold, surfaces, Yes/No, display fonts) and its design tokens: ink surfaces, ivory
// text, day (public) and lamp (private). Two themes, light (the default) and dark: the colours that differ are CSS
// variables (RGB triplets, so opacity modifiers work: bg-lamp/10) written by theme-palette.js, which explains the
// light theme's rules.
import plugin from 'tailwindcss/plugin'
import { palette, SCALES, themeVariables } from './theme-palette.js'

const v = (name) => `rgb(var(--${name}) / <alpha-value>)`

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      // Light and dark (theme-palette.js): white overlays, accent text and on-accent text per theme.
      textColor: palette.textColor,
      backgroundColor: palette.backgroundColor,
      borderColor: palette.borderColor,
      divideColor: palette.divideColor,
      ringColor: palette.ringColor,
      colors: {
        // Design tokens (see src/styles/globals.css): ink surfaces, ivory text, day (public) and lamp (private).
        ink: { 0: v('ink-0'), 1: v('ink-1'), 2: v('ink-2'), 3: v('ink-3') },
        ivory: v('ivory'),
        text: v('text'),
        muted: v('muted'),
        faint: v('faint'),
        day: { DEFAULT: v('day'), dim: v('day-dim') },
        lamp: { DEFAULT: v('lamp'), dim: v('lamp-dim') },
        veil: v('veil-deep'),
        warn: v('warn'),
        danger: v('danger'),
        // Page and panels that follow the theme (theme-palette.js): bg-page, bg-panel, bg-card, bg-sheet, ...
        page: v('page'),
        panel: { DEFAULT: v('panel'), hi: v('panel-hi'), lo: v('panel-lo') },
        card: { DEFAULT: v('card'), hi: v('card-hi') },
        sheet: v('sheet'),
        // The landing page's own colours (src/styles/landing.css): dark as designed, and light under the default theme.
        vl: {
          ink: v('vl-ink'),
          panel: v('vl-panel'),
          raised: v('vl-raised'),
          tile: v('vl-tile'),
          ivory: v('vl-ivory'),
          text: v('vl-text'),
          muted: v('vl-muted'),
          warn: v('vl-warn'),
        },
        // The app's scales (theme-palette.js): brand, accent and gold are one gold; Yes green, No coral. Their
        // backgrounds are the same in both themes; their text shades follow the theme (palette.textColor).
        brand: SCALES.brand,
        accent: SCALES.accent,
        gold: SCALES.gold,
        yes: { DEFAULT: v('yes'), ...SCALES.yes },
        no: { DEFAULT: v('no'), ...SCALES.no },
        // Neutrals that follow the theme: white (text-white is near-black in light) and the surface scale.
        ...palette.colors,
        // Semantic colors
        bullish: {
          DEFAULT: '#00dc82',
        },
        bearish: {
          DEFAULT: '#ff4757',
        },
        volatile: {
          DEFAULT: '#ffa502',
        },
      },
      fontFamily: {
        sans: ['Instrument Sans', 'SF Pro Display', 'system-ui', '-apple-system', 'sans-serif'],
        display: ['DM Serif Display', 'Georgia', 'serif'],
        serif: ['"Instrument Serif"', 'Georgia', 'serif'],
        heading: ['Instrument Sans', 'SF Pro Display', 'system-ui', 'sans-serif'],
        body: ['Inter', 'SF Pro Text', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'SF Mono', 'ui-monospace', 'monospace'],
      },
      fontSize: {
        'display-xl': ['clamp(2.75rem, 6.2vw, 5.25rem)', { lineHeight: '1', letterSpacing: '-0.02em' }],
        'display-lg': ['4.5rem', { lineHeight: '1.05', letterSpacing: '-0.03em', fontWeight: '400' }],
        'display-md': ['3.5rem', { lineHeight: '1.05', letterSpacing: '-0.025em', fontWeight: '400' }],
        'display-sm': ['2.5rem', { lineHeight: '1.1', letterSpacing: '-0.02em', fontWeight: '400' }],
        'title': ['1.375rem', { lineHeight: '1.3', fontWeight: '600' }],
        'heading': ['1.0625rem', { lineHeight: '1.4', fontWeight: '600' }],
        'heading-lg': ['1.875rem', { lineHeight: '1.2', letterSpacing: '-0.015em', fontWeight: '600' }],
        'heading-md': ['1.5rem', { lineHeight: '1.3', letterSpacing: '-0.01em', fontWeight: '600' }],
        'heading-sm': ['1.25rem', { lineHeight: '1.4', letterSpacing: '-0.005em', fontWeight: '600' }],
        'body-lg': ['1.125rem', { lineHeight: '1.6' }],
        'body': ['1rem', { lineHeight: '1.6' }],
        'body-sm': ['0.875rem', { lineHeight: '1.5' }],
        'caption': ['0.75rem', { lineHeight: '1.5' }],
        'tag': ['0.6875rem', { lineHeight: '1', letterSpacing: '0.12em', fontWeight: '600' }],
        'ledger': ['0.8125rem', { lineHeight: '1.5' }],
        'overline': ['0.6875rem', { lineHeight: '1', letterSpacing: '0.08em', fontWeight: '600' }],
      },
      backgroundImage: {
        'gradient-radial': 'radial-gradient(var(--tw-gradient-stops))',
        'gradient-conic': 'conic-gradient(from 180deg at 50% 50%, var(--tw-gradient-stops))',
        'gradient-mesh': `
          radial-gradient(ellipse at 20% 0%, rgba(201, 168, 76, 0.06) 0%, transparent 50%),
          radial-gradient(ellipse at 80% 100%, rgba(0, 220, 130, 0.04) 0%, transparent 50%),
          radial-gradient(ellipse at 50% 50%, rgba(13, 15, 20, 1) 0%, rgba(8, 9, 12, 1) 100%)
        `,
        'gradient-spotlight': 'radial-gradient(ellipse 80% 50% at 50% -20%, rgba(201, 168, 76, 0.12), transparent)',
        'gradient-card': 'linear-gradient(135deg, rgba(201, 168, 76, 0.04) 0%, rgba(0, 220, 130, 0.02) 100%)',
      },
      animation: {
        'pulse-slow': 'pulse 4s cubic-bezier(0.4, 0, 0.6, 1) infinite',
        'pulse-soft': 'pulseSoft 3s ease-in-out infinite',
        'float': 'float 6s ease-in-out infinite',
        'glow': 'glow 2s ease-in-out infinite',
        'shimmer': 'shimmer 2s linear infinite',
        'gradient-x': 'gradient-x 8s ease infinite',
        'fade-in': 'fadeIn 0.5s cubic-bezier(0.16, 1, 0.3, 1) forwards',
        'fade-in-up': 'fadeUp 0.6s cubic-bezier(0.16, 1, 0.3, 1) forwards',
        'slide-in-right': 'slide-in-right 0.3s cubic-bezier(0.16, 1, 0.3, 1)',
        'scale-in': 'scaleIn 0.3s cubic-bezier(0.16, 1, 0.3, 1) forwards',
        'spin-slow': 'spin 3s linear infinite',
        'border-pulse': 'border-pulse 2s ease-in-out infinite',
      },
      keyframes: {
        float: {
          '0%, 100%': { transform: 'translateY(0)' },
          '50%': { transform: 'translateY(-10px)' },
        },
        glow: {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.5' },
        },
        pulseSoft: {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.6' },
        },
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
        'gradient-x': {
          '0%, 100%': { backgroundPosition: '0% 50%' },
          '50%': { backgroundPosition: '100% 50%' },
        },
        fadeIn: {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        fadeUp: {
          from: { opacity: '0', transform: 'translateY(12px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        scaleIn: {
          from: { opacity: '0', transform: 'scale(0.95)' },
          to: { opacity: '1', transform: 'scale(1)' },
        },
        'slide-in-right': {
          '0%': { opacity: '0', transform: 'translateX(10px)' },
          '100%': { opacity: '1', transform: 'translateX(0)' },
        },
        'border-pulse': {
          '0%, 100%': { borderColor: 'rgba(201, 168, 76, 0.15)' },
          '50%': { borderColor: 'rgba(201, 168, 76, 0.4)' },
        },
      },
      boxShadow: {
        'glow-brand': '0 0 20px rgba(201, 168, 76, 0.2), 0 0 60px rgba(201, 168, 76, 0.08)',
        'glow-accent': '0 0 20px rgba(201, 168, 76, 0.2), 0 0 60px rgba(201, 168, 76, 0.08)',
        'glow-yes': '0 0 20px rgba(0, 220, 130, 0.2), 0 0 60px rgba(0, 220, 130, 0.08)',
        'glow-no': '0 0 20px rgba(255, 71, 87, 0.2), 0 0 60px rgba(255, 71, 87, 0.08)',
        'glow-gold': '0 0 20px rgba(201, 168, 76, 0.25), 0 0 60px rgba(201, 168, 76, 0.1)',
        'inner-glow': 'inset 0 1px 0 0 rgba(255, 255, 255, 0.03)',
        'elevated': '0 2px 4px -1px rgba(0, 0, 0, 0.3), 0 1px 2px -1px rgba(0, 0, 0, 0.2)',
        'elevated-md': '0 4px 6px -1px rgba(0, 0, 0, 0.3), 0 2px 4px -2px rgba(0, 0, 0, 0.2)',
        'elevated-lg': '0 10px 15px -3px rgba(0, 0, 0, 0.4), 0 4px 6px -4px rgba(0, 0, 0, 0.3)',
        'card': '0 0 0 1px rgba(255, 255, 255, 0.04), 0 4px 20px rgba(0, 0, 0, 0.3)',
        'card-hover': '0 0 0 1px rgba(201, 168, 76, 0.15), 0 8px 30px rgba(0, 0, 0, 0.4), 0 0 40px rgba(201, 168, 76, 0.04)',
        'panel': '0 1px 3px 0 rgba(0,0,0,0.3), 0 1px 2px -1px rgba(0,0,0,0.3)',
        'panel-lg': '0 4px 20px -4px rgba(0,0,0,0.4), 0 2px 4px -2px rgba(0,0,0,0.3)',
        dialog: '0 24px 80px -24px rgba(0,0,0,0.8)',
      },
      borderRadius: {
        '4xl': '2rem',
        ctl: '6px',
        panel: '10px',
        stamp: '2px',
      },
      maxWidth: {
        page: '1240px',
      },
      transitionTimingFunction: {
        enter: 'cubic-bezier(0.16, 1, 0.3, 1)',
        veil: 'cubic-bezier(0.65, 0, 0.35, 1)',
      },
      spacing: {
        '18': '4.5rem',
        '88': '22rem',
        '128': '32rem',
      },
      backdropBlur: {
        'xs': '2px',
      },
      transitionDuration: {
        '400': '400ms',
      },
    },
  },
  // The palette's CSS variables: light on :root (the default), dark under html.dark.
  plugins: [plugin(({ addBase }) => addBase(themeVariables()))],
}
