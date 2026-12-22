// The keeper does the steps anyone may do, so that traders do not have to: seal a batch when it is old enough, fetch
// the three decrypted totals and clear it, fill the orders, settle price questions from Chainlink, count court votes,
// resolve markets (once their last batch has cleared) and pay everybody. It holds no special rights: every call here is open to any account.
import type { Address, Hex } from 'viem'
import { chainNow, log, mined, ZERO_HANDLE, type Ctx } from './chain.js'
import { tickPots } from './pots.js'

const SEALED = 1
const CLEARED = 2
/** A settlement costs up to 4.33M HCU per order (measured with all four amounts used) and a transaction may spend 20M. */
const SETTLE_CHUNK = 4

/** Per-market memory, rebuilt from the chain after a restart. */
interface Memo {
  settledThrough: number
  paid: Set<Address>
}
const memos = new Map<bigint, Memo>()
/** How long to wait for the network to open a batch's totals before moving on to the next market. */
const DECRYPT_TIMEOUT = Number(process.env.DECRYPT_TIMEOUT_SECONDS ?? 120) * 1000
const STALE_AFTER = 86_400
/** How far back to look for finished markets that still have payouts to make. */
const FINISHED_LOOKBACK = BigInt(process.env.FINISHED_LOOKBACK ?? 150)

export async function tick(ctx: Ctx): Promise<void> {
  // markets still running, wherever they are in the list
  const [, live] = await ctx.lens.read.live([5000n, 300n])
  for (const v of live) await guarded(v.id, () => tickMarket(ctx, v.id))
  // finished markets whose traders and creator have not all been paid yet
  const [, recent] = await ctx.lens.read.page([0n, FINISHED_LOOKBACK])
  for (const v of recent) {
    if (v.market.outcome !== 0 && !v.market.creatorPaid) {
      await guarded(v.id, () => finishMarket(ctx, v.id, v.market.batch, memoOf(v.id)))
    }
  }
  // evidence pots: crowd forecasts to open, results to score, items to pay
  await tickPots(ctx)
}

async function guarded(id: bigint, run: () => Promise<void>) {
  try {
    await run()
  } catch (e) {
    log(`market ${id}:`, e instanceof Error ? e.message.split('\n')[0] : e)
  }
}

function memoOf(id: bigint): Memo {
  let memo = memos.get(id)
  if (!memo) memos.set(id, (memo = { settledThrough: 0, paid: new Set<Address>() }))
  return memo
}

async function tickMarket(ctx: Ctx, id: bigint) {
  const memo = memoOf(id)
  const k = await ctx.markets.read.getMarket([id])
  if (k.outcome !== 0) return
  const now = await chainNow(ctx)

  // 1. Clear the batch whose totals are being decrypted (or refund it if they never came).
  if (k.batch > 1) {
    const prev = await ctx.markets.read.getBatch([id, k.batch - 1])
    if (prev.state === SEALED) {
      if (now > Number(prev.sealedAt) + STALE_AFTER) {
        await mined(ctx, `refund stale batch ${k.batch - 1} of market ${id}`, ctx.markets.write.voidStaleBatch([id]))
      } else {
        await clear(ctx, id, k.batch - 1, prev.reveal)
      }
    }
  }

  // 2. Fill the orders of every batch that is final.
  await settleBatches(ctx, id, k.batch - 1, memo)

  // 3. Seal the open batch once it is old enough.
  const open = await ctx.markets.read.getBatch([id, k.batch])
  const ripe = now >= Number(open.openedAt) + k.batchSeconds || now >= Number(k.tradingEnds)
  const previousFinal = k.batch === 1 || (await ctx.markets.read.getBatch([id, k.batch - 1])).state >= CLEARED
  if (open.orders > 0 && ripe && previousFinal) {
    await mined(ctx, `seal batch ${k.batch} of market ${id}`, ctx.markets.write.sealBatch([id]))
  }

  // 4. Resolve.
  await tryResolve(ctx, id, k.resolver, k.questionId, Number(k.resolveBy), now)
}

