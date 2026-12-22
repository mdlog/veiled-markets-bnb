// The app's two themes, light (the default) and dark, chosen by the visitor and kept in localStorage. The theme is a
// class on <html> (`light` or `dark`); the palette's CSS variables follow it (theme-palette.js, tailwind.config.js),
// so components keep their classes. public/theme-init.js applies the saved theme before first paint, with the same key
// and the same stored shape as here.
import { useSyncExternalStore } from 'react'

export type Theme = 'light' | 'dark'
export const DEFAULT_THEME: Theme = 'light'
export const THEME_KEY = 'veiled-theme'

/** The browser chrome colour per theme (<meta name="theme-color">): each theme's page background. */
const THEME_COLOR: Record<Theme, string> = { light: '#f5f6f8', dark: '#08090c' }

/** The theme saved under THEME_KEY, or the default when nothing readable is saved. */
export function storedTheme(raw: string | null): Theme {
  try {
    return JSON.parse(raw ?? '')?.state?.theme === 'dark' ? 'dark' : DEFAULT_THEME
  } catch {
    return DEFAULT_THEME
  }
}

/** Puts `theme` on the page: one theme class on <html>, the native color scheme, and the browser chrome colour. */
export function applyTheme(theme: Theme, doc: Document = document): void {
  const root = doc.documentElement
  root.classList.toggle('dark', theme === 'dark')
  root.classList.toggle('light', theme === 'light')
  root.style.colorScheme = theme
  doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[theme])
}

function readSaved(): Theme {
  try {
    return storedTheme(localStorage.getItem(THEME_KEY))
  } catch {
    return DEFAULT_THEME
  }
}

let current: Theme = typeof window === 'undefined' ? DEFAULT_THEME : readSaved()
const listeners = new Set<() => void>()

export function getTheme(): Theme {
  return current
}

export function setTheme(theme: Theme): void {
  current = theme
  applyTheme(theme)
  try {
    localStorage.setItem(THEME_KEY, JSON.stringify({ state: { theme }, version: 0 }))
  } catch {
    /* private mode: the choice lasts for this visit */
  }
  listeners.forEach((l) => l())
}

export function toggleTheme(): void {
  setTheme(current === 'dark' ? 'light' : 'dark')
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The current theme; the component renders again when it changes. */
export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, getTheme, () => DEFAULT_THEME)
}

/**
 * Concrete colours for what CSS variables cannot reach (canvas drawing, chart-library props): ink is the theme's
 * text colour at an alpha, as bg-white/x is in Tailwind classes here.
 */
export function themeInk(theme: Theme) {
  const dark = theme === 'dark'
  return {
    theme,
    ink: (a: number) => (dark ? `rgba(255, 255, 255, ${a})` : `rgba(17, 24, 39, ${Math.min(1, Number((a * 1.6).toFixed(3)))})`),
    panel: dark ? 'rgba(15, 17, 24, 0.96)' : 'rgba(255, 255, 255, 0.98)',
    yes: dark ? '#00dc82' : '#047857',
    no: dark ? '#ff4757' : '#be123c',
    gold: dark ? '#e7bf63' : '#9a7424',
    day: dark ? 'rgb(143, 200, 255)' : 'rgb(29, 111, 191)',
  }
}
