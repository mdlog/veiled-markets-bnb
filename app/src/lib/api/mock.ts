// The in-memory implementation of the Api: sample markets on a pretend chain, for design work, demos and tests.
// Nothing here talks to a network. What it keeps faithful to the contracts (contracts/src):
//
//   - an order is four amounts; a batch opens with its first order, seals after `batchSeconds`, and only one batch of
//     a market can be waiting for its totals at a time;
//   - when a batch seals, the noise fund adds its random order (two random buys below the blur, a random part of its
//     shares sold), and the totals that are opened include it;
//   - a sealed batch clears with the arithmetic of BatchMath.sol (lib/batch-math.ts): one price, new reserves, the
//     multipliers every order is filled with; outside 0.1%..99.9% it is refunded instead;
//   - an order asking for more than the wallet holds is recorded as zero, as an encrypted transfer does;
//   - every change to an encrypted value gives it a new handle.
//
// What it makes up: the markets, the other traders, the price feeds, the timing of wallets and decryption.
import { useMemo, useSyncExternalStore } from 'react'
import { clear, numberToWad, payoutMultipliers, scale, wadToNumber, type ClearResult } from '../batch-math'
import { DEMO_SHARED_MARKET, DEMO_SHARER, DEMO_WALLET } from './demo'
import { ActionError, NO_HANDLE } from './types'
import type {
  Address, Api, Balances, Batch, Feed, Handle, Hex, Market, NewMarketInput, OnStep, OrderInput, Position, Read,
  Resolver, Sealed, Step, VoidReason, Wallet,
} from './types'

// ---- options and test controls --------------------------------------------------------------------------------------

export interface MockOptions {
  /** Seed of the sample data and of everything random afterwards. */
  seed?: number
  /** false: reads are ready at once and actions take no time. For tests. */
  delays?: boolean
  /** false: no other traders place orders or vote after the start. For tests. */
  bots?: boolean
  /** Start with the demo wallet connected. Default: what the last visit left (localStorage). */
  connected?: boolean
  /** false: the once-a-second clock is not started by the first subscriber; call `mock.tick()` yourself. */
  clock?: boolean
}

/** What a test (or a developer in the console, as `window.__veiledMock`) can do to the pretend chain. */
export interface MockControls {
  /** One step of the chain's clock at the current time: other traders, sealing, clearing, settling, resolving. */
  tick(): void
  /** Turn the keeper of one market on or off. Off, its batches wait for somebody to run the steps by hand. */
  setKeeper(marketId: number, on: boolean): void
  /** Put the connected wallet on the right or the wrong network. */
  setChain(right: boolean): void
  /** The plain value behind a handle: what decrypting it would give. */
  peek(handle: Handle): bigint | undefined
  /** The wallet's plain cUSDC balance. */
  cusdc(): bigint
  /** How many once-a-second clocks are running (0 or 1). */
  running(): boolean
}

export type MockApi = Api & { mock: MockControls }

// ---- constants ------------------------------------------------------------------------------------------------------

const DAY = 86_400
const HOUR = 3_600
const USDC = 1_000_000n
const WALLET_KEY = 'veiled-mock-wallet'

/** The contract's limits (VeiledMarkets.sol); createMarket refuses what the contract would. */
const LIMITS = {
  maxFeeBps: 200,
  minBatchSeconds: 10,
  maxBatchSeconds: HOUR,
  minBlurBits: 20,
  maxBlurBits: 40,
  minLiquidity: 10n * USDC,
  minOpening: 0.05,
  maxOpening: 0.95,
  /** The noise fund starts with 2 × blur complete sets and 4 × blur cash. */
  fundSets: 2n,
  fundCash: 4n,
} as const

const ADDRESSES = {
  markets: '0x5E11ed0A2c4f0d1Bd9A7c3E6f8B2D4a6C8e0F1a3',
  token: '0xC05dC0FfEe5a1edC0FfEeBadC0dE5a1edC0FfEe01',
  usdc: '0x64544969ed7EBf5f083679233325356EbE738930',
  chainlinkResolver: '0xC4a1171Ae5017e7Ea5b2A6C0dE9F1b3D5c7E9a1B',
  court: '0x5Ea1edC0a27b1dE0F3a5C7e9B1d3F5a7C9e1B3d5',
} as const satisfies Api['addresses']

const COURT = { bond: 5n * USDC, quorum: 3 }

const usdc = (n: number): bigint => BigInt(Math.round(n * 1e6))
const nowS = () => Math.floor(Date.now() / 1000)
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

// ---- internal state -------------------------------------------------------------------------------------------------

interface Amounts {
  buyYes: bigint
  buyNo: bigint
  sellYes: bigint
  sellNo: bigint
}
const ZERO: Amounts = { buyYes: 0n, buyNo: 0n, sellYes: 0n, sellNo: 0n }
const sum = (a: Amounts, b: Amounts): Amounts => ({
  buyYes: a.buyYes + b.buyYes,
  buyNo: a.buyNo + b.buyNo,
  sellYes: a.sellYes + b.sellYes,
  sellNo: a.sellNo + b.sellNo,
})

interface MyOrder extends Amounts {
  batch: number
  handles: { buyYes: Handle; buyNo: Handle; sellYes: Handle; sellNo: Handle }
}

type Choice = 1 | 2 | 3 // 1 = YES, 2 = NO, anything else = INVALID

interface MarketState {
  market: Market
  blurBits: number
  /** Every batch that has been sealed, oldest first. The market's sealedBatch is the last of them while it waits. */
  batches: Batch[]
  /** Multipliers of the cleared batches that still have an order of the wallet to fill. */
  results: Map<number, ClearResult>
  /** Other traders' orders in the open batch. Secret on chain; here they are plain numbers nobody can read. */
  open: Map<Address, Amounts>
  /** The sealed batch's orders (the wallet's own is in `me.order`) and the noise fund's order. */
  sealed?: { others: Amounts; noise: Amounts; fundEmpty: boolean; decryptSeconds: number }
  fund: { cash: bigint; yes: bigint; no: bigint }
  me: { yes: bigint; no: bigint; yesHandle: Handle; noHandle: Handle; order?: MyOrder }
  /** Whether somebody runs this market's steps (seal, clear, settle, resolve) without being asked. */
  keeper: boolean
  /** Other traders' orders per batch, on average. */
  activity: number
  /** Where the other traders think the YES price belongs. A function for the price rounds, which follow their feed. */
  target: () => number
  settleAt: number
  /** Price rounds reopen with a fresh strike when they resolve. */
  round?: { feed: Address; minutes: number }
  court?: { ballots: Map<Address, Choice>; my?: { choice: Choice; handle: Handle; claimed: boolean }; share: bigint }
  /** Other wallets' shares in this market that were shared with the connected wallet. */
  shared: Map<string, { yes: bigint; no: bigint }>
}

// ---- the factory ----------------------------------------------------------------------------------------------------

