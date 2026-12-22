// A demo trader: small random orders from the keeper's own wallet, so that batches keep clearing while nobody is
// around. It is ordinary order flow with no special rights, and it is disclosed in the README. Off unless
// DEMO_TRADER=1.
import { chainNow, fundWithCusdc, log, ONE, placeOrder, reveal, type Ctx } from './chain.js'

const EVERY = Number(process.env.DEMO_TRADER_SECONDS ?? 1200)
let next = 0
let funded = false

export async function demoTrade(ctx: Ctx) {
  const now = await chainNow(ctx)
  if (now < next) return
  next = now + EVERY
  if (!funded) {
    const [held] = await reveal(ctx, ctx.deployment.token, [await ctx.token.read.confidentialBalanceOf([ctx.address])])
    if (held! < 500n * ONE) await fundWithCusdc(ctx, 5000n * ONE)
    funded = true
  }
  const [, live] = await ctx.lens.read.live([5000n, 100n])
  const open: bigint[] = []
  for (const v of live) {
    if (Number(v.market.tradingEnds) <= now + 60) continue
    // one order at a time: wait while the previous one is still clearing
    const order = await ctx.markets.read.orderOf([v.id, ctx.address])
    if (order.batch === 0) open.push(v.id)
  }
  if (!open.length) return
  const id = open[Math.floor(Math.random() * open.length)]!
  const amount = BigInt(1 + Math.floor(Math.random() * 8)) * ONE
  const yes = Math.random() < 0.5
  try {
    await placeOrder(ctx, id, yes ? [amount, 0n, 0n, 0n] : [0n, amount, 0n, 0n])
  } catch (e) {
    log('demo trader:', e instanceof Error ? e.message.split('\n')[0] : e)
  }
}