async function clear(ctx: Ctx, id: bigint, batch: number, reveal: readonly Hex[]) {
  const { clearValues, decryptionProof } = await ctx.sdk.decryption.decryptPublicValues([...reveal], { timeout: DECRYPT_TIMEOUT })
  const v = clearValues as Record<string, bigint | boolean>
  const buyYes = BigInt(v[reveal[0]!] as bigint)
  const buyNo = BigInt(v[reveal[1]!] as bigint)
  const net = BigInt(v[reveal[2]!] as bigint)
  const empty = Boolean(v[reveal[3]!])
  await mined(
    ctx,
    `clear batch ${batch} of market ${id} (buy YES ${buyYes}, buy NO ${buyNo}${empty ? ', noise fund empty' : ''})`,
    ctx.markets.write.clearBatch([id, buyYes, buyNo, net, empty, decryptionProof as Hex]),
  )
}

async function settleBatches(ctx: Ctx, id: bigint, lastFinal: number, memo: Memo) {
  if (memo.settledThrough === 0) memo.settledThrough = Math.max(0, lastFinal - 20)
  for (let b = memo.settledThrough + 1; b <= lastFinal; b++) {
    const batch = await ctx.markets.read.getBatch([id, b])
    if (batch.state < CLEARED) return
    const traders = await ctx.markets.read.tradersOf([id, b])
    const pending: Address[] = []
    for (const t of new Set(traders)) {
      if ((await ctx.markets.read.orderOf([id, t])).batch === b) pending.push(t)
    }
    for (let i = 0; i < pending.length; i += SETTLE_CHUNK) {
      const chunk = pending.slice(i, i + SETTLE_CHUNK)
      await mined(ctx, `settle ${chunk.length} order(s) of batch ${b}, market ${id}`, ctx.markets.write.settle([id, chunk]))
    }
    memo.settledThrough = b
  }
}

async function tryResolve(ctx: Ctx, id: bigint, resolver: Address, question: Hex, resolveBy: number, now: number) {
  const is = (a: Address) => a.toLowerCase() === resolver.toLowerCase()
  if (is(ctx.deployment.chainlinkResolver)) await settleChainlink(ctx, question, now)
  else if (is(ctx.deployment.court)) await countCourt(ctx, question, now)

  const [done] = await ctx.publicClient.readContract({
    address: resolver,
    abi: ctx.chainlink.abi,
    functionName: 'resultOf',
    args: [question],
  })
  if (!done && now <= resolveBy) return
  // A market cannot end while a batch is on its way: orders sent before the end of trading always trade.
  if (await batchPending(ctx, id)) return
  if (done) await mined(ctx, `resolve market ${id}`, ctx.markets.write.resolve([id]))
  else await mined(ctx, `cancel unresolved market ${id}`, ctx.markets.write.cancelUnresolved([id]))
}

/** The open batch holds orders, or the last sealed one still waits for its totals. Steps 1 and 3 of the next ticks
 *  seal and clear them (or refund a batch whose totals never come, after a day). */
async function batchPending(ctx: Ctx, id: bigint): Promise<boolean> {
  const k = await ctx.markets.read.getMarket([id])
  if ((await ctx.markets.read.getBatch([id, k.batch])).orders > 0) return true
  return k.batch > 1 && (await ctx.markets.read.getBatch([id, k.batch - 1])).state === SEALED
}

/** Finds the feed round that was the latest at the question's time and submits it. */
async function settleChainlink(ctx: Ctx, question: Hex, now: number) {
  const [feedAddress, , resolveTime, outcome] = await ctx.chainlink.read.questions([question])
  if (outcome !== 0 || now <= Number(resolveTime)) return
  const feed = ctx.feed(feedAddress)
  let [round, , , updatedAt] = await feed.read.latestRoundData()
  if (Number(updatedAt) <= Number(resolveTime)) return // the round after the time is not there yet
  for (let i = 0; i < 500; i++) {
    const [, , , before] = await feed.read.getRoundData([round - 1n]).catch(() => [0n, 0n, 0n, 0n, 0n] as const)
    if (before === 0n) return // the phase ends here; resolveBy will cancel the market
    round -= 1n
    if (Number(before) <= Number(resolveTime)) {
      await mined(ctx, `settle price question ${BigInt(question)} with round ${round}`, ctx.chainlink.write.settle([question, round]))
      return
    }
  }
}

const BOND_OWED = 1

/** A count that has been decryptable this long without being posted is given up: the vote ends undecided. */
const TALLY_STALE_AFTER = 86_400