export function createMockApi(options: MockOptions = {}): MockApi {
  const opts = { seed: 20270115, delays: true, bots: true, clock: true, ...options }

  // A small seeded generator (mulberry32): the same sample data on every load.
  let seedState = opts.seed >>> 0
  const rng = () => {
    seedState = (seedState + 0x6d2b79f5) >>> 0
    let t = seedState
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const hex = (bytes: number): Hex => {
    let out = '0x'
    for (let i = 0; i < bytes; i++) out += Math.floor(rng() * 256).toString(16).padStart(2, '0')
    return out as Hex
  }
  /** A random amount below `max`, as FHE.randEuint64(max) gives. */
  const randBelow = (max: bigint): bigint => (max <= 0n ? 0n : BigInt(Math.floor(rng() * Number(max))))

  const traders: Address[] = Array.from({ length: 44 }, () => hex(20) as Address)
  const t0 = nowS()

  // ---- store ----

  let version = 0
  let ready = !opts.delays
  const listeners = new Set<() => void>()
  let clock: ReturnType<typeof setInterval> | null = null

  const emit = () => {
    version++
    listeners.forEach((l) => l())
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    if (!ready && opts.delays && listeners.size === 1) {
      // The first read takes a moment, as a first read from an RPC node does, so loading states can be seen.
      setTimeout(() => {
        ready = true
        emit()
      }, 450)
    }
    if (opts.clock && !clock) clock = setInterval(tick, 1000)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0 && clock) {
        clearInterval(clock)
        clock = null
      }
    }
  }
  const useVersion = () => useSyncExternalStore(subscribe, () => version, () => version)

  // ---- sealed values ----

  /** What each handle decrypts to, for the wallets allowed to read it. */
  const secrets = new Map<Handle, bigint>()
  /** What the connected wallet has decrypted in this session. */
  const revealed = new Map<Handle, bigint>()
  let permitSigned = false

  const seal = (value: bigint): Handle => {
    const handle = hex(32)
    secrets.set(handle, value)
    return handle
  }
  const sealedView = (handle: Handle): Sealed => ({ handle, value: revealed.get(handle) })

  // ---- wallet ----

  const storage = (() => {
    try {
      return typeof localStorage === 'undefined' ? null : localStorage
    } catch {
      return null
    }
  })()
  const wallet = {
    connected: opts.connected ?? storage?.getItem(WALLET_KEY) === '1',
    rightChain: true,
  }
  const account = {
    bnb: 420_000_000_000_000_000n, // 0.42 BNB
    usdc: 250n * USDC,
    cusdc: 180n * USDC,
    cusdcHandle: NO_HANDLE as Handle,
    // The demo wallet starts without the approval, so the one-time step can be seen. (An operator approval on a
    // confidential token carries an end date, so a wallet with old positions and no live approval is a real state.)
    operatorApproved: false,
  }
  account.cusdcHandle = seal(account.cusdc)

  const setCusdc = (value: bigint) => {
    account.cusdc = value
    account.cusdcHandle = seal(value)
  }
  const setShares = (s: MarketState, yes: bigint, no: bigint) => {
    if (yes !== s.me.yes || s.me.yesHandle === NO_HANDLE) s.me.yesHandle = seal(yes)
    if (no !== s.me.no || s.me.noHandle === NO_HANDLE) s.me.noHandle = seal(no)
    s.me.yes = yes
    s.me.no = no
  }

  /** Runs `fn` after `ms`, or at once when the mock is asked not to take time. */
  const later = (ms: number, fn: () => void) => {
    if (opts.delays) setTimeout(fn, ms)
    else fn()
  }
  const connect = () => {
    if (wallet.connected) return
    later(600, () => {
      wallet.connected = true
      wallet.rightChain = true
      try {
        storage?.setItem(WALLET_KEY, '1')
      } catch {
        /* private mode */
      }
      emit()
    })
  }
  const disconnect = () => {
    wallet.connected = false
    permitSigned = false
    revealed.clear()
    try {
      storage?.removeItem(WALLET_KEY)
    } catch {
      /* private mode */
    }
    emit()
  }
  const switchChain = () => {
    later(700, () => {
      wallet.rightChain = true
      emit()
    })
  }

  // ---- feeds ----

  const feeds: Feed[] = [
    { address: '0x5741306c21795FdCBb9b265Ea0255F499DFe515C', name: 'BTC / USD', price: 97_412.5, updatedAt: t0 - 21 },
    { address: '0x143db3CEEfbdfe5631aDD3E50f7614B6ba708BA7', name: 'ETH / USD', price: 3_418.2, updatedAt: t0 - 34 },
    { address: '0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526', name: 'BNB / USD', price: 688.4, updatedAt: t0 - 12 },
    { address: '0x1B329402Cb1825C6F30A0d92aB9E2862BE47333f', name: 'LINK / USD', price: 23.14, updatedAt: t0 - 47 },
  ]
  const feedByAddress = (address: Address) => feeds.find((f) => f.address.toLowerCase() === address.toLowerCase())

  // ---- markets ----

  const states = new Map<number, MarketState>()
  let nextId = 1

  /** Stands in for keccak256 of the rules. Not a real keccak: the chain implementation gives the real one. */
  const fakeHash = (text: string): Hex => {
    let h1 = 0x811c9dc5
    let h2 = 0x01000193
    let out = '0x'
    for (let round = 0; round < 8; round++) {
      for (let i = 0; i < text.length; i++) {
        h1 = Math.imul(h1 ^ text.charCodeAt(i), 0x01000193) >>> 0
        h2 = Math.imul(h2 + text.charCodeAt(i) + round, 0x85ebca6b) >>> 0
      }
      out += ((h1 ^ h2) >>> 0).toString(16).padStart(8, '0')
    }
    return out as Hex
  }

  const emptyBatch = (id: number): Batch => ({ id, state: 'open', traders: 0, openedAt: 0, sealedAt: 0, clearedAt: 0 })

  interface NewMarket {
    question: string
    rules: string
    creator: Address
    resolver: Resolver
    createdAt: number
    tradingEnds: number
    resolveBy: number
    batchSeconds: number
    feeBps: number
    blurBits: number
    liquidity: bigint
    openingPrice: number
    activity: number
    target: number | (() => number)
  }

  /** Opens a market the way createMarket does: reserves at the opening price, a funded noise fund. */
  function open(n: NewMarket): MarketState {
    const blur = 1n << BigInt(n.blurBits)
    const p = numberToWad(n.openingPrice)
    const q = 10n ** 18n - p
    const reserveYes = n.openingPrice >= 0.5 ? (n.liquidity * q) / p : n.liquidity
    const reserveNo = n.openingPrice >= 0.5 ? n.liquidity : (n.liquidity * p) / q
    const id = nextId++
    const target = n.target
    const s: MarketState = {
      market: {
        id,
        question: n.question,
        rules: n.rules,
        rulesHash: fakeHash(n.rules),
        creator: n.creator,
        resolver: n.resolver,
        createdAt: n.createdAt,
        tradingEnds: n.tradingEnds,
        resolveBy: n.resolveBy,
        batchSeconds: n.batchSeconds,
        feeBps: n.feeBps,
        blur,
        liquidity: n.liquidity,
        price: n.openingPrice,
        reserveYes,
        reserveNo,
        outcome: 'open',
        openBatch: emptyBatch(1),
        sealedBatch: undefined,
        volume: 0n,
        clearedBatches: 0,
      },
      blurBits: n.blurBits,
      batches: [],
      results: new Map(),
      open: new Map(),
      fund: { cash: LIMITS.fundCash * blur, yes: LIMITS.fundSets * blur, no: LIMITS.fundSets * blur },
      me: { yes: 0n, no: 0n, yesHandle: NO_HANDLE, noHandle: NO_HANDLE },
      keeper: true,
      activity: n.activity,
      target: typeof target === 'function' ? target : () => target,
      settleAt: 0,
      shared: new Map(),
    }
    if (n.resolver.kind === 'court') s.court = { ballots: new Map(), share: 0n }
    states.set(id, s)
    return s
  }

  const state = (id: number): MarketState => {
    const s = states.get(id)
    if (!s) throw new ActionError('This market does not exist.')
    return s
  }

  // ---- the chain's steps ----

  /** Another trader's order: mostly buys, sized against the blur, leaning toward where they think the price belongs. */
  function otherOrder(s: MarketState): Amounts {
    const m = s.market
    const gap = s.target() - m.price
    if (Math.abs(gap) > 0.02 && rng() < 0.55) {
      // Somebody who trades the gap: the further the price is from where they think it belongs, the more they buy.
      const size = BigInt(Math.max(1_000_000, Math.floor(Math.abs(gap) * Number(m.liquidity) * (0.7 + rng() * 0.8))))
      return gap > 0 ? { ...ZERO, buyYes: size } : { ...ZERO, buyNo: size }
    }
    const size = BigInt(Math.max(1_000_000, Math.floor(Number(m.blur) * (0.02 + rng() ** 2 * 0.42))))
    const wantsYes = rng() < clamp(0.5 + gap * 3.2, 0.06, 0.94)
    if (rng() < 0.84) return wantsYes ? { ...ZERO, buyYes: size } : { ...ZERO, buyNo: size }
    const shares = size / 2n
    return wantsYes ? { ...ZERO, sellNo: shares } : { ...ZERO, sellYes: shares }
  }

  function addOtherOrder(s: MarketState, at: number) {
    const b = s.market.openBatch
    if (s.open.size >= 9) return
    const who = traders[Math.floor(rng() * traders.length)]
    const had = s.open.get(who)
    s.open.set(who, sum(had ?? ZERO, otherOrder(s)))
    if (!had) b.traders++
    if (b.openedAt === 0) b.openedAt = at
  }

  /** The noise fund's order for a batch, as VeiledMarkets._noiseOrder makes it. */
  function noiseOrder(s: MarketState): { noise: Amounts; fundEmpty: boolean } {
    const half = 1n << BigInt(s.blurBits - 1)
    let buyYes = randBelow(half) + randBelow(half)
    let buyNo = randBelow(half) + randBelow(half)
    const fundEmpty = buyYes + buyNo > s.fund.cash
    if (fundEmpty) {
      buyYes = 0n
      buyNo = 0n
    } else {
      s.fund.cash -= buyYes + buyNo
    }
    const part = () => BigInt(Math.floor(rng() * 128) + Math.floor(rng() * 128))
    const sellYes = (s.fund.yes * part()) >> 8n
    const sellNo = (s.fund.no * part()) >> 8n
    s.fund.yes -= sellYes
    s.fund.no -= sellNo
    return { noise: { buyYes, buyNo, sellYes, sellNo }, fundEmpty }
  }

  const canSeal = (s: MarketState, at: number) => {
    const m = s.market
    const b = m.openBatch
    return m.outcome === 'open' && !m.sealedBatch && b.traders > 0 && (at - b.openedAt >= m.batchSeconds || at >= m.tradingEnds)
  }

  /** Closes the open batch: its totals (with the noise order) go off to be decrypted, and the next batch opens. */
  function sealOpen(s: MarketState, at: number) {
    const m = s.market
    const b = m.openBatch
    let others = ZERO
    s.open.forEach((o) => (others = sum(others, o)))
    b.state = 'sealed'
    b.sealedAt = at
    s.sealed = { others, ...noiseOrder(s), decryptSeconds: 5 + Math.floor(rng() * 4) }
    s.open = new Map()
    s.batches.push(b)
    m.sealedBatch = b
    m.openBatch = emptyBatch(b.id + 1)
  }

  function voidBatch(s: MarketState, b: Batch, reason: VoidReason, at: number) {
    const noise = b === s.market.sealedBatch ? s.sealed?.noise : undefined
    if (noise) {
      // The noise fund's order is refunded like any other.
      s.fund.cash += noise.buyYes + noise.buyNo
      s.fund.yes += noise.sellYes
      s.fund.no += noise.sellNo
    }
    b.state = 'voided'
    b.voidReason = reason
    b.clearedAt = at
    if (b === s.market.sealedBatch) {
      s.market.sealedBatch = undefined
      s.sealed = undefined
    }
    s.settleAt = at + 2
  }

  /** Clears the sealed batch with its opened totals, or refunds it. */
  function clearSealed(s: MarketState, at: number) {
    const m = s.market
    const b = m.sealedBatch
    const sealedOrders = s.sealed
    if (!b || !sealedOrders) return
    if (sealedOrders.fundEmpty) return voidBatch(s, b, 'noise-fund-empty', at)

    const mine = s.me.order && s.me.order.batch === b.id ? s.me.order : ZERO
    const total = sum(sum(sealedOrders.others, sealedOrders.noise), mine)
    const netSell = total.sellYes - total.sellNo
    const r = clear(m.reserveYes, m.reserveNo, total.buyYes, total.buyNo, netSell, BigInt(m.feeBps))
    if (!r.ok) return voidBatch(s, b, 'price-out-of-range', at)

    b.state = 'cleared'
    b.clearedAt = at
    b.price = wadToNumber(r.price)
    b.buyYes = total.buyYes
    b.buyNo = total.buyNo
    b.netSell = netSell
    s.results.set(b.id, r)

    m.price = b.price
    m.reserveYes = r.reserveYes
    m.reserveNo = r.reserveNo
    m.volume += total.buyYes + total.buyNo
    m.clearedBatches++

    // The noise fund is filled like any trader, and the fee on buys goes to its cash.
    const n = sealedOrders.noise
    s.fund.yes += scale(n.buyYes, r.buyYesMul)
    s.fund.no += scale(n.buyNo, r.buyNoMul)
    s.fund.cash += scale(n.sellYes, r.sellYesMul) + scale(n.sellNo, r.sellNoMul) + r.fee

    m.sealedBatch = undefined
    s.sealed = undefined
    s.settleAt = at + 2
  }

  /** Fills the wallet's order from a cleared batch, or refunds it from a voided one. False while it has to wait. */
  function settleMine(s: MarketState): boolean {
    const o = s.me.order
    if (!o) return false
    const b = s.batches.find((x) => x.id === o.batch)
    if (!b || b.state === 'sealed') return false
    let { yes, no } = s.me
    let cash: bigint
    if (b.state === 'cleared') {
      const r = s.results.get(b.id)
      if (!r) return false
      yes += scale(o.buyYes, r.buyYesMul)
      no += scale(o.buyNo, r.buyNoMul)
      cash = scale(o.sellYes, r.sellYesMul) + scale(o.sellNo, r.sellNoMul)
      s.results.delete(b.id)
    } else {
      yes += o.sellYes
      no += o.sellNo
      cash = o.buyYes + o.buyNo
    }
    setShares(s, yes, no)
    setCusdc(account.cusdc + cash)
    s.me.order = undefined
    return true
  }

  /** Ends the market. Batches that have not cleared are refunded, so every order can be settled. */
  function finish(s: MarketState, outcome: 'yes' | 'no' | 'invalid', at: number) {
    const m = s.market
    if (m.sealedBatch) voidBatch(s, m.sealedBatch, 'market-ended', at)
    if (m.openBatch.traders > 0) {
      const b = m.openBatch
      b.state = 'voided'
      b.voidReason = 'market-ended'
      b.sealedAt = at
      b.clearedAt = at
      s.batches.push(b)
      s.open = new Map()
      m.openBatch = emptyBatch(b.id + 1)
    }
    m.outcome = outcome
    s.settleAt = at
  }

  const canResolve = (s: MarketState, at: number): boolean => {
    const r = s.market.resolver
    if (s.market.outcome !== 'open') return false
    return r.kind === 'chainlink' ? at >= r.resolveTime : at >= r.votingCloses
  }

  /** Reads the resolver's answer and ends the market with it. */
  function resolveNow(s: MarketState, at: number) {
    const m = s.market
    const r = m.resolver
    if (r.kind === 'chainlink') {
      const answer = feedByAddress(r.feedAddress)?.price ?? r.strike
      m.resolver = { ...r, answer }
      finish(s, answer > r.strike ? 'yes' : 'no', at)
      if (s.round) openRound(s.round.feed, s.round.minutes, at)
      return
    }
    const c = s.court
    if (!c) return
    const tally = { yes: 0, no: 0, invalid: 0 }
    c.ballots.forEach((c) => (c === 1 ? tally.yes++ : c === 2 ? tally.no++ : tally.invalid++))
    const votes = tally.yes + tally.no + tally.invalid
    const top = Math.max(tally.yes, tally.no, tally.invalid)
    const tied = [tally.yes, tally.no, tally.invalid].filter((v) => v === top).length > 1
    const refunded = votes < r.quorum || tied
    const outcome = refunded ? 'invalid' : top === tally.yes ? 'yes' : top === tally.no ? 'no' : 'invalid'
    // Those who voted with the result share the bonds and the reward.
    c.share = refunded ? 0n : (r.bond * BigInt(votes) + r.reward) / BigInt(top)
    m.resolver = { ...r, voters: votes, tally: { ...tally, refunded } }
    finish(s, outcome, at)
  }

  // ---- the clock ----

  function stepMarket(s: MarketState, at: number): boolean {
    const m = s.market
    let changed = false

    if (m.outcome === 'open' && opts.bots) {
      if (at < m.tradingEnds && s.activity > 0 && rng() < s.activity / m.batchSeconds) {
        addOtherOrder(s, at)
        changed = true
      }
      const r = m.resolver
      if (s.court && r.kind === 'court' && at >= r.votingOpens && at < r.votingCloses && s.court.ballots.size < 7) {
        if (rng() < 0.012) {
          const who = traders.find((t) => !s.court?.ballots.has(t))
          if (who) {
            s.court.ballots.set(who, rng() < m.price ? 1 : 2)
            m.resolver = { ...r, voters: s.court.ballots.size }
            changed = true
          }
        }
      }
    }

    if (!s.keeper) return changed

    if (m.outcome === 'open') {
      if (m.sealedBatch && s.sealed && at >= m.sealedBatch.sealedAt + s.sealed.decryptSeconds) {
        clearSealed(s, at)
        changed = true
      }
      if (canSeal(s, at)) {
        sealOpen(s, at)
        changed = true
      }
      if (!m.sealedBatch && m.openBatch.traders === 0 && canResolve(s, at)) {
        resolveNow(s, at)
        changed = true
      }
    }
    if (s.me.order && at >= s.settleAt && settleMine(s)) changed = true
    return changed
  }

  function tick() {
    const at = nowS()
    let changed = false
    if (opts.bots) {
      for (const f of feeds) {
        if (rng() < 0.3) {
          f.price = f.price * (1 + (rng() - 0.5) * 0.0011)
          f.updatedAt = at
          changed = true
        }
      }
    }
    states.forEach((s) => {
      if (stepMarket(s, at)) changed = true
    })
    if (changed) emit()
  }

  // ---- sample data ----

  const usd = (n: number, digits = 0) =>
    n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  const utc = (unix: number) =>
    `${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' }).format(new Date(unix * 1000))} UTC`
  const utcDay = (unix: number) =>
    new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(unix * 1000))
  const utcClock = (unix: number) =>
    `${new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' }).format(new Date(unix * 1000))} UTC`
  /** 12:00 UTC on the day `days` from the start. */
  const noon = (days: number) => Math.floor((t0 + days * DAY) / DAY) * DAY + 12 * HOUR

  const chainlink = (feed: Feed, strike: number, resolveTime: number, answer?: number): Resolver => ({
    kind: 'chainlink',
    address: ADDRESSES.chainlinkResolver,
    questionId: hex(32),
    feed: feed.name,
    feedAddress: feed.address,
    strike,
    resolveTime,
    answer,
  })
  const court = (votingOpens: number, votingCloses: number, reward: number): Resolver => ({
    kind: 'court',
    address: ADDRESSES.court,
    questionId: hex(32),
    votingOpens,
    votingCloses,
    bond: COURT.bond,
    quorum: COURT.quorum,
    reward: usdc(reward),
    voters: 0,
  })
  const feedRules = (feed: Feed, strike: number, resolveTime: number) =>
    `Resolves YES if the Chainlink ${feed.name} price feed on BNB Smart Chain reports a price above $${usd(strike, 2)} at ${utc(resolveTime)}. The price used is the feed round that is live at that moment. Resolves NO otherwise. The answer can be submitted once the feed has reported again after that time, which can take up to an hour. If the feed cannot be read by the deadline, anyone can cancel the market as INVALID.`
  const courtRules = (yesIf: string, source: string) =>
    `Resolves YES if ${yesIf} Source: ${source}. Bonded voters decide after trading ends; each ballot is encrypted and only the count is opened. If fewer than ${COURT.quorum} people vote, or the count is a tie, the market is INVALID and bonds are returned.`

  /** Runs a market's past: `count` batches between two moments, each sealed and cleared by the same code as live. */
  function history(s: MarketState, count: number, from: number, to: number, perBatch = 3) {
    const span = Math.max(1, to - from)
    // Opinion moves from the opening price to today's over the first part of the market's life, not in one batch.
    const settled = s.target
    const opening = s.market.price
    let free = from
    for (let i = 0; i < count; i++) {
      const progress = Math.min(1, i / (count * 0.55))
      s.target = () => opening + (settled() - opening) * progress
      const at = Math.max(free, Math.floor(from + (span * (i + rng() * 0.6)) / count))
      const orders = 1 + Math.floor(rng() * perBatch * 1.6)
      for (let k = 0; k < orders; k++) addOtherOrder(s, at)
      sealOpen(s, at + s.market.batchSeconds)
      free = at + s.market.batchSeconds + (s.sealed?.decryptSeconds ?? 6)
      clearSealed(s, free)
      free += 1
    }
    s.target = settled
    s.settleAt = 0
  }

  /**
   * A price round, as the keeper opens them: "will it be above the price now, at the top of the next hour?" Rounds end
   * on a multiple of their length and are hourly, because on chain a price market can take up to an hour to resolve.
   */
  function openRound(feedAddress: Address, minutes: number, at: number, past = 0): MarketState | undefined {
    const feed = feedByAddress(feedAddress)
    if (!feed) return undefined
    const length = minutes * 60
    const resolveTime = Math.ceil((at + length * 0.75) / length) * length
    const step = feed.price > 10_000 ? 50 : feed.price > 500 ? 1 : 0.05
    const strike = Math.round(feed.price / step) * step
    const s = open({
      question: `Will ${feed.name.split(' ')[0]} be above $${usd(strike, step < 1 ? 2 : 0)} at ${utcClock(resolveTime)}?`,
      rules: feedRules(feed, strike, resolveTime),
      creator: traders[3],
      resolver: chainlink(feed, strike, resolveTime),
      createdAt: at - past,
      tradingEnds: resolveTime - 300,
      resolveBy: resolveTime + 6 * HOUR,
      batchSeconds: 20,
      feeBps: 100,
      blurBits: 26,
      liquidity: usdc(500),
      openingPrice: 0.5,
      activity: 3.2,
      // The other traders follow the feed: the further it is above the strike, the more YES is worth.
      target: () => clamp(0.5 + ((feed.price - strike) / strike) * 160, 0.07, 0.93),
    })
    s.round = { feed: feedAddress, minutes }
    return s
  }

  function sample() {
    const [btc, eth, bnb] = feeds

    // 1. A live hourly price round on BTC.
    const round = openRound(btc.address, 60, t0, 9 * 60)
    if (round) history(round, 20, t0 - 9 * 60, t0 - 50)

    // 2. BNB above a strike next week: an open market the wallet already holds YES in.
    {
      const resolveTime = noon(9)
      const s = open({
        question: `Will BNB be above $700 on ${utcDay(resolveTime)}?`,
        rules: feedRules(bnb, 700, resolveTime),
        creator: traders[5],
        resolver: chainlink(bnb, 700, resolveTime),
        createdAt: t0 - 3 * DAY,
        tradingEnds: resolveTime - HOUR,
        resolveBy: resolveTime + DAY,
        batchSeconds: 30,
        feeBps: 100,
        blurBits: 28,
        liquidity: usdc(2000),
        openingPrice: 0.5,
        activity: 2.4,
        target: 0.44,
      })
      history(s, 64, t0 - 3 * DAY, t0 - 80)
      setShares(s, usdc(120), 0n)
    }

    // 3. A question no feed can answer, decided by the sealed court. Open.
    {
      const tradingEnds = noon(40)
      const s = open({
        question: `Will opBNB record more than 10 million transactions in a single day before ${utcDay(tradingEnds)}?`,
        rules: courtRules(
          `opBNB records more than 10,000,000 transactions in any single UTC day after this market opened and before ${utc(tradingEnds)}.`,
          'the daily transactions chart on opbnbscan.com',
        ),
        creator: traders[8],
        resolver: court(tradingEnds, tradingEnds + 3 * DAY, 40),
        createdAt: t0 - 5 * DAY,
        tradingEnds,
        resolveBy: tradingEnds + 5 * DAY,
        batchSeconds: 60,
        feeBps: 150,
        blurBits: 28,
        liquidity: usdc(1500),
        openingPrice: 0.35,
        activity: 1.7,
        target: 0.31,
      })
      history(s, 48, t0 - 5 * DAY, t0 - 150)
      setShares(s, 0n, usdc(60))
    }

    // 4. A market whose keeper is offline: one batch sealed and waiting, the wallet's order inside it.
    {
      const resolveTime = noon(5)
      const s = open({
        question: `Will ETH be above $3,500 on ${utcDay(resolveTime)}?`,
        rules: feedRules(eth, 3500, resolveTime),
        creator: traders[11],
        resolver: chainlink(eth, 3500, resolveTime),
        createdAt: t0 - 2 * DAY,
        tradingEnds: resolveTime - HOUR,
        resolveBy: resolveTime + DAY,
        batchSeconds: 20,
        feeBps: 100,
        blurBits: 27,
        liquidity: usdc(1000),
        openingPrice: 0.5,
        activity: 1.4,
        target: 0.57,
      })
      history(s, 40, t0 - 2 * DAY, t0 - 420)
      setShares(s, usdc(35), 0n)
      for (let k = 0; k < 3; k++) addOtherOrder(s, t0 - 232)
      const b = s.market.openBatch
      const mine: Amounts = { ...ZERO, buyYes: usdc(40) }
      s.me.order = {
        ...mine,
        batch: b.id,
        handles: { buyYes: seal(mine.buyYes), buyNo: seal(0n), sellYes: seal(0n), sellNo: seal(0n) },
      }
      b.traders++
      sealOpen(s, t0 - 205)
      addOtherOrder(s, t0 - 118)
      addOtherOrder(s, t0 - 64)
      s.keeper = false
    }

    // 5. Trading is over and the court is voting.
    {
      const tradingEnds = Math.floor((t0 - 21 * HOUR) / HOUR) * HOUR
      const day = tradingEnds - 2 * DAY
      const s = open({
        question: `Did BNB Smart Chain have more than 2 million daily active addresses on ${utcDay(day)}?`,
        rules: courtRules(
          `BNB Smart Chain had more than 2,000,000 active addresses on ${utcDay(day)} (UTC day).`,
          'the daily active addresses chart on bscscan.com, as shown when voting opens',
        ),
        creator: traders[13],
        resolver: court(tradingEnds, t0 + 2 * DAY, 50),
        createdAt: t0 - 9 * DAY,
        tradingEnds,
        resolveBy: t0 + 4 * DAY,
        batchSeconds: 60,
        feeBps: 100,
        blurBits: 28,
        liquidity: usdc(2500),
        openingPrice: 0.6,
        activity: 0,
        target: 0.72,
      })
      history(s, 55, t0 - 9 * DAY, tradingEnds - 200)
      setShares(s, usdc(200), 0n)
      for (let k = 0; k < 4; k++) s.court?.ballots.set(traders[20 + k], k === 3 ? 2 : 1)
      if (s.market.resolver.kind === 'court') s.market.resolver = { ...s.market.resolver, voters: 4 }
    }

    // 6. Resolved YES by the feed; the wallet holds the winning side and has not redeemed.
    {
      const resolveTime = noon(-3)
      const s = open({
        question: `Was BTC above $95,000 on ${utcDay(resolveTime)}?`,
        rules: feedRules(btc, 95_000, resolveTime),
        creator: traders[5],
        resolver: chainlink(btc, 95_000, resolveTime),
        createdAt: t0 - 8 * DAY,
        tradingEnds: resolveTime - HOUR,
        resolveBy: resolveTime + DAY,
        batchSeconds: 30,
        feeBps: 100,
        blurBits: 28,
        liquidity: usdc(3000),
        openingPrice: 0.5,
        activity: 0,
        target: 0.86,
      })
      history(s, 60, t0 - 8 * DAY, resolveTime - HOUR - 120)
      setShares(s, usdc(150), usdc(40))
      const r = s.market.resolver
      if (r.kind === 'chainlink') s.market.resolver = { ...r, answer: 96_812.4 }
      finish(s, 'yes', resolveTime + 36)
    }

    // 7. INVALID: the court did not reach its quorum, so both sides are paid at the last price.
    {
      const tradingEnds = noon(-6)
      const s = open({
        question: 'Did the October 2026 quarterly BNB burn destroy more than 1.5 million BNB?',
        rules: courtRules(
          'the quarterly BNB burn completed in October 2026 destroyed more than 1,500,000 BNB.',
          'the burn announcement on bnbchain.org/en/blog',
        ),
        creator: traders[17],
        resolver: court(tradingEnds, tradingEnds + 3 * DAY, 0),
        createdAt: t0 - 20 * DAY,
        tradingEnds,
        resolveBy: tradingEnds + 5 * DAY,
        batchSeconds: 120,
        feeBps: 100,
        blurBits: 27,
        liquidity: usdc(800),
        openingPrice: 0.5,
        activity: 0,
        target: 0.58,
      })
      history(s, 34, t0 - 20 * DAY, tradingEnds - 300, 2)
      setShares(s, usdc(80), usdc(30))
      s.court?.ballots.set(traders[30], 1)
      s.court?.ballots.set(traders[31], 2)
      resolveNow(s, tradingEnds + 3 * DAY + 95)
    }

    // 8. Resolved NO by the court; the wallet voted NO and has its bond and share to claim.
    {
      const tradingEnds = noon(-5)
      const day = tradingEnds - DAY
      const s = open({
        question: `Was the total value locked on BNB Smart Chain above $10 billion on ${utcDay(day)}?`,
        rules: courtRules(
          `the total value locked on BNB Smart Chain was above $10,000,000,000 at the end of ${utcDay(day)} (UTC).`,
          'the BSC chain page on defillama.com',
        ),
        creator: traders[13],
        resolver: court(tradingEnds, tradingEnds + 3 * DAY, 50),
        createdAt: t0 - 15 * DAY,
        tradingEnds,
        resolveBy: tradingEnds + 5 * DAY,
        batchSeconds: 60,
        feeBps: 100,
        blurBits: 28,
        liquidity: usdc(2000),
        openingPrice: 0.4,
        activity: 0,
        target: 0.22,
      })
      history(s, 45, t0 - 15 * DAY, tradingEnds - 300)
      setShares(s, usdc(25), 0n)
      const votes: Choice[] = [1, 1, 2, 2, 2, 2]
      votes.forEach((c, k) => s.court?.ballots.set(traders[34 + k], c))
      if (s.court) {
        s.court.ballots.set(DEMO_WALLET, 2)
        s.court.my = { choice: 2, handle: seal(2n), claimed: false }
      }
      resolveNow(s, tradingEnds + 3 * DAY + 140)
    }
  }
  sample()
  // A wallet that shared its shares in one market with the demo wallet before the session began (see demo.ts).
  states.get(DEMO_SHARED_MARKET)?.shared.set(DEMO_SHARER.toLowerCase(), { yes: usdc(310.5), no: 0n })

  // ---- public views ----

  const cloneBatch = (b: Batch): Batch => ({ ...b })
  const view = (s: MarketState): Market => ({
    ...s.market,
    openBatch: cloneBatch(s.market.openBatch),
    sealedBatch: s.market.sealedBatch ? cloneBatch(s.market.sealedBatch) : undefined,
  })
  const refetch = () => emit()
  const loaded = <T,>(data: T): Read<T> => ({ data, isLoading: false, error: null, refetch })
  const loading = <T,>(): Read<T> => ({ data: undefined, isLoading: true, error: null, refetch })
  const failed = <T,>(message: string): Read<T> => ({ data: undefined, isLoading: false, error: new Error(message), refetch })

  function positionOf(s: MarketState): Position {
    const o = s.me.order
    const batch = o ? (s.market.openBatch.id === o.batch ? s.market.openBatch : s.batches.find((b) => b.id === o.batch)) : undefined
    return {
      marketId: s.market.id,
      yes: sealedView(s.me.yesHandle),
      no: sealedView(s.me.noHandle),
      order:
        o && batch
          ? {
              batch: o.batch,
              batchState: batch.state,
              buyYes: sealedView(o.handles.buyYes),
              buyNo: sealedView(o.handles.buyNo),
              sellYes: sealedView(o.handles.sellYes),
              sellNo: sealedView(o.handles.sellNo),
            }
          : undefined,
    }
  }

  // ---- actions ----

  const sleep = (ms: number) => (opts.delays ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve())
  const stepTo = async (onStep: OnStep | undefined, step: Step, ms: number, detail?: string) => {
    onStep?.(step, detail)
    await sleep(ms)
  }
  const txHash = () => hex(32)

  function requireWallet() {
    if (!wallet.connected) throw new ActionError('Connect a wallet first.')
    if (!wallet.rightChain) throw new ActionError('Your wallet is on another network. Switch to BNB Smart Chain Testnet.')
  }
  /** One transaction: the wallet asks, the chain mines, a little gas is spent. */
  async function send(onStep: OnStep | undefined, what: string, ms = 1700) {
    await stepTo(onStep, 'wallet', 900, what)
    const gas = 300_000_000_000_000n + BigInt(Math.floor(rng() * 400)) * 1_000_000_000_000n
    if (account.bnb < gas) throw new ActionError('Not enough BNB to pay for gas. Get test BNB from the BNB Chain faucet.')
    account.bnb -= gas
    await stepTo(onStep, 'pending', ms, what)
  }
  const done = (onStep: OnStep | undefined) => {
    onStep?.('done')
    emit()
  }
  const isAddress = (v: string): v is Address => /^0x[0-9a-fA-F]{40}$/.test(v)

  const api: Api = {
    // ---- reads ----
    useWallet(): Wallet {
      const v = useVersion()
      return useMemo(
        () => ({
          address: wallet.connected ? DEMO_WALLET : undefined,
          connected: wallet.connected,
          rightChain: wallet.rightChain,
          connect,
          disconnect,
          switchChain,
        }),
        [v],
      )
    },

    useBalances(): Read<Balances> {
      const v = useVersion()
      return useMemo(() => {
        if (!ready) return loading<Balances>()
        if (!wallet.connected) return { data: undefined, isLoading: false, error: null, refetch }
        return loaded<Balances>({
          bnb: account.bnb,
          usdc: account.usdc,
          cusdc: sealedView(account.cusdcHandle),
          operatorApproved: account.operatorApproved,
        })
      }, [v])
    },

    useMarkets(): Read<Market[]> {
      const v = useVersion()
      return useMemo(() => (ready ? loaded([...states.values()].map(view)) : loading<Market[]>()), [v])
    },

    useMarket(id: number): Read<Market> {
      const v = useVersion()
      return useMemo(() => {
        if (!ready) return loading<Market>()
        const s = states.get(id)
        return s ? loaded(view(s)) : failed<Market>('This market does not exist.')
      }, [v, id])
    },

    useBatches(id: number): Read<Batch[]> {
      const v = useVersion()
      return useMemo(() => {
        if (!ready) return loading<Batch[]>()
        const s = states.get(id)
        return s ? loaded(s.batches.map(cloneBatch)) : failed<Batch[]>('This market does not exist.')
      }, [v, id])
    },

    usePositions(ids: number[]): Read<Position[]> {
      const v = useVersion()
      const key = ids.join(',')
      return useMemo(() => {
        if (!ready) return loading<Position[]>()
        if (!wallet.connected) return { data: undefined, isLoading: false, error: null, refetch }
        const found: Position[] = []
        for (const id of ids) {
          const s = states.get(id)
          if (s) found.push(positionOf(s))
        }
        return loaded(found)
      }, [v, key])
    },

    useFeeds(): Read<Feed[]> {
      const v = useVersion()
      return useMemo(() => (ready ? loaded(feeds.map((f) => ({ ...f }))) : loading<Feed[]>()), [v])
    },

    useMyVote(market: Market) {
      const v = useVersion()
      const id = market.id
      return useMemo(() => {
        type Vote = { voted: boolean; claimed: boolean; choice: Sealed }
        if (!ready) return loading<Vote>()
        const my = states.get(id)?.court?.my
        if (!wallet.connected || !my) return loaded<Vote>({ voted: false, claimed: false, choice: { handle: NO_HANDLE } })
        return loaded<Vote>({ voted: true, claimed: my.claimed, choice: sealedView(my.handle) })
      }, [v, id])
    },

    // ---- sealed values ----
    async reveal(handles, _contract) {
      requireWallet()
      // The first reveal of a session asks the wallet for one signature: a permit that lets this browser ask for the
      // wallet's values to be decrypted. It costs no gas.
      if (!permitSigned) {
        await sleep(900)
        permitSigned = true
      }
      await sleep(1100 + Math.min(900, handles.length * 60))
      const out: Record<Handle, bigint> = {}
      for (const handle of handles) {
        if (handle === NO_HANDLE) {
          out[handle] = 0n
          continue
        }
        const value = secrets.get(handle)
        if (value === undefined) throw new ActionError('This value cannot be decrypted by your wallet.')
        out[handle] = value
        revealed.set(handle, value)
      }
      emit()
      return out
    },

    useRevealed(handle: Handle): bigint | undefined {
      useVersion()
      return handle === NO_HANDLE ? 0n : revealed.get(handle)
    },

    // ---- actions ----
    async mintTestUsdc(amount, onStep) {
      requireWallet()
      if (amount <= 0n) throw new ActionError('Enter an amount.')
      if (amount > 10_000n * USDC) throw new ActionError('The test token mints at most 10,000 USDC at a time.')
      await send(onStep, 'Mint test USDC')
      account.usdc += amount
      done(onStep)
    },

    async shield(amount, onStep) {
      requireWallet()
      if (amount <= 0n) throw new ActionError('Enter an amount.')
      if (amount > account.usdc) throw new ActionError('You do not have that much USDC.')
      await send(onStep, 'Allow cUSDC to take your USDC', 1400)
      await send(onStep, 'Shield')
      account.usdc -= amount
      setCusdc(account.cusdc + amount)
      done(onStep)
    },

    async unshield(amount, onStep) {
      requireWallet()
      if (amount <= 0n) throw new ActionError('Enter an amount.')
      await send(onStep, 'Ask to unshield', 1400)
      // The amount leaves the encrypted balance only if the balance covers it; then it has to be decrypted before
      // plain USDC can be paid out.
      const moved = amount <= account.cusdc ? amount : 0n
      setCusdc(account.cusdc - moved)
      emit()
      await stepTo(onStep, 'decrypting', 3200, 'The Zama network decrypts the amount')
      if (moved === 0n) throw new ActionError('Your cUSDC balance is lower than that amount, so nothing was unshielded.')
      await send(onStep, 'Finish unshielding', 1400)
      account.usdc += moved
      done(onStep)
    },

    async approveMarkets(onStep) {
      requireWallet()
      await send(onStep, 'Allow the market to take cUSDC for your orders', 1500)
      account.operatorApproved = true
      done(onStep)
    },

    async placeOrder(order: OrderInput, onStep) {
      requireWallet()
      const s = state(order.marketId)
      const m = s.market
      const wants: Amounts = { buyYes: order.buyYes, buyNo: order.buyNo, sellYes: order.sellYes, sellNo: order.sellNo }
      if (Object.values(wants).some((v) => v < 0n) || Object.values(wants).every((v) => v === 0n)) {
        throw new ActionError('Enter an amount.')
      }
      if (!account.operatorApproved) throw new ActionError('Allow the market to take cUSDC first.')
      const closed = () => m.outcome !== 'open' || nowS() >= m.tradingEnds
      if (closed()) throw new ActionError('Trading in this market has ended.')
      const clearing = () => {
        const mine = s.me.order
        return mine !== undefined && s.batches.find((b) => b.id === mine.batch)?.state === 'sealed'
      }
      const busy = 'Your earlier order is still clearing. You can place the next one once that batch has cleared.'
      if (clearing()) throw new ActionError(busy)

      await stepTo(onStep, 'encrypting', 1500, 'Four amounts and one proof')
      await send(onStep, 'Send the sealed order', 1600)

      // The chain's own checks, at the moment the transaction is mined.
      if (closed()) throw new ActionError('Trading ended before the order arrived. Nothing was taken.')
      if (clearing()) throw new ActionError(busy)
      settleMine(s) // an earlier order from a finished batch is filled first

      // An encrypted transfer of more than the wallet holds moves nothing, and the order is recorded as zero.
      const spend = wants.buyYes + wants.buyNo
      const paid = spend <= account.cusdc
      const got: Amounts = {
        buyYes: paid ? wants.buyYes : 0n,
        buyNo: paid ? wants.buyNo : 0n,
        sellYes: wants.sellYes <= s.me.yes ? wants.sellYes : 0n,
        sellNo: wants.sellNo <= s.me.no ? wants.sellNo : 0n,
      }
      if (got.buyYes + got.buyNo > 0n) setCusdc(account.cusdc - got.buyYes - got.buyNo)
      if (got.sellYes + got.sellNo > 0n) setShares(s, s.me.yes - got.sellYes, s.me.no - got.sellNo)

      const b = m.openBatch
      const before = s.me.order && s.me.order.batch === b.id ? s.me.order : undefined
      const total = sum(before ?? ZERO, got)
      s.me.order = {
        ...total,
        batch: b.id,
        handles: { buyYes: seal(total.buyYes), buyNo: seal(total.buyNo), sellYes: seal(total.sellYes), sellNo: seal(total.sellNo) },
      }
      if (!before) b.traders++
      if (b.openedAt === 0) b.openedAt = nowS()
      const hash = txHash()
      done(onStep)
      return { batch: b.id, txHash: hash }
    },

    async cancelOrder(marketId, onStep) {
      requireWallet()
      const s = state(marketId)
      const o = s.me.order
      if (!o) throw new ActionError('You have no order waiting in this market.')
      const stillOpen = () => s.market.openBatch.id === o.batch && s.me.order === o
      if (!stillOpen()) throw new ActionError('This batch is already sealed, so the order can no longer be cancelled.')
      await send(onStep, 'Cancel the order', 1500)
      if (!stillOpen()) throw new ActionError('The batch sealed before the cancellation arrived. The order stays in it.')
      setCusdc(account.cusdc + o.buyYes + o.buyNo)
      setShares(s, s.me.yes + o.sellYes, s.me.no + o.sellNo)
      s.me.order = undefined
      const b = s.market.openBatch
      b.traders = Math.max(0, b.traders - 1)
      done(onStep)
    },

    async redeem(marketId, onStep) {
      requireWallet()
      const s = state(marketId)
      const m = s.market
      if (m.outcome === 'open') throw new ActionError('This market is not resolved yet.')
      await send(onStep, 'Redeem', 1600)
      settleMine(s)
      let worth: bigint
      if (m.outcome === 'yes') worth = s.me.yes
      else if (m.outcome === 'no') worth = s.me.no
      else {
        // INVALID pays both sides at the last price.
        const { yesMul, noMul } = payoutMultipliers(numberToWad(m.price))
        worth = scale(s.me.yes, yesMul) + scale(s.me.no, noMul)
      }
      setCusdc(account.cusdc + worth)
      // The position is deleted: its handles are empty again.
      s.me.yes = 0n
      s.me.no = 0n
      s.me.yesHandle = NO_HANDLE
      s.me.noHandle = NO_HANDLE
      done(onStep)
    },

    async createMarket(input: NewMarketInput, onStep) {
      requireWallet()
      const now = nowS()
      const fail = (message: string): never => {
        throw new ActionError(message)
      }
      if (input.question.trim().length < 10) fail('Write the question out in full.')
      if (input.rules.trim().length < 20) fail('Write rules that say exactly when the answer is YES.')
      if (input.tradingEnds <= now) fail('Trading has to end in the future.')
      if (input.resolveBy <= input.tradingEnds) fail('The resolution deadline has to be after trading ends.')
      if (input.feeBps < 0 || input.feeBps > LIMITS.maxFeeBps) fail('The fee can be at most 2%.')
      if (input.batchSeconds < LIMITS.minBatchSeconds || input.batchSeconds > LIMITS.maxBatchSeconds) fail('A batch lasts between 10 seconds and 1 hour.')
      if (input.blurBits < LIMITS.minBlurBits || input.blurBits > LIMITS.maxBlurBits) fail('The blur setting has to be between 20 and 40.')
      if (input.liquidity < LIMITS.minLiquidity) fail('Liquidity has to be at least 10 USDC.')
      if (input.openingPrice < LIMITS.minOpening || input.openingPrice > LIMITS.maxOpening) fail('The opening price has to be between 5% and 95%.')

      const blur = 1n << BigInt(input.blurBits)
      const cost = input.liquidity + (LIMITS.fundSets + LIMITS.fundCash) * blur
      if (cost > account.usdc) fail('You need more USDC than you hold to fund this market.')

      let resolver: Resolver
      let rules = input.rules.trim()
      if (input.resolver.kind === 'chainlink') {
        const feed = feedByAddress(input.resolver.feedAddress) ?? fail('Pick a price feed.')
        if (input.resolver.resolveTime < input.tradingEnds) fail('The price has to be read after trading ends.')
        if (input.resolver.resolveTime > input.resolveBy) fail('The price has to be read before the resolution deadline.')
        const strike = input.resolver.strike === 'now' ? feed.price : input.resolver.strike
        if (!(strike > 0)) fail('Enter a strike price.')
        resolver = chainlink(feed, strike, input.resolver.resolveTime)
      } else {
        if (input.resolver.votingOpens < input.tradingEnds) fail('Voting has to open after trading ends.')
        if (input.resolver.votingCloses <= input.resolver.votingOpens) fail('Voting has to close after it opens.')
        if (input.resolver.votingCloses > input.resolveBy) fail('Voting has to close before the resolution deadline.')
        resolver = court(input.resolver.votingOpens, input.resolver.votingCloses, 0)
      }

      await send(onStep, 'Allow the market contract to take the funding', 1400)
      await send(onStep, 'Create the market', 1900)
      account.usdc -= cost
      rules = rules.replace(/\s+/g, ' ')
      const s = open({
        question: input.question.trim(),
        rules,
        creator: DEMO_WALLET,
        resolver,
        createdAt: nowS(),
        tradingEnds: input.tradingEnds,
        resolveBy: input.resolveBy,
        batchSeconds: input.batchSeconds,
        feeBps: input.feeBps,
        blurBits: input.blurBits,
        liquidity: input.liquidity,
        openingPrice: input.openingPrice,
        activity: 1.6,
        target: clamp(input.openingPrice + (rng() - 0.5) * 0.16, 0.06, 0.94),
      })
      // The creator keeps the shares the pool does not need at the opening price.
      const m = s.market
      setShares(s, m.liquidity - m.reserveYes, m.liquidity - m.reserveNo)
      done(onStep)
      return { id: m.id }
    },

    async grantView(marketId, viewer, onStep) {
      requireWallet()
      const s = state(marketId)
      if (!isAddress(viewer)) throw new ActionError('That is not a wallet address.')
      if (viewer.toLowerCase() === DEMO_WALLET.toLowerCase()) throw new ActionError('That is your own address. You can already read your shares.')
      if (s.me.yesHandle === NO_HANDLE && s.me.noHandle === NO_HANDLE) throw new ActionError('You hold no shares in this market, so there is nothing to share.')
      await send(onStep, 'Share your current shares', 1500)
      done(onStep)
    },

    async readShared(marketId, owner) {
      requireWallet()
      const s = state(marketId)
      if (!isAddress(owner)) throw new ActionError('That is not a wallet address.')
      if (!permitSigned) {
        await sleep(900)
        permitSigned = true
      }
      await sleep(1500)
      const shares = s.shared.get(owner.toLowerCase())
      if (!shares) throw new ActionError('This address has not shared its shares in this market with your wallet.')
      return { ...shares }
    },

    async vote(market, choice, onStep) {
      requireWallet()
      const s = state(market.id)
      const r = s.market.resolver
      if (r.kind !== 'court' || !s.court) throw new ActionError('This market is not decided by the court.')
      const now = nowS()
      if (s.market.outcome !== 'open' || now >= r.votingCloses) throw new ActionError('Voting has closed.')
      if (now < r.votingOpens) throw new ActionError('Voting has not opened yet.')
      if (s.court.my) throw new ActionError('You have already voted on this question.')
      if (account.usdc < r.bond) throw new ActionError('You need the bond in plain USDC to vote.')
      await stepTo(onStep, 'encrypting', 1300, 'One encrypted ballot')
      await send(onStep, 'Allow the court to take the bond', 1300)
      await send(onStep, 'Cast the sealed ballot', 1600)
      account.usdc -= r.bond
      const value: Choice = choice === 'yes' ? 1 : choice === 'no' ? 2 : 3
      s.court.ballots.set(DEMO_WALLET, value)
      s.court.my = { choice: value, handle: seal(BigInt(value)), claimed: false }
      s.market.resolver = { ...r, voters: s.court.ballots.size }
      done(onStep)
    },

    async claimVote(market, onStep) {
      requireWallet()
      const s = state(market.id)
      const r = s.market.resolver
      const my = s.court?.my
      if (r.kind !== 'court' || !s.court || !my) throw new ActionError('You did not vote on this question.')
      if (!r.tally) throw new ActionError('The count has not been opened yet.')
      if (my.claimed) throw new ActionError('You have already claimed.')
      await send(onStep, 'Claim', 1500)
      my.claimed = true
      if (r.tally.refunded) account.usdc += r.bond
      else {
        const won = s.market.outcome === 'yes' ? my.choice === 1 : s.market.outcome === 'no' ? my.choice === 2 : my.choice === 3
        // Paid as a confidential transfer, so nobody learns from the payment which way the wallet voted.
        setCusdc(account.cusdc + (won ? s.court.share : 0n))
      }
      done(onStep)
    },

    // ---- steps anyone may run ----
    async sealBatch(marketId, onStep) {
      requireWallet()
      const s = state(marketId)
      const m = s.market
      const check = () => {
        const now = nowS()
        if (m.outcome !== 'open') throw new ActionError('This market is resolved. There is nothing left to seal.')
        if (m.sealedBatch) throw new ActionError('The previous batch has to clear before the next one can be sealed.')
        if (m.openBatch.traders === 0) throw new ActionError('The open batch has no orders, so there is nothing to seal.')
        const wait = m.openBatch.openedAt + m.batchSeconds - now
        if (wait > 0 && now < m.tradingEnds) throw new ActionError(`This batch can be sealed in ${wait} seconds.`)
      }
      check()
      await send(onStep, 'Seal the batch', 1500)
      if (m.outcome === 'open' && canSeal(s, nowS())) sealOpen(s, nowS())
      s.keeper = true
      done(onStep)
    },

    async clearBatch(marketId, onStep) {
      requireWallet()
      const s = state(marketId)
      if (!s.market.sealedBatch) throw new ActionError('No batch is waiting to be cleared.')
      await stepTo(onStep, 'decrypting', 2600, 'The Zama network opens the batch totals')
      await send(onStep, 'Clear the batch', 1600)
      if (s.market.sealedBatch) clearSealed(s, nowS())
      s.keeper = true
      done(onStep)
    },

    async settleOrders(marketId, onStep) {
      requireWallet()
      const s = state(marketId)
      const o = s.me.order
      const b = o ? s.batches.find((x) => x.id === o.batch) : undefined
      if (!o || !b || b.state === 'sealed') throw new ActionError('No orders are waiting to be settled.')
      await send(onStep, 'Settle orders', 1500)
      settleMine(s)
      s.keeper = true
      done(onStep)
    },

    async resolve(marketId, onStep) {
      requireWallet()
      const s = state(marketId)
      const m = s.market
      const r = m.resolver
      if (m.outcome !== 'open') throw new ActionError('This market is already resolved.')
      if (r.kind === 'chainlink' && nowS() < r.resolveTime) throw new ActionError(`The price feed is read at ${utc(r.resolveTime)}. It is too early.`)
      if (r.kind === 'court' && nowS() < r.votingCloses) throw new ActionError(`Voting is open until ${utc(r.votingCloses)}. It is too early.`)
      if (r.kind === 'court') await stepTo(onStep, 'decrypting', 2600, 'The Zama network opens the count')
      await send(onStep, r.kind === 'court' ? 'Record the count' : 'Read the feed', 1500)
      await send(onStep, 'Resolve the market', 1500)
      if (m.outcome === 'open') resolveNow(s, nowS())
      s.keeper = true
      done(onStep)
    },

    // ---- static facts ----
    addresses: ADDRESSES,
    explorer: 'https://testnet.bscscan.com',
    chainName: 'BNB Smart Chain Testnet',
  }

  const mock: MockControls = {
    tick,
    setKeeper(marketId, on) {
      state(marketId).keeper = on
    },
    setChain(right) {
      wallet.rightChain = right
      emit()
    },
    peek: (handle) => secrets.get(handle),
    cusdc: () => account.cusdc,
    running: () => clock !== null,
  }

  return Object.assign(api, { mock })
}

/** The instance the app uses. */
export const api: MockApi = createMockApi()

if (typeof window !== 'undefined') {
  ;(window as unknown as { __veiledMock?: MockControls }).__veiledMock = api.mock
}
