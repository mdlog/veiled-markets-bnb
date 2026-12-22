// The privacy meter's arithmetic. Every batch's totals are opened only after the noise fund's random order has been
// mixed in. How well that hides one order depends on its size next to the market's blur B (the size of the noise per
// side and batch). The table is docs/DESIGN.md's, measured by simulation for a lone order of size s:
//
//   s / B    an observer's best guess of the side is right    the totals prove the side
//    5%                       57%                                       1%
//   10%                       63%                                       4%
//   20%                       75%                                      16%
//   30%                       84%                                      33%
//   50%                       96%                                      75%
//  100%                      100%                                     100%
//
// A coin flip is right 50% of the time, so the table starts from (0, 50%, 0%). Between rows the meter interpolates
// in a straight line.

export interface Exposure {
  /** How often an observer's best guess of the order's side is right, 0.5 to 1. */
  guess: number
  /** How often the batch totals prove the side outright, 0 to 1. */
  proof: number
}

export const BLUR_TABLE: readonly (Exposure & { ratio: number })[] = [
  { ratio: 0.05, guess: 0.57, proof: 0.01 },
  { ratio: 0.1, guess: 0.63, proof: 0.04 },
  { ratio: 0.2, guess: 0.75, proof: 0.16 },
  { ratio: 0.3, guess: 0.84, proof: 0.33 },
  { ratio: 0.5, guess: 0.96, proof: 0.75 },
  { ratio: 1, guess: 1, proof: 1 },
]

const POINTS = [{ ratio: 0, guess: 0.5, proof: 0 }, ...BLUR_TABLE]

/** The table's two numbers for an order of `ratio` = size / blur. */
export function exposure(ratio: number): Exposure {
  if (!Number.isFinite(ratio) || ratio <= 0) return { guess: 0.5, proof: 0 }
  if (ratio >= 1) return { guess: 1, proof: 1 }
  for (let i = 1; i < POINTS.length; i++) {
    const a = POINTS[i - 1]
    const b = POINTS[i]
    if (ratio <= b.ratio) {
      const t = (ratio - a.ratio) / (b.ratio - a.ratio)
      return { guess: a.guess + (b.guess - a.guess) * t, proof: a.proof + (b.proof - a.proof) * t }
    }
  }
  return { guess: 1, proof: 1 }
}

/** An order's size next to the blur, both in the same 6-decimal units. */
export function blurRatio(size: bigint, blur: bigint): number {
  if (blur <= 0n || size <= 0n) return 0
  return Number(size) / Number(blur)
}

export type PrivacyLevel = 'none' | 'hidden' | 'blurred' | 'exposed' | 'visible'

/** The meter's reading. The bands are the app's own words for the table's rows: up to 10%, up to 30%, above, 100%. */
export function privacyLevel(ratio: number): PrivacyLevel {
  if (ratio <= 0) return 'none'
  if (ratio <= 0.1) return 'hidden'
  if (ratio <= 0.3) return 'blurred'
  if (ratio < 1) return 'exposed'
  return 'visible'
}

/** The share of the blur the split advice aims for: the table's 10% row (best guess 63%, proof 4%). */
export const SPLIT_TARGET = 0.1

export interface SplitAdvice {
  /** How many orders, one per batch. */
  parts: number
  /** The size of each. */
  each: bigint
  /** What each part's exposure would be. */
  exposure: Exposure
}

/** How to split an order so each part is at most `target` of the blur; null when it already is. */
export function splitAdvice(size: bigint, blur: bigint, target = SPLIT_TARGET): SplitAdvice | null {
  const ratio = blurRatio(size, blur)
  if (ratio <= target) return null
  const parts = Math.ceil(ratio / target - 1e-9)
  const each = size / BigInt(parts)
  return { parts, each, exposure: exposure(blurRatio(each, blur)) }
}
