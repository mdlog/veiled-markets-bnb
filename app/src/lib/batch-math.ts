// The public arithmetic of a batch, as contracts/src/BatchMath.sol has it: one clearing price for everybody, the pool's
// new reserves and the multipliers each sealed order is filled with. Used by the in-memory API (to clear its batches
// the way the contract does) and by the order form (to estimate a fill at the current price).
//
// A batch is three opened totals: collateral buying YES (y), collateral buying NO (n), and YES shares sold minus NO
// shares sold (d). With pool reserves rY and rN it clears at the YES price p where
//
//     2·d·p·(1−p) + p·(rY + rN + 2y + 2n) = rN + 2y
//
// Prices are WAD (1e18 = 100%), multipliers are Q32, amounts are 6-decimal token units.

export const WAD = 10n ** 18n
export const BPS = 10_000n
/** A batch that would clear outside 0.1%..99.9% is refunded. */
export const MIN_PRICE = 10n ** 15n
export const MAX_PRICE = WAD - 10n ** 15n
const MIN_RESERVE = 1000n
const U64_MAX = (1n << 64n) - 1n

export interface ClearResult {
  ok: boolean
  /** YES price, WAD. */
  price: bigint
  reserveYes: bigint
  reserveNo: bigint
  /** YES / NO shares per unit of collateral, Q32, fee taken. */
  buyYesMul: bigint
  buyNoMul: bigint
  /** Collateral per YES / NO share, Q32. */
  sellYesMul: bigint
  sellNoMul: bigint
  /** Collateral taken from the buys. */
  fee: bigint
}

const ceilDivU = (a: bigint, b: bigint) => (a === 0n ? 0n : (a - 1n) / b + 1n)

function floorDiv(a: bigint, b: bigint): bigint {
  let c = a / b
  if (a % b !== 0n && a < 0n !== b < 0n) c -= 1n
  return c
}

function ceilDiv(a: bigint, b: bigint): bigint {
  let c = a / b
  if (a % b !== 0n && a < 0n === b < 0n) c += 1n
  return c
}

/** The largest p (WAD) at which the left side of the equation above does not exceed the right; found by bisection. */
export function clearingPrice(rY: bigint, rN: bigint, y: bigint, n: bigint, d: bigint): bigint {
  const k = rY + rN + 2n * y + 2n * n
  const target = (rN + 2n * y) * WAD * WAD
  let lo = 0n
  let hi = WAD
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n
    const f = 2n * d * mid * (WAD - mid) + mid * k * WAD - target
    if (f > 0n) hi = mid
    else lo = mid
  }
  return lo
}

/** Collateral per YES share and per NO share at YES price `p` (WAD), Q32 rounded down. */
export function payoutMultipliers(p: bigint): { yesMul: bigint; noMul: bigint } {
  return { yesMul: (p << 32n) / WAD, noMul: ((WAD - p) << 32n) / WAD }
}

/** Shares per unit of collateral for a buy at price `p` (WAD) with the fee taken, Q32. */
export function buyMultiplier(p: bigint, feeBps: bigint): bigint {
  return (((BPS - feeBps) << 32n) * WAD) / (BPS * p)
}

/** Clears a batch. `ok` is false when it has to be refunded instead. */
export function clear(rY: bigint, rN: bigint, buyYes: bigint, buyNo: bigint, netSell: bigint, feeBps: bigint): ClearResult {
  const y = buyYes - (buyYes * feeBps) / BPS
  const n = buyNo - (buyNo * feeBps) / BPS
  const fee = buyYes - y + (buyNo - n)
  const failed: ClearResult = { ok: false, price: 0n, reserveYes: rY, reserveNo: rN, buyYesMul: 0n, buyNoMul: 0n, sellYesMul: 0n, sellNoMul: 0n, fee }

  const p = clearingPrice(rY, rN, y, n, netSell)
  if (p < MIN_PRICE || p > MAX_PRICE) return failed
  const q = WAD - p

  // Complete sets minted by the batch are y + n − p·sellYes − q·sellNo; buyers take y/p YES and n/q NO.
  const newYes = rY + y + n - ceilDivU(y * WAD, p) + floorDiv(q * netSell, WAD)
  const newNo = rN + y + n - ceilDivU(n * WAD, q) - ceilDiv(p * netSell, WAD)
  if (newYes < MIN_RESERVE || newNo < MIN_RESERVE) return failed
  if (newYes > U64_MAX || newNo > U64_MAX) return failed

  const { yesMul, noMul } = payoutMultipliers(p)
  return {
    ok: true,
    price: p,
    reserveYes: newYes,
    reserveNo: newNo,
    buyYesMul: buyMultiplier(p, feeBps),
    buyNoMul: buyMultiplier(q, feeBps),
    sellYesMul: yesMul,
    sellNoMul: noMul,
    fee,
  }
}

/** The pool's YES price, WAD. */
export function poolPrice(rY: bigint, rN: bigint): bigint {
  return (rN * WAD) / (rY + rN)
}

/** An encrypted amount times a public Q32 multiplier, as the contract scales fills. */
export const scale = (amount: bigint, mul: bigint): bigint => (amount * mul) >> 32n

export const wadToNumber = (wad: bigint): number => Number(wad) / 1e18
export const numberToWad = (price: number): bigint => BigInt(Math.round(price * 1e9)) * 10n ** 9n

// ---- estimates for the order form ---------------------------------------------------------------------------------

export interface FillEstimate {
  /** What the order would receive at `price`: shares for a buy, USDC for a sell. */
  receive: bigint
  /** The fee taken from a buy, in USDC. Sells pay no fee. */
  fee: bigint
}

/**
 * What an order would get if its batch cleared at `price` (0..1), the market's last price. The real fill uses the
 * batch's own price, which is not known until the batch clears.
 */
export function estimateFill(kind: 'buy' | 'sell', side: 'yes' | 'no', amount: bigint, price: number, feeBps: number): FillEstimate {
  const p = numberToWad(Math.min(0.999, Math.max(0.001, price)))
  const sidePrice = side === 'yes' ? p : WAD - p
  if (kind === 'buy') {
    const fee = (amount * BigInt(feeBps)) / BPS
    return { receive: scale(amount, buyMultiplier(sidePrice, BigInt(feeBps))), fee }
  }
  return { receive: scale(amount, (sidePrice << 32n) / WAD), fee: 0n }
}
