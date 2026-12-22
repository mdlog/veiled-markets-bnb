// Creating markets from a script: the demo set and the rolling price rounds.
import { encodeAbiParameters, type Address } from 'viem'
import { chainNow, log, mined, ONE, WAD, type Ctx } from './chain.js'

export interface MarketSpec {
  question: string
  rules: string
  resolver: { kind: 'chainlink'; feed: Address; strike: bigint; resolveTime: number } | { kind: 'court'; opens: number; closes: number }
  tradingEnds: number
  resolveBy: number
  batchSeconds?: number
  feeBps?: number
  liquidity?: bigint
  blurBits?: number
  /** Opening YES price in percent. */
  openingPercent?: number
}

export async function createMarket(ctx: Ctx, spec: MarketSpec): Promise<bigint> {
  const liquidity = spec.liquidity ?? 500n * ONE
  const blurBits = spec.blurBits ?? 24
  const funding = liquidity + 6n * (1n << BigInt(blurBits))
  if ((await ctx.usdc.read.balanceOf([ctx.address])) < funding) {
    await mined(ctx, 'mint test USDC', ctx.usdc.write.mint([ctx.address, funding * 20n]))
  }
  if ((await ctx.usdc.read.allowance([ctx.address, ctx.deployment.markets])) < funding) {
    await mined(ctx, 'approve markets', ctx.usdc.write.approve([ctx.deployment.markets, 2n ** 255n]))
  }
  const resolver = spec.resolver.kind === 'chainlink' ? ctx.deployment.chainlinkResolver : ctx.deployment.court
  const resolverData =
    spec.resolver.kind === 'chainlink'
      ? encodeAbiParameters(
          [{ type: 'address' }, { type: 'int256' }, { type: 'uint64' }],
          [spec.resolver.feed, spec.resolver.strike, BigInt(spec.resolver.resolveTime)],
        )
      : encodeAbiParameters([{ type: 'uint64' }, { type: 'uint64' }], [BigInt(spec.resolver.opens), BigInt(spec.resolver.closes)])
  await mined(
    ctx,
    `create "${spec.question}"`,
    ctx.markets.write.createMarket([
      {
        question: spec.question,
        rules: spec.rules,
        resolver,
        resolverData,
        tradingEnds: BigInt(spec.tradingEnds),
        resolveBy: BigInt(spec.resolveBy),
        batchSeconds: spec.batchSeconds ?? 20,
        feeBps: spec.feeBps ?? 100,
        liquidity,
        blurBits,
        openingPrice: (BigInt(spec.openingPercent ?? 50) * WAD) / 100n,
      },
    ]),
  )
  const id = await ctx.markets.read.marketCount()
  log(`market ${id} created`)
  return id
}

export const FEEDS = (ctx: Ctx) =>
  [
    { symbol: 'BTC', address: ctx.deployment.feedBtc },
    { symbol: 'ETH', address: ctx.deployment.feedEth },
    { symbol: 'BNB', address: ctx.deployment.feedBnb },
  ] as const

export async function feedPrice(ctx: Ctx, feed: Address): Promise<{ raw: bigint; usd: number }> {
  const [, answer] = await ctx.feed(feed).read.latestRoundData()
  return { raw: answer, usd: Number(answer) / 1e8 }
}

export const usd = (n: number) =>
  n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: n < 10 ? 4 : n < 1000 ? 2 : 0 })

export const utc = (t: number) => new Date(t * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'

export { chainNow }