async function readQuestion(ctx: Ctx, id: Hex) {
  const q = await ctx.court.read.questions([id])
  return { closes: Number(q[1]), outcome: q[3], tallySealed: q[4], child: q[16], disputeBondTo: q[19], sealedAt: Number(q[20]) }
}

/** Opens and posts the count of one vote once its voting is over. Returns the question as it is afterwards. */
async function countOne(ctx: Ctx, id: Hex, now: number) {
  let q = await readQuestion(ctx, id)
  if (q.outcome !== 0 || now < q.closes) return q
  if (!q.tallySealed) {
    await mined(ctx, `seal the count of question ${BigInt(id)}`, ctx.court.write.sealTally([id]))
    q = await readQuestion(ctx, id)
  }
  if (q.outcome === 0) {
    const [yes, no] = await ctx.court.read.tallyHandles([id])
    let opened: Awaited<ReturnType<typeof ctx.sdk.decryption.decryptPublicValues>>
    try {
      opened = await ctx.sdk.decryption.decryptPublicValues([yes, no], { timeout: DECRYPT_TIMEOUT })
    } catch (e) {
      // The counts never came back: after a day the vote is ended as undecided, so that the bonds are not stuck.
      if (now < q.sealedAt + TALLY_STALE_AFTER) throw e
      await mined(ctx, `give up the count of question ${BigInt(id)}`, ctx.court.write.voidStaleTally([id]))
      return readQuestion(ctx, id)
    }
    const v = opened.clearValues as Record<string, bigint>
    await mined(
      ctx,
      `post the count of question ${BigInt(id)} (YES ${v[yes]}, NO ${v[no]})`,
      ctx.court.write.finalize([id, Number(v[yes]), Number(v[no]), opened.decryptionProof as Hex]),
    )
    q = await readQuestion(ctx, id)
  }
  return q
}

/**
 * Counts a question, and its second vote if the count was disputed. Once the answer is the last word (the dispute
 * window has passed, or the second vote is counted) it pays every voter of both votes (a winner's share or an
 * encrypted zero) and returns a dispute bond that is owed.
 */
async function countCourt(ctx: Ctx, question: Hex, now: number) {
  let q = await countOne(ctx, question, now)
  if (q.outcome === 0) return
  const disputed = q.child !== ZERO_HANDLE
  if (disputed) await countOne(ctx, q.child, now)
  const [final] = await ctx.court.read.resultOf([question])
  if (!final) return
  for (const id of disputed ? [question, q.child] : [question]) {
    for (const voter of await ctx.court.read.votersOf([id])) {
      if (!(await ctx.court.read.hasClaimed([id, voter]))) {
        await mined(ctx, `pay voter ${voter} of question ${BigInt(id)}`, ctx.court.write.claim([id, voter]))
      }
    }
  }
  q = await readQuestion(ctx, question)
  if (q.disputeBondTo === BOND_OWED) {
    await mined(ctx, `return the dispute bond of question ${BigInt(question)}`, ctx.court.write.reclaimDispute([question]))
  }
}

/** After a market ended: pay every trader, then the creator. The creator's payment marks the market as done. */
async function finishMarket(ctx: Ctx, id: bigint, batches: number, memo: Memo) {
  const k = await ctx.markets.read.getMarket([id])
  if (k.creatorPaid) return
  if (ctx.deployment.court.toLowerCase() === k.resolver.toLowerCase()) {
    await countCourt(ctx, k.questionId, await chainNow(ctx))
  }
  const traders = new Set<Address>([k.creator])
  for (let b = 1; b <= batches; b++) for (const t of await ctx.markets.read.tradersOf([id, b])) traders.add(t)
  for (const t of traders) {
    if (memo.paid.has(t)) continue
    const [yes, no] = await ctx.markets.read.positionOf([id, t])
    const order = await ctx.markets.read.orderOf([id, t])
    if (yes !== ZERO_HANDLE || no !== ZERO_HANDLE || order.batch !== 0) {
      await mined(ctx, `redeem market ${id} for ${t}`, ctx.markets.write.redeem([id, t]))
    }
    memo.paid.add(t)
  }
  await mined(ctx, `pay the creator of market ${id}`, ctx.markets.write.payCreator([id]))
}
