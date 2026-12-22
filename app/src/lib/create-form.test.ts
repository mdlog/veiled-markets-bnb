import { describe, expect, it } from 'vitest'
import type { NewMarketInput } from '@/lib/api/types'
import { blurOf, courtAnswersBy, fundingCost, validateMarket } from './create-form'

const NOW = 1_800_000_000
const USDC = 1_000_000n

const draft = (over: Partial<NewMarketInput> = {}): NewMarketInput => ({
  question: 'Will BNB be above $700 on 31 December 2026?',
  rules: 'Resolves YES if the Chainlink BNB / USD feed reports a price above $700 at the time given.',
  tradingEnds: NOW + 86_400,
  resolveBy: NOW + 3 * 86_400,
  batchSeconds: 30,
  feeBps: 100,
  liquidity: 100n * USDC,
  blurBits: 26,
  openingPrice: 0.5,
  resolver: { kind: 'chainlink', feedAddress: '0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526', strike: 700, resolveTime: NOW + 86_400 },
  ...over,
})

describe('validateMarket mirrors the contract’s limits', () => {
  it('accepts a sound draft of either resolver kind', () => {
    expect(validateMarket(draft(), NOW)).toEqual({})
    const court = { kind: 'court', votingOpens: NOW + 86_400, votingCloses: NOW + 2 * 86_400 } as const
    // voting closes on day 2; a day for the count, a day to dispute, a second vote of a day, a day for its count
    expect(courtAnswersBy(court.votingOpens, court.votingCloses)).toBe(NOW + 6 * 86_400)
    expect(validateMarket(draft({ resolveBy: NOW + 6 * 86_400, resolver: court }), NOW)).toEqual({})
    const tooSoon = validateMarket(draft({ resolveBy: NOW + 6 * 86_400 - 1, resolver: court }), NOW).resolveBy
    expect(tooSoon).toContain('a day for each of the two counts')
    // a longer first vote makes the second one as long: three days of voting, then 1 + 1 + 3 + 1 days
    expect(courtAnswersBy(NOW, NOW + 3 * 86_400)).toBe(NOW + 9 * 86_400)
    expect(validateMarket(draft({ resolver: { kind: 'chainlink', feedAddress: '0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526', strike: 'now', resolveTime: NOW + 86_400 } }), NOW)).toEqual({})
  })

  it('caps the fee at 2%', () => {
    expect(validateMarket(draft({ feeBps: 200 }), NOW).feeBps).toBeUndefined()
    expect(validateMarket(draft({ feeBps: 201 }), NOW).feeBps).toBeDefined()
  })

  it('keeps a batch between 10 seconds and 1 hour', () => {
    expect(validateMarket(draft({ batchSeconds: 9 }), NOW).batchSeconds).toBeDefined()
    expect(validateMarket(draft({ batchSeconds: 10 }), NOW).batchSeconds).toBeUndefined()
    expect(validateMarket(draft({ batchSeconds: 3600 }), NOW).batchSeconds).toBeUndefined()
    expect(validateMarket(draft({ batchSeconds: 3601 }), NOW).batchSeconds).toBeDefined()
  })

  it('keeps the opening price between 5% and 95%', () => {
    expect(validateMarket(draft({ openingPrice: 0.04 }), NOW).openingPrice).toBeDefined()
    expect(validateMarket(draft({ openingPrice: 0.05 }), NOW).openingPrice).toBeUndefined()
    expect(validateMarket(draft({ openingPrice: 0.95 }), NOW).openingPrice).toBeUndefined()
    expect(validateMarket(draft({ openingPrice: 0.96 }), NOW).openingPrice).toBeDefined()
  })

  it('asks for at least 10 USDC of liquidity and a blur setting of 20 to 40', () => {
    expect(validateMarket(draft({ liquidity: 10n * USDC - 1n }), NOW).liquidity).toBeDefined()
    expect(validateMarket(draft({ liquidity: 10n * USDC }), NOW).liquidity).toBeUndefined()
    expect(validateMarket(draft({ blurBits: 19 }), NOW).blurBits).toBeDefined()
    expect(validateMarket(draft({ blurBits: 20 }), NOW).blurBits).toBeUndefined()
    expect(validateMarket(draft({ blurBits: 40 }), NOW).blurBits).toBeUndefined()
    expect(validateMarket(draft({ blurBits: 41 }), NOW).blurBits).toBeDefined()
  })

  it('wants the dates in order', () => {
    expect(validateMarket(draft({ tradingEnds: NOW - 1 }), NOW).tradingEnds).toBeDefined()
    expect(validateMarket(draft({ resolveBy: NOW + 86_400 }), NOW).resolveBy).toBeDefined()
    expect(validateMarket(draft({ resolver: { kind: 'court', votingOpens: NOW + 86_400, votingCloses: NOW + 86_400 } }), NOW).votingCloses).toBeDefined()
  })
})

describe('fundingCost', () => {
  it('is the liquidity plus six times the blur', () => {
    expect(blurOf(26)).toBe(67_108_864n)
    expect(fundingCost(100n * USDC, 26)).toEqual({ liquidity: 100n * USDC, noiseFund: 402_653_184n, total: 502_653_184n })
  })
})
