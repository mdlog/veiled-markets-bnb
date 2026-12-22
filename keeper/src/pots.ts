// Evidence pots: the keeper opens the crowd forecast when three new sealed forecasts have joined, takes a resolved
// market's outcome, fixes the payment rule from the two opened sums (or gives them up after a day, which returns
// every stake), and pays every item. Like the rest of the keeper, every call here is open to any account.
import { keccak256, toHex, type Hex } from 'viem'
import { chainNow, log, mined, ONE, WAD, ZERO_HANDLE, type Ctx } from './chain.js'

const MIN_CROWD = 3
const PAGE = 100
const DECRYPT_TIMEOUT = Number(process.env.DECRYPT_TIMEOUT_SECONDS ?? 120) * 1000
/** How many of the newest pots to look after. */
const LOOKBACK = BigInt(process.env.POT_LOOKBACK ?? 200)
/** Sums that have been decryptable this long without coming back are given up: the pot returns every stake. */
const SCORES_STALE_AFTER = 86_400
/** An item whose reasons were never published is paid this long after its pot was scored. */
const REASONS_GRACE = 30 * 86_400
/** Pots with nothing left to do. */
const finished = new Set<bigint>()

export async function tickPots(ctx: Ctx): Promise<void> {
  const count = await ctx.pots.read.potCount()
  const first = count > LOOKBACK ? count - LOOKBACK + 1n : 1n
  const now = await chainNow(ctx)
  for (let id = count; id >= first; id--) {
    if (finished.has(id)) continue
    try {
      await tickPot(ctx, id, now)
    } catch (e) {
      log(`pot ${id}:`, e instanceof Error ? e.message.split('\n')[0] : e)
    }
  }
}

/** One step per pot per tick: open a forecast, take the outcome, fix the scores, or pay. */
async function tickPot(ctx: Ctx, id: bigint, now: number) {
  const p = await ctx.pots.read.getPot([id])
  if (p.scored) return pay(ctx, id, p.items, p.opener, now >= Number(p.scoredAt) + REASONS_GRACE)
  if (p.scoresSealed) {
    const [up, all] = await ctx.pots.read.scoreHandles([id])
    let opened: Awaited<ReturnType<typeof ctx.sdk.decryption.decryptPublicValues>>
    try {
      opened = await ctx.sdk.decryption.decryptPublicValues([up, all], { timeout: DECRYPT_TIMEOUT })
    } catch (e) {
      // The sums never came back: after a day the pot is ended unscored, so that stakes and subsidy are not stuck.
      if (now < Number(p.scoresSealedAt) + SCORES_STALE_AFTER) throw e
      await mined(ctx, `give up the scores of pot ${id}`, ctx.pots.write.voidStaleScores([id]))
      return
    }
    const v = opened.clearValues as Record<string, bigint>
    await mined(ctx, `fix the scores of pot ${id}`, ctx.pots.write.postScores([id, BigInt(v[up]!), BigInt(v[all]!), opened.decryptionProof as Hex]))
    return
  }
  if ((await ctx.markets.read.getMarket([p.market])).outcome !== 0) {
    await mined(ctx, `take the outcome for pot ${id}`, ctx.pots.write.sealScores([id]))
    return
  }
  if (p.pendingSum !== ZERO_HANDLE) {
    const { clearValues, decryptionProof } = await ctx.sdk.decryption.decryptPublicValues([p.pendingSum], { timeout: DECRYPT_TIMEOUT })
    const sum = BigInt((clearValues as Record<string, bigint>)[p.pendingSum]!)
    await mined(
      ctx,
      `open the crowd forecast of pot ${id} (${p.pendingItems} forecasts, mean ${(Number(sum) / p.pendingItems / 100).toFixed(1)}%)`,
      ctx.pots.write.postForecast([id, sum, decryptionProof as Hex]),
    )
    return
  }
  if (p.items - p.opened >= MIN_CROWD && now >= Number(p.openedAt) + p.epoch) {
    await mined(ctx, `seal the crowd forecast of pot ${id}`, ctx.pots.write.sealForecast([id]))
  }
}

