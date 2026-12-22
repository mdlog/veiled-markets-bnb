// The create-market form's rules. They mirror the contract's limits (contracts/src/VeiledMarkets.sol), so the form
// refuses what the chain would refuse, before the wallet is asked for anything.
import type { NewMarketInput } from '@/lib/api'

export const LIMITS = {
  /** Fee on buys, in basis points: at most 2%. */
  maxFeeBps: 200,
  /** A batch lasts 10 seconds to 1 hour. */
  minBatchSeconds: 10,
  maxBatchSeconds: 3600,
  /** The blur is 2^blurBits USDC units. */
  minBlurBits: 20,
  maxBlurBits: 40,
  /** At least 10 USDC of liquidity. */
  minLiquidity: 10_000_000n,
  /** Opening YES price between 5% and 95%. */
  minOpeningPrice: 0.05,
  maxOpeningPrice: 0.95,
  /** The noise fund is 6 × blur: 2 × blur of complete sets and 4 × blur of cash. */
  fundMultiple: 6n,
  /**
   * Not a contract limit, a fact of the feeds: the price at a time can only be proved once the feed has reported again,
   * which takes up to an hour. A deadline sooner than this after the read would make the market INVALID.
   */
  feedWaitSeconds: 2 * 3600,
  /**
   * The sealed court as deployed: a count can be disputed for a day, a second vote then runs as long as the first (at
   * least a day), and each of the two counts gets a day to come back (after a day anyone can end a vote whose count
   * is still missing). The contract refuses a market that would not wait for all of it.
   */
  disputeWindowSeconds: 24 * 3600,
  countGraceSeconds: 86_400,
} as const

/**
 * The earliest deadline the contract accepts for a court market: by then even a disputed count is final. Voting
 * closes, a day for the count, the dispute window, the second vote, a day for its count.
 */
export function courtAnswersBy(votingOpens: number, votingCloses: number): number {
  const second = Math.max(votingCloses - votingOpens, LIMITS.disputeWindowSeconds)
  return votingCloses + LIMITS.disputeWindowSeconds + second + 2 * LIMITS.countGraceSeconds
}

/** The blur of a setting, in USDC units (6 decimals). */
export const blurOf = (blurBits: number): bigint => 1n << BigInt(blurBits)

/** What the creator deposits. All of it comes back when the market ends, changed by what the pool and the fund made or lost. */
export function fundingCost(liquidity: bigint, blurBits: number): { liquidity: bigint; noiseFund: bigint; total: bigint } {
  const noiseFund = LIMITS.fundMultiple * blurOf(blurBits)
  return { liquidity, noiseFund, total: liquidity + noiseFund }
}

/** The blur settings the form offers, with the docs' figures. */
export const BLUR_CHOICES: { bits: number; hint: string }[] = [
  { bits: 24, hint: 'Small test markets' },
  { bits: 26, hint: 'Hourly price rounds' },
  { bits: 28, hint: 'Most markets' },
  { bits: 30, hint: 'Large orders stay hidden' },
]

export const BATCH_CHOICES: { seconds: number; label: string }[] = [
  { seconds: 15, label: '15 s' },
  { seconds: 30, label: '30 s' },
  { seconds: 60, label: '1 min' },
  { seconds: 300, label: '5 min' },
  { seconds: 3600, label: '1 h' },
]

export type FieldErrors = Partial<Record<
  'question' | 'rules' | 'tradingEnds' | 'resolveBy' | 'batchSeconds' | 'feeBps' | 'liquidity' | 'blurBits' | 'openingPrice' | 'feed' | 'strike' | 'resolveTime' | 'votingOpens' | 'votingCloses',
  string
>>

/** Every problem with a draft, by field. Empty when the chain would accept it. `now` in unix seconds. */
export function validateMarket(input: NewMarketInput, now: number): FieldErrors {
  const e: FieldErrors = {}
  if (input.question.trim().length < 10) e.question = 'Write the question out in full, as a question with a Yes or No answer.'
  else if (input.question.length > 200) e.question = 'Keep the question under 200 characters. Details go in the rules.'
  if (input.rules.trim().length < 20) e.rules = 'Say exactly when the answer is YES, and where the answer can be checked.'

  if (!(input.tradingEnds > now)) e.tradingEnds = 'Trading has to end in the future.'
  if (!(input.resolveBy > input.tradingEnds)) e.resolveBy = 'The deadline has to be after trading ends.'

  if (!Number.isInteger(input.batchSeconds) || input.batchSeconds < LIMITS.minBatchSeconds || input.batchSeconds > LIMITS.maxBatchSeconds) {
    e.batchSeconds = 'A batch lasts between 10 seconds and 1 hour.'
  }
  if (!Number.isInteger(input.feeBps) || input.feeBps < 0 || input.feeBps > LIMITS.maxFeeBps) e.feeBps = 'The fee can be between 0% and 2%.'
  if (input.liquidity < LIMITS.minLiquidity) e.liquidity = 'Liquidity has to be at least 10 USDC.'
  if (!Number.isInteger(input.blurBits) || input.blurBits < LIMITS.minBlurBits || input.blurBits > LIMITS.maxBlurBits) {
    e.blurBits = 'The blur setting has to be between 20 and 40.'
  }
  if (!(input.openingPrice >= LIMITS.minOpeningPrice && input.openingPrice <= LIMITS.maxOpeningPrice)) {
    e.openingPrice = 'The opening price has to be between 5% and 95%.'
  }

  const r = input.resolver
  if (r.kind === 'chainlink') {
    if (!/^0x[0-9a-fA-F]{40}$/.test(r.feedAddress)) e.feed = 'Pick a price feed.'
    if (r.strike !== 'now' && !(r.strike > 0)) e.strike = 'Enter the price the feed has to be above, or use the price at creation.'
    if (!(r.resolveTime >= input.tradingEnds)) e.resolveTime = 'The price has to be read when trading ends or later.'
    else if (!(input.resolveBy - r.resolveTime >= LIMITS.feedWaitSeconds)) {
      e.resolveBy = 'Leave at least two hours between reading the price and the deadline: the feed must report once more before the answer can be proved, and that can take up to an hour.'
    }
  } else {
    if (!(r.votingOpens >= input.tradingEnds)) e.votingOpens = 'Voting opens when trading ends or later.'
    if (!(r.votingCloses > r.votingOpens)) e.votingCloses = 'Voting has to close after it opens.'
    else if (!(input.resolveBy >= courtAnswersBy(r.votingOpens, r.votingCloses))) {
      e.resolveBy = 'The deadline has to leave room for a dispute: a day after voting closes to dispute the count, a second vote as long as the first (at least a day), and a day for each of the two counts to come back.'
    }
  }
  return e
}
