import { describe, expect, it } from 'vitest'
import { BLUR_TABLE, blurRatio, exposure, privacyLevel, SPLIT_TARGET, splitAdvice } from './privacy'

const USDC = 1_000_000n

describe('exposure: the privacy meter', () => {
  it('returns the design table at its own rows', () => {
    const table: [number, number, number][] = [
      [0.05, 0.57, 0.01],
      [0.1, 0.63, 0.04],
      [0.2, 0.75, 0.16],
      [0.3, 0.84, 0.33],
      [0.5, 0.96, 0.75],
      [1, 1, 1],
    ]
    expect(BLUR_TABLE.map((r) => [r.ratio, r.guess, r.proof])).toEqual(table)
    for (const [ratio, guess, proof] of table) {
      const e = exposure(ratio)
      expect(e.guess).toBeCloseTo(guess, 10)
      expect(e.proof).toBeCloseTo(proof, 10)
    }
  })

  it('starts from a coin flip: no order, nothing to guess', () => {
    expect(exposure(0)).toEqual({ guess: 0.5, proof: 0 })
    expect(exposure(-1)).toEqual({ guess: 0.5, proof: 0 })
    expect(exposure(Number.NaN)).toEqual({ guess: 0.5, proof: 0 })
  })

  it('interpolates in a straight line between rows', () => {
    // Halfway between 5% (57%, 1%) and 10% (63%, 4%).
    expect(exposure(0.075).guess).toBeCloseTo(0.6, 10)
    expect(exposure(0.075).proof).toBeCloseTo(0.025, 10)
    // Halfway between nothing (50%, 0%) and 5% (57%, 1%).
    expect(exposure(0.025).guess).toBeCloseTo(0.535, 10)
    expect(exposure(0.025).proof).toBeCloseTo(0.005, 10)
    // Three fifths of the way from 50% (96%, 75%) to 100% (100%, 100%).
    expect(exposure(0.8).guess).toBeCloseTo(0.984, 10)
    expect(exposure(0.8).proof).toBeCloseTo(0.9, 10)
  })

  it('never falls as the order grows', () => {
    let last = exposure(0)
    for (let r = 0.01; r <= 1.2; r += 0.01) {
      const e = exposure(r)
      expect(e.guess).toBeGreaterThanOrEqual(last.guess)
      expect(e.proof).toBeGreaterThanOrEqual(last.proof)
      last = e
    }
  })

  it('is fully exposed at the blur and above it', () => {
    expect(exposure(1)).toEqual({ guess: 1, proof: 1 })
    expect(exposure(3.5)).toEqual({ guess: 1, proof: 1 })
  })
})

describe('blurRatio', () => {
  it('divides the order by the blur', () => {
    expect(blurRatio(10n * USDC, 100n * USDC)).toBeCloseTo(0.1, 12)
    // The 2^26 blur of the form's default: 67.108864 USDC.
    expect(blurRatio(6_710_886n, 1n << 26n)).toBeCloseTo(0.1, 6)
  })

  it('is zero without an order or without a blur', () => {
    expect(blurRatio(0n, 100n * USDC)).toBe(0)
    expect(blurRatio(5n * USDC, 0n)).toBe(0)
  })
})

describe('privacyLevel', () => {
  it('names the bands of the table', () => {
    expect(privacyLevel(0)).toBe('none')
    expect(privacyLevel(0.05)).toBe('hidden')
    expect(privacyLevel(0.1)).toBe('hidden')
    expect(privacyLevel(0.11)).toBe('blurred')
    expect(privacyLevel(0.3)).toBe('blurred')
    expect(privacyLevel(0.31)).toBe('exposed')
    expect(privacyLevel(0.99)).toBe('exposed')
    expect(privacyLevel(1)).toBe('visible')
    expect(privacyLevel(4)).toBe('visible')
  })
})

describe('splitAdvice', () => {
  const blur = 100n * USDC

  it('has nothing to say about an order already within the target', () => {
    expect(splitAdvice(10n * USDC, blur)).toBeNull()
    expect(splitAdvice(1n * USDC, blur)).toBeNull()
  })

  it('splits a large order into parts of at most a tenth of the blur', () => {
    const advice = splitAdvice(50n * USDC, blur)
    expect(advice).not.toBeNull()
    expect(advice?.parts).toBe(5)
    expect(advice?.each).toBe(10n * USDC)
    expect(advice?.exposure.guess).toBeCloseTo(0.63, 10)
    expect(advice?.exposure.proof).toBeCloseTo(0.04, 10)
  })

  it('rounds the number of parts up, so no part is over the target', () => {
    const advice = splitAdvice(25n * USDC, blur)
    expect(advice?.parts).toBe(3)
    expect(blurRatio(advice?.each ?? 0n, blur)).toBeLessThanOrEqual(SPLIT_TARGET)
  })
})