/** Pays every item that can be paid and refunds the opener. An item with reasons waits until they are published,
 *  or until the grace after scoring has passed (`graceOver`). */
async function pay(ctx: Ctx, id: bigint, items: number, opener: `0x${string}`, graceOver: boolean) {
  let waiting = 0
  for (let from = 0; from < items; from += PAGE) {
    const page = await ctx.pots.read.getItems([id, from, PAGE])
    for (const [offset, item] of page.entries()) {
      if (item.claimed) continue
      if (item.reasonsHash !== ZERO_HANDLE && !item.reasonsPublished && !graceOver) {
        waiting += 1
        continue
      }
      await mined(ctx, `pay item ${from + offset} of pot ${id}`, ctx.pots.write.claim([id, from + offset]))
    }
  }
  if ((await ctx.pots.read.fundedBy([id, opener])) > 0n) {
    await mined(ctx, `return the unspent subsidy of pot ${id} to its opener`, ctx.pots.write.refund([id, opener]))
  }
  if (waiting === 0) finished.add(id)
}

// ---- helpers for scripts: opening a pot and sending a sealed forecast ----------------------------------------

async function ensureUsdc(ctx: Ctx, amount: bigint) {
  if ((await ctx.usdc.read.balanceOf([ctx.address])) < amount) {
    await mined(ctx, 'mint test USDC', ctx.usdc.write.mint([ctx.address, amount * 10n]))
  }
  if ((await ctx.usdc.read.allowance([ctx.address, ctx.deployment.pots])) < amount) {
    await mined(ctx, 'approve the pots', ctx.usdc.write.approve([ctx.deployment.pots, 2n ** 255n]))
  }
}

export interface PotSpec {
  market: bigint
  /** USDC, whole units */
  stake?: bigint
  fee?: bigint
  subsidy?: bigint
  cutoff: number
  epochSeconds?: number
  /** What every forecast is scored against, in percent of YES. Default: the market's price now. */
  priorPercent?: number
}

export async function openPot(ctx: Ctx, spec: PotSpec): Promise<bigint> {
  const stake = spec.stake ?? 5n * ONE
  const subsidy = spec.subsidy ?? 50n * ONE
  // The prior is fixed here for the pot's whole life: the contract takes 1% to 99%.
  const price = Number(((await ctx.markets.read.getMarket([spec.market])).price * 10_000n) / WAD)
  const prior = Math.min(9900, Math.max(100, spec.priorPercent === undefined ? price : Math.round(spec.priorPercent * 100)))
  await ensureUsdc(ctx, subsidy)
  await mined(
    ctx,
    `open a pot on market ${spec.market} (prior ${(prior / 100).toFixed(1)}%)`,
    ctx.pots.write.open([spec.market, stake, spec.fee ?? stake / 20n, BigInt(spec.cutoff), spec.epochSeconds ?? 3600, prior, subsidy]),
  )
  return ctx.pots.read.potCount()
}

/** The text an item commits to: its hash goes on chain now, the text after the cutoff. The salt keeps a short
 *  note from being guessed from its hash. */
export function reasonsText(note: string, links: string[] = []): string {
  const salt = toHex(crypto.getRandomValues(new Uint8Array(16)))
  return JSON.stringify({ v: 1, note, links, salt })
}

/** Sends a sealed forecast: `percent` is the probability of YES. Returns the item's index. */
export async function sendForecast(ctx: Ctx, potId: bigint, percent: number, reasons?: string): Promise<number> {
  const p = await ctx.pots.read.getPot([potId])
  await ensureUsdc(ctx, p.stake + p.fee)
  const { encryptedValues, inputProof } = await ctx.sdk.encrypt({
    values: [{ value: BigInt(Math.round(percent * 100)), type: 'euint32' as const }],
    contractAddress: ctx.deployment.pots,
    userAddress: ctx.address,
  })
  const hash = reasons ? keccak256(toHex(reasons)) : ZERO_HANDLE
  await mined(ctx, `sealed forecast in pot ${potId}`, ctx.pots.write.commit([potId, encryptedValues[0] as Hex, inputProof as Hex, hash]))
  return p.items
}
