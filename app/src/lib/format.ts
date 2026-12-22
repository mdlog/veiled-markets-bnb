// How numbers, times and identifiers are written on screen. Amounts are bigint in token base units: USDC, cUSDC and
// shares have 6 decimals; BNB has 18.

export const UNIT = 1_000_000n
const group = new Intl.NumberFormat('en-US')

/**
 * A 6-decimal amount as text, truncated (never rounded up, so a balance never reads higher than it is). A non-zero
 * amount that would show as 0.00 gets the digits it needs instead.
 */
export function formatUnits(value: bigint, decimals = 2, base = 6): string {
  const neg = value < 0n
  const abs = neg ? -value : value
  let shown = Math.min(decimals, base)
  const cut = (d: number) => abs / 10n ** BigInt(base - d)
  if (abs !== 0n && cut(shown) === 0n) {
    while (shown < base && cut(shown) === 0n) shown++
  }
  const scaled = cut(shown)
  const pow = 10n ** BigInt(shown)
  const whole = scaled / pow
  const frac = shown === 0 ? '' : (scaled % pow).toString().padStart(shown, '0')
  return `${neg ? '-' : ''}${group.format(whole)}${shown === 0 ? '' : `.${frac}`}`
}

/** "1,234.50 USDC" (or without the unit). */
export function formatUsdc(value: bigint, opts: { unit?: boolean | string; decimals?: number } = {}): string {
  const text = formatUnits(value, opts.decimals ?? 2)
  if (opts.unit === false) return text
  return `${text} ${typeof opts.unit === 'string' ? opts.unit : 'USDC'}`
}

export function formatShares(value: bigint, decimals = 2): string {
  return formatUnits(value, decimals)
}

/** BNB (18 decimals) to four places. */
export function formatBnb(value: bigint): string {
  return formatUnits(value, 4, 18)
}

/** "12.4K", "1.2M" for volumes; small amounts in full. */
export function formatCompact(value: bigint): string {
  const n = Number(value) / 1e6
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`
  return group.format(Math.floor(n))
}

/** What the user typed as a 6-decimal amount, or null when it is not a positive number. */
export function parseAmount(text: string): bigint | null {
  const t = text.trim().replace(/,/g, '')
  if (!/^\d*\.?\d*$/.test(t) || t === '' || t === '.') return null
  const [whole, frac = ''] = t.split('.')
  if (frac.length > 6) return null
  const value = BigInt(whole || '0') * UNIT + BigInt(frac.padEnd(6, '0') || '0')
  return value > 0n ? value : null
}

/** A number of whole units (may be fractional) as a 6-decimal amount. */
export const toUnits = (n: number): bigint => BigInt(Math.round(n * 1e6))
export const fromUnits = (v: bigint): number => Number(v) / 1e6

/** A price between 0 and 1 as cents: "58.3¢". */
export function formatCents(price: number): string {
  const c = price * 100
  return `${c >= 99.95 || c < 0.05 ? c.toFixed(0) : c.toFixed(1)}¢`
}

/** A share between 0 and 1 as a percentage: "58%". */
export function formatPct(share: number, digits = 0): string {
  return `${(share * 100).toFixed(digits)}%`
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const formatUsd = (n: number) => usd.format(n)

/** "0x71C7…976F". */
export function shortAddress(address: string, head = 6, tail = 4): string {
  if (!address) return ''
  if (address.length <= head + tail + 1) return address
  return `${address.slice(0, head)}…${address.slice(-tail)}`
}

/** A ciphertext handle shortened the same way: "0x8f3a…c41e". */
export const shortHandle = (handle: string) => shortAddress(handle, 6, 4)

/** "2d 4h", "3h 12m", "4m 05s", "12s"; "0s" once the time has passed. */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${String(sec).padStart(2, '0')}s`
  return `${sec}s`
}

/** A batch length in words: "15 seconds", "2 minutes", "1 hour". */
export function formatSpan(seconds: number): string {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
  if (seconds < 60) return plural(seconds, 'second')
  if (seconds < 3600) return seconds % 60 === 0 ? plural(seconds / 60, 'minute') : `${Math.floor(seconds / 60)} min ${seconds % 60} s`
  return seconds % 3600 === 0 ? plural(seconds / 3600, 'hour') : `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min`
}

const dateTime = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC',
})
const timeOnly = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'UTC' })

/** "22 Dec 2026, 14:30 UTC". Times are shown in UTC so two people reading a market see the same deadline. */
export function formatDateTime(unix: number): string {
  if (!unix) return '—'
  return `${dateTime.format(new Date(unix * 1000))} UTC`
}

/** "14:30:05 UTC". */
export function formatTime(unix: number): string {
  if (!unix) return '—'
  return `${timeOnly.format(new Date(unix * 1000))} UTC`
}

/** "12s ago", "3m ago", "2h ago", "5d ago". */
export function formatAgo(unix: number, now: number): string {
  const s = Math.max(0, now - unix)
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

/** A unix time as the value of an <input type="datetime-local"> (local time), and back. */
export function toLocalInput(unix: number): string {
  const d = new Date(unix * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
export function fromLocalInput(value: string): number | null {
  const ms = new Date(value).getTime()
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null
}
