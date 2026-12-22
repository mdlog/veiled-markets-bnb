// The hero's stream, without the drawing: the orders it shows, when one crosses the veil, and how a batch runs.
//
// What it says is the product's privacy model (docs/DESIGN.md): an order is written in the trader's browser, and the
// browser encrypts it. Crossing the veil, the wallet stays readable, because who sent an order is public; the side and
// the size turn into ciphertext. Sealed orders gather in a batch, and a batch gives one public price. Wallets, sides
// and sizes on the stage are examples, and the page says so; the prices are the market's own cleared batches.
import type { Theme } from '@/lib/theme'

export interface OrderSample {
  /** An example wallet, shortened as the app shortens addresses: '0x71C7…976F'. */
  wallet: string
  kind: 'buy' | 'sell'
  side: 'yes' | 'no'
  /** An example amount: USDC for a buy, shares for a sell. */
  amount: number
}

const HEX = '0123456789abcdef'
const AMOUNTS = [5, 10, 12, 20, 25, 40, 50, 75, 100, 150, 250]

/** A small seeded generator, so a visit's stream is the same from one render to the next. */
export function seeded(seed: number): () => number {
  let s = seed
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function exampleWallet(rnd: () => number): string {
  const pick = (n: number) => Array.from({ length: n }, () => HEX[Math.floor(rnd() * 16)]).join('')
  return `0x${pick(4).toUpperCase()}…${pick(4).toUpperCase()}`
}

/** `count` example orders: mostly buys, on both sides, from example wallets. */
export function orderSamples(count = 24, seed = 7): OrderSample[] {
  const rnd = seeded(seed)
  return Array.from({ length: count }, () => ({
    wallet: exampleWallet(rnd),
    kind: rnd() < 0.78 ? ('buy' as const) : ('sell' as const),
    side: rnd() < 0.55 ? ('yes' as const) : ('no' as const),
    amount: AMOUNTS[Math.floor(rnd() * AMOUNTS.length)],
  }))
}

/** An order as its sender reads it: 'BUY YES · 25 USDC'. */
export function orderText(o: OrderSample): string {
  return `${o.kind.toUpperCase()} ${o.side.toUpperCase()} · ${o.amount} ${o.kind === 'buy' ? 'USDC' : 'shares'}`
}

/** A small integer hash, so a scrambled frame is the same for the same inputs. */
function mix(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

/**
 * What the chain holds of order `id`: four ciphertexts, one per amount (buy Yes, buy No, sell Yes, sell No), shown as
 * four short hex groups. They say nothing about the order: two orders that are alike get different groups.
 */
export function cipherText(id: number): string {
  return [0, 1, 2, 3]
    .map((k) => {
      const h = mix(id * 4 + k + 1)
      return Array.from({ length: 4 }, (_, i) => HEX[(h >>> (i * 4)) & 15]).join('')
    })
    .join(' ')
}

/** True when a row whose top was at `prevTop` and is now at `top` (height `h`) has just reached the veil. */
export function crossesVeil(prevTop: number, top: number, h: number, veilY: number): boolean {
  const mid = (y: number) => y + h / 2
  return mid(prevTop) < veilY && mid(top) >= veilY
}

/** Characters a decoding text cycles through. */
export const SCRAMBLE_CHARS = '0123456789abcdefABCDEF#%*+=<>/'

/**
 * `from` decoding into `to`: at `p` 0 every character is a random one, as long as `from`; the length moves to `to`'s
 * over the first half, and the characters of `to` settle one by one, left to right, until at `p` 1 it reads `to`.
 * `tick` picks the random characters (it moves a few times a second), `id` keeps two texts from scrambling alike.
 */
export function scrambled(from: string, to: string, p: number, tick: number, id: number): string {
  if (p >= 1) return to
  const k = Math.max(0, p)
  const n = Math.round(from.length + (to.length - from.length) * Math.min(1, k * 2))
  let out = ''
  for (let i = 0; i < n; i++) {
    const settle = 0.2 + 0.75 * (to.length > 1 ? i / (to.length - 1) : 0)
    if (i < to.length && k >= settle) out += to[i]
    else if (to[i] === ' ' && k >= settle - 0.1) out += ' '
    else out += SCRAMBLE_CHARS[mix(id * 7919 + i * 131 + tick * 31) % SCRAMBLE_CHARS.length]
  }
  return out
}

/** One price the stream's batches clear at: a cleared batch of the market shown, or an example. */
export interface BatchPrice {
  /** The batch's number. */
  id: number
  /** Price of Yes, 0..1. */
  price: number
}

/** Prices for when no market has a cleared batch yet. They read as examples; the caption says so. */
export const EXAMPLE_PRICES: BatchPrice[] = [
  { id: 1, price: 0.5 },
  { id: 2, price: 0.53 },
  { id: 3, price: 0.51 },
  { id: 4, price: 0.56 },
]

/** Seconds a batch on the stage stays open, and how long its clearing shows. */
export const BATCH_OPEN_S = 7.5
export const BATCH_CLEAR_S = 1.6

export interface BatchClock {
  /** Which batch is running, counted from 0. */
  index: number
  phase: 'open' | 'clearing'
  /** 0..1 through the phase. */
  progress: number
}

/** Where the stage's batch cycle is at `t` stream seconds. */
export function batchClock(t: number): BatchClock {
  const span = BATCH_OPEN_S + BATCH_CLEAR_S
  const index = Math.floor(Math.max(0, t) / span)
  const into = Math.max(0, t) - index * span
  return into < BATCH_OPEN_S ? { index, phase: 'open', progress: into / BATCH_OPEN_S } : { index, phase: 'clearing', progress: (into - BATCH_OPEN_S) / BATCH_CLEAR_S }
}

/** The stream's colours in one theme. */
export interface StreamInk {
  text: string
  muted: string
  card: string
  cardLine: string
  chip: string
  wallet: string
  gold: string
  /** The dissolving order's grains. */
  grain: string
  yes: string
  no: string
  /** The public record's blue: the batch's price. */
  day: string
  /** The page behind the stage, for the labels' backing. */
  page: string
  /** The batch plaque. */
  plaque: string
}

/**
 * Dark: the landing page's ivory, panels and bright gold. Light: dark ink on white cards, a deeper gold, and the
 * darker outcome colours the light theme uses for text (theme-palette.js).
 */
export const STREAM_INK: Record<Theme, StreamInk> = {
  dark: {
    text: '#f3efe6',
    muted: '#8b919e',
    card: 'rgba(12, 14, 19, 0.86)',
    cardLine: 'rgba(255, 255, 255, 0.09)',
    chip: 'rgba(255, 255, 255, 0.07)',
    wallet: '#c4c8d0',
    gold: '#e7bf63',
    grain: '#e7bf63',
    yes: '#00dc82',
    no: '#ff4757',
    day: '#8fc8ff',
    page: '#07080b',
    plaque: 'rgba(16, 18, 24, 0.96)',
  },
  light: {
    text: '#15171c',
    muted: '#5c6370',
    card: 'rgba(255, 255, 255, 0.94)',
    cardLine: 'rgba(17, 24, 39, 0.12)',
    chip: 'rgba(17, 24, 39, 0.06)',
    wallet: '#374151',
    gold: '#9a7424',
    grain: '#b8922e',
    yes: '#047857',
    no: '#be123c',
    day: '#1d6fbf',
    page: '#f4f5f7',
    plaque: 'rgba(255, 255, 255, 0.98)',
  },
}
