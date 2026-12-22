import { describe, expect, it } from 'vitest'
import { clear, clearingPrice, estimateFill, MAX_PRICE, MIN_PRICE, poolPrice, scale, WAD, wadToNumber } from './batch-math'

const USDC = 1_000_000n

describe('clearingPrice', () => {
  it('is the pool price for an empty batch', () => {
    const p = clearingPrice(600n * USDC, 400n * USDC, 0n, 0n, 0n)
    expect(wadToNumber(p)).toBeCloseTo(0.4, 9)
    expect(wadToNumber(poolPrice(600n * USDC, 400n * USDC))).toBeCloseTo(0.4, 9)
  })

  it('follows the closed form when nobody sells: p = (rN + 2y) / (rY + rN + 2y + 2n)', () => {
    const [rY, rN, y, n] = [500n * USDC, 500n * USDC, 120n * USDC, 30n * USDC]
    const p = clearingPrice(rY, rN, y, n, 0n)
    expect(wadToNumber(p)).toBeCloseTo(Number(rN + 2n * y) / Number(rY + rN + 2n * y + 2n * n), 9)
  })

  it('moves up with Yes buying and down with Yes selling', () => {
    const base = clearingPrice(500n * USDC, 500n * USDC, 0n, 0n, 0n)
    expect(clearingPrice(500n * USDC, 500n * USDC, 50n * USDC, 0n, 0n)).toBeGreaterThan(base)
    expect(clearingPrice(500n * USDC, 500n * USDC, 0n, 50n * USDC, 0n)).toBeLessThan(base)
    expect(clearingPrice(500n * USDC, 500n * USDC, 0n, 0n, 50n * USDC)).toBeLessThan(base)
    expect(clearingPrice(500n * USDC, 500n * USDC, 0n, 0n, -50n * USDC)).toBeGreaterThan(base)
  })
})

describe('clear', () => {
  it('takes the fee from buys only, and gives every buyer the same price', () => {
    const r = clear(500n * USDC, 500n * USDC, 100n * USDC, 40n * USDC, 0n, 100n)
    expect(r.ok).toBe(true)
    expect(r.fee).toBe(1_400_000n)
    const price = wadToNumber(r.price)
    // 10 USDC of Yes at the batch price, less the 1% fee.
    expect(Number(scale(10n * USDC, r.buyYesMul)) / 1e6).toBeCloseTo((10 * 0.99) / price, 4)
    expect(Number(scale(10n * USDC, r.buyNoMul)) / 1e6).toBeCloseTo((10 * 0.99) / (1 - price), 4)
    // A seller gets the price itself.
    expect(Number(scale(10n * USDC, r.sellYesMul)) / 1e6).toBeCloseTo(10 * price, 4)
  })

  it('never lets the pool’s product fall', () => {
    const before = 500n * USDC * (500n * USDC)
    const r = clear(500n * USDC, 500n * USDC, 80n * USDC, 10n * USDC, 20n * USDC, 100n)
    expect(r.ok).toBe(true)
    expect(r.reserveYes * r.reserveNo).toBeGreaterThanOrEqual(before)
  })

  it('refuses a batch that would clear outside 0.1% to 99.9%', () => {
    const r = clear(10n * USDC, 10n * USDC, 1_000_000n * USDC, 0n, 0n, 0n)
    expect(r.ok).toBe(false)
    expect(MIN_PRICE).toBe(WAD / 1000n)
    expect(MAX_PRICE).toBe(WAD - WAD / 1000n)
  })
})

describe('estimateFill', () => {
  it('estimates shares for a buy, with the fee shown apart', () => {
    const e = estimateFill('buy', 'yes', 25n * USDC, 0.5, 100)
    expect(e.fee).toBe(250_000n)
    expect(Number(e.receive) / 1e6).toBeCloseTo(49.5, 3)
  })

  it('estimates USDC for a sell, with no fee', () => {
    const e = estimateFill('sell', 'no', 40n * USDC, 0.25, 100)
    expect(e.fee).toBe(0n)
    expect(Number(e.receive) / 1e6).toBeCloseTo(30, 3)
  })
})
