// Creates the first markets of a deployment: three price questions over days and weeks, and one question for the
// sealed court, each with an evidence pot. Run once after deploying.   NETWORK=bsc-testnet npm run seed
import { chainNow, connect, loadKey, log, ONE } from './chain.js'
import { createMarket, feedPrice, FEEDS, usd, utc } from './markets.js'
import { openPot } from './pots.js'

const ctx = connect(loadKey())
const now = await chainNow(ctx)
const DAY = 86_400
/** 12:00 UTC, `days` days from now. */
const noon = (days: number) => Math.floor((now + days * DAY) / DAY) * DAY + 12 * 3600
/** A round strike near `price` moved by `percent`: 3 significant digits. */
const strikeNear = (price: number, percent: number) => {
  const target = price * (1 + percent / 100)
  const unit = 10 ** (Math.floor(Math.log10(target)) - 2)
  return Math.round(target / unit) * unit
}

const plans = [
  { symbol: 'BNB', days: 9, percent: 3, opening: 40 },
  { symbol: 'BTC', days: 24, percent: 5, opening: 35 },
  { symbol: 'ETH', days: 31, percent: -4, opening: 60 },
] as const

/** A pot on a new market: 5 USDC a forecast, 50 USDC of subsidy, the crowd forecast opened at most once an hour. */
const pot = (market: bigint, cutoff: number) => openPot(ctx, { market, cutoff, epochSeconds: 3600 })

for (const plan of plans) {
  const feed = FEEDS(ctx).find((f) => f.symbol === plan.symbol)!
  const { usd: price } = await feedPrice(ctx, feed.address)
  const strike = strikeNear(price, plan.percent)
  const at = noon(plan.days)
  const id = await createMarket(ctx, {
    question: `Will ${plan.symbol} be above ${usd(strike)} on ${utc(at).slice(0, 10)}?`,
    rules:
      `Resolves YES if the Chainlink ${plan.symbol} / USD feed on BNB Smart Chain testnet (${feed.address}) reports a price ` +
      `strictly above ${usd(strike)} in the round that is its latest at ${utc(at)}, and NO otherwise. The round is checked ` +
      `on chain; nobody votes. The feed is a test network feed and its price can differ from the market price. Orders ` +
      `close one hour before that time. If the feed has not reported again within 3 days after it, the market is ` +
      `INVALID and every share pays out at the last cleared price.`,
    resolver: { kind: 'chainlink', feed: feed.address, strike: BigInt(Math.round(strike * 1e8)), resolveTime: at },
    tradingEnds: at - 3600,
    resolveBy: at + 3 * DAY,
    batchSeconds: 30,
    liquidity: 2000n * ONE,
    blurBits: 26, // about 67 USDC of noise per side and batch
    openingPercent: plan.opening,
  })
  await pot(id, at - 3600)
}

// 2027-01-15 23:59 UTC: the hackathon's submission deadline
const deadline = Date.UTC(2027, 0, 15, 23, 59) / 1000
if (deadline > now + DAY) {
  const id = await createMarket(ctx, {
    question: 'Will more than 100 projects be submitted to the BNB Privacy Hackathon?',
    rules:
      'Resolves YES if the public project gallery of the BNB Privacy Hackathon on HackQuest lists more than 100 submitted ' +
      'projects, across all tracks, when submissions close on 2027-01-15 23:59 UTC. Resolved by the sealed court: anyone ' +
      'may vote from 2027-01-16 00:00 UTC to 2027-01-19 00:00 UTC by posting a 5 USDC bond with an encrypted ballot ' +
      '(YES, NO or INVALID). Only the two counts are opened. For 24 hours after the count anyone may dispute it by ' +
      'posting twice what the voters bonded; a second vote, at a 10 USDC bond, then has the last word. Voters who agree ' +
      'with the last word get their bond back plus an equal share of the other bonds. With fewer than 3 votes or a tie, ' +
      'and no dispute, bonds are returned and the market is INVALID: every share pays out at the last cleared price.',
    resolver: { kind: 'court', opens: deadline + 60, closes: deadline + 60 + 3 * DAY },
    tradingEnds: deadline,
    // three days of voting, a day to dispute, three more for a second vote, and a day for each of the two counts:
    // the court's own bound is deadline + 9 days + 60 seconds
    resolveBy: deadline + 10 * DAY,
    batchSeconds: 30,
    liquidity: 2000n * ONE,
    blurBits: 26,
    openingPercent: 45,
  })
  await pot(id, deadline)
}

log(`seeded; ${await ctx.markets.read.marketCount()} markets exist`)
ctx.sdk.terminate?.()
process.exit(0)
