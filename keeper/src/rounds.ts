// Rolling price rounds: "Will BTC be above its price now, at the top of the next hour?" One round per asset is open at
// a time. Hourly, because the Chainlink feeds on BSC testnet report every 30 seconds to 60 minutes.
import { chainNow, log, type Ctx } from './chain.js'
import { createMarket, feedPrice, FEEDS, usd, utc } from './markets.js'

const MINUTES = Number(process.env.ROUND_MINUTES ?? 60)
/** Orders stop this long before the price is read, so nobody trades on the last ticks. */
const CLOSE_LEAD = Number(process.env.ROUND_CLOSE_LEAD_SECONDS ?? 300)
const openUntil = new Map<string, number>()
/** Also how the keeper tells its rounds from its longer markets on the same feed. */
const ROUND_BATCH_SECONDS = 20

export async function rollPriceRounds(ctx: Ctx) {
  const now = await chainNow(ctx)
  const assets = (process.env.ROUND_ASSETS ?? 'BTC').split(',')
  for (const feed of FEEDS(ctx)) {
    if (!assets.includes(feed.symbol)) continue
    if ((openUntil.get(feed.symbol) ?? 0) > now) continue
    // after a restart: is one of ours still taking orders?
    const [, live] = await ctx.lens.read.live([200n, 50n])
    const running = live.find(
      (v) =>
        v.kind === 1 &&
        v.price.feed.toLowerCase() === feed.address.toLowerCase() &&
        v.market.creator.toLowerCase() === ctx.address.toLowerCase() &&
        v.market.batchSeconds === ROUND_BATCH_SECONDS &&
        Number(v.market.tradingEnds) > now,
    )
    if (running) {
      openUntil.set(feed.symbol, Number(running.market.tradingEnds))
      continue
    }
    const price = await feedPrice(ctx, feed.address)
    // Rounds end on a multiple of the round length, so their times read well.
    const resolveTime = Math.ceil((now + MINUTES * 60 * 0.75) / (MINUTES * 60)) * MINUTES * 60
    try {
      await createMarket(ctx, {
        question: `Will ${feed.symbol} be above ${usd(price.usd)} at ${utc(resolveTime).slice(11)}?`,
        rules:
          `Price round. Resolves YES if the Chainlink ${feed.symbol} / USD feed on BNB Smart Chain testnet reports a price ` +
          `strictly above ${usd(price.usd)} in its latest round at ${utc(resolveTime)}, and NO otherwise. ` +
          `The round is read from the feed contract ${feed.address} and checked on chain; nobody votes. ` +
          `Orders close ${CLOSE_LEAD / 60} minutes before that time. The answer can be submitted once the feed has reported ` +
          `again after that time, which on this test network can take up to an hour. If it has not within 6 hours, ` +
          `the market is INVALID and shares pay out at the last price.`,
        resolver: { kind: 'chainlink', feed: feed.address, strike: price.raw, resolveTime },
        tradingEnds: resolveTime - CLOSE_LEAD,
        resolveBy: resolveTime + 6 * 3600,
        batchSeconds: ROUND_BATCH_SECONDS,
      })
      openUntil.set(feed.symbol, resolveTime - CLOSE_LEAD)
    } catch (e) {
      log(`price round ${feed.symbol}:`, e instanceof Error ? e.message.split('\n')[0] : e)
      openUntil.set(feed.symbol, now + 60)
    }
  }
}
