// Types for theme-palette.js (plain JS so tailwind.config.js can import it).
type Scale = Record<string, string>
export const SCALES: { brand: Scale; accent: Scale; gold: Scale; yes: Scale; no: Scale }
export const palette: {
  colors: Record<string, string | Scale>
  textColor: Record<string, string | Scale>
  backgroundColor: Record<string, string>
  borderColor: Record<string, string>
  divideColor: Record<string, string>
  ringColor: Record<string, string>
}
export function themeVariables(): Record<string, Record<string, string>>
