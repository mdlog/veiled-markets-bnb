import { describe, expect, it } from 'vitest'
import { BATCH_CLEAR_S, BATCH_OPEN_S, batchClock, cipherText, crossesVeil, orderSamples, orderText, scrambled } from './batch-stream'

describe('the hero stream', () => {
  it('makes the same example orders on every visit, from example wallets', () => {
    const a = orderSamples(12, 7)
    expect(orderSamples(12, 7)).toEqual(a)
    for (const o of a) {
      expect(o.wallet).toMatch(/^0x[0-9A-F]{4}…[0-9A-F]{4}$/)
      expect(orderText(o)).toMatch(/^(BUY|SELL) (YES|NO) · \d+ (USDC|shares)$/)
    }
  })

  it('shows a sealed order as four ciphertexts that say nothing about it', () => {
    expect(cipherText(3)).toMatch(/^([0-9a-f]{4} ){3}[0-9a-f]{4}$/)
    expect(cipherText(3)).toBe(cipherText(3))
    expect(cipherText(3)).not.toBe(cipherText(4))
  })

  it('knows the moment an order reaches the veil', () => {
    expect(crossesVeil(80, 92, 20, 100)).toBe(true)
    expect(crossesVeil(70, 80, 20, 100)).toBe(false)
    expect(crossesVeil(92, 104, 20, 100)).toBe(false)
  })

  it('scrambles an order into its ciphertext, left to right', () => {
    const from = 'BUY YES · 25 USDC'
    const to = cipherText(1)
    expect(scrambled(from, to, 0, 0, 1)).toHaveLength(from.length)
    expect(scrambled(from, to, 0, 0, 1)).not.toContain('BUY')
    expect(scrambled(from, to, 1, 9, 1)).toBe(to)
    expect(scrambled(from, to, 0.6, 5, 1).startsWith(to.slice(0, 4))).toBe(true)
  })

  it('runs batches one after another: open, then clearing', () => {
    expect(batchClock(0)).toEqual({ index: 0, phase: 'open', progress: 0 })
    expect(batchClock(BATCH_OPEN_S / 2)).toMatchObject({ index: 0, phase: 'open', progress: 0.5 })
    const clearing = batchClock(BATCH_OPEN_S + BATCH_CLEAR_S / 2)
    expect(clearing).toMatchObject({ index: 0, phase: 'clearing' })
    expect(clearing.progress).toBeCloseTo(0.5, 9)
    expect(batchClock(BATCH_OPEN_S + BATCH_CLEAR_S + 1)).toMatchObject({ index: 1, phase: 'open' })
  })
})
