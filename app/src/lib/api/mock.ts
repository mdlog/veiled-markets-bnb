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
import { reasonsStore } from '../reasons'
import { setClockOffset } from '../time'
import { DEMO_SHARED_MARKET, DEMO_SHARER, DEMO_WALLET } from './demo'
import {
  COURT, countVote, courtView, disputeBondOf, lastWord, newVote, openSecond, payout, sealVote, voidStale,
  type Choice, type Court, type Vote,
} from './mock-court'
import { createMockGovernance } from './mock-governance'
import { createMockPots, type PotState } from './mock-pots'
import type { Governance } from './types'
import { ActionError, NO_HANDLE, POT_LIMITS } from './types'
import type {
  Address, Api, Balances, Batch, BoardEntry, Feed, Handle, Hex, Market, MyVote, NewMarketInput, OnStep, OrderInput,
  Position, Pot, PotItem, Read, Resolver, Sealed, Step, VoidReason, VoteRound, Wallet,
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
  /** Skips the pretend chain's clock ahead by this many seconds (the screens' clock follows), then takes one step. */
  warp(seconds: number): void
  /** Pauses or unpauses new markets, orders and forecasts, as the governor's guardian can. */
  setPaused(on: boolean): void
  /** The wallet's plain USDC balance. */
  usdc(): bigint
  /** Other people's ballots in one vote of a court market (it must be open for voting). */
  otherVotes(marketId: number, choices: ('yes' | 'no' | 'invalid')[], round?: VoteRound): void
  /** Closes a vote and asks for its counts, without ever posting them: a keeper that stopped half way. */
  askCount(marketId: number, round?: VoteRound): void
  /** Has a pot take its market's outcome and ask for its two sums, without ever posting them. */
  askScores(potId: number): void
  /** Other people's sealed forecasts in a pot, as percents (the pot must still take forecasts). */
  otherForecasts(potId: number, percents: number[]): void
  /** Sets what a price feed reports from now on. */
  setFeedPrice(feed: Address, price: number): void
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
  pots: '0xE71dE2cE9075a1edF0c3A5b7D9e1F3a5C7b9D1e3',
  governor: '0x60bE22a0c4E6f8A1b3D5c7E9f1A3b5C7d9E1f3A5',
} as const satisfies Api['addresses']

/** A made-up private key for the made-up demo wallet (it does not belong to DEMO_WALLET, or to anything). */
const DEMO_KEY = `0x${'1a2b3c4d'.repeat(8)}`

/** Counts and totals that have not come back after this long can be given up by anyone (STALE_AFTER on chain). */
const STALE_AFTER = DAY

const usdc = (n: number): bigint => BigInt(Math.round(n * 1e6))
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

/** The wallet's own ballot in one vote: only the wallet can decrypt the handle. */
interface Ballot {
  choice: Choice
  handle: Handle
}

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
  /** The court's question for this market, and the wallet's own ballots in its votes. */
  court?: Court & { mine: { first?: Ballot; second?: Ballot } }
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

  // The pretend chain's clock: the wall clock, plus whatever a test or a demo has skipped (see `mock.warp`).
  let skipped = 0
  const nowS = () => Math.floor(Date.now() / 1000) + skipped
  /** New markets, orders and forecasts are paused (the governor's guardian can do that on chain). */
  let paused = false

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
    // What the markets contract still owes the wallet. On chain every payout rewrites it (to an encrypted zero, as
    // the token always moves what it is asked to), so it has a handle from the wallet's first payout on.
    owedHandle: NO_HANDLE as Handle,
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

  // ---- governance: the governor, its keys and its queue of scheduled calls ----

  const governance = createMockGovernance({ now: nowS, addresses: ADDRESSES, feeds })

  // ---- evidence pots: sealed forecasts next to a market ----

  const pots = createMockPots({
    seal: (value) => seal(value),
    sealedView: (handle) => sealedView(handle),
    hash: (text) => fakeHash(text),
    market(id) {
      const m = states.get(id)?.market
      return m && { price: m.price, outcome: m.outcome, tradingEnds: m.tradingEnds, paused }
    },
  })
  /** A reasons text as the app packs it (lib/reasons.ts): a note, links and a salt. */
  const reasonsText = (note: string, links: string[] = []) => JSON.stringify({ v: 1, note, links, salt: hex(16) })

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
        blurBits: n.blurBits,
        liquidity: n.liquidity,
        price: n.openingPrice,
        reserveYes,
        reserveNo,
        outcome: 'open',
        openBatch: emptyBatch(1),
        sealedBatch: undefined,
        volume: 0n,
        clearedBatches: 0,
        creatorPaid: false,
        paused: false,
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
    if (n.resolver.kind === 'court') {
      const r = n.resolver
      s.court = { first: newVote(r.questionId, r.votingOpens, r.votingCloses, r.bond, r.reward), disputeBond: 0n, bondTo: 'held', mine: {} }
    }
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

  /** A batch that still holds orders: the open one, or a sealed one whose totals are not in. */
  const batchPending = (s: MarketState): boolean => !!s.market.sealedBatch || s.market.openBatch.traders > 0

  /**
   * Ends the market. It never ends over orders: an order sent before the end of trading always trades, so the last
   * batch has to be sealed and cleared first (the contract refuses with BatchPending).
   */
  function finish(s: MarketState, outcome: 'yes' | 'no' | 'invalid', at: number) {
    if (batchPending(s)) throw new ActionError('The last batch has to clear first.')
    s.market.outcome = outcome
    s.settleAt = at
  }

  const canResolve = (s: MarketState, at: number): boolean => {
    const r = s.market.resolver
    return s.market.outcome === 'open' && r.kind === 'chainlink' && at >= r.resolveTime
  }

  /** Reads the price feed's answer and ends the market with it. */
  function resolveNow(s: MarketState, at: number) {
    const m = s.market
    const r = m.resolver
    if (r.kind !== 'chainlink') return
    const answer = feedByAddress(r.feedAddress)?.price ?? r.strike
    m.resolver = { ...r, answer }
    finish(s, answer > r.strike ? 'yes' : 'no', at)
    if (s.round) openRound(s.round.feed, s.round.minutes, at)
  }

  /**
   * The court's part of a market's clock. A vote whose time is up is closed, and its count recorded once the pretend
   * decryption has taken its seconds. A first count is not the answer: the market takes it only once the court has
   * said its last word (the dispute window has passed with no dispute, or the second vote is counted).
   */
  function stepCourt(s: MarketState, at: number): boolean {
    const c = s.court
    const m = s.market
    if (!c || m.outcome !== 'open') return false
    let changed = false
    for (const v of [c.first, c.second]) {
      if (!v || v.outcome !== 0) continue
      if (v.sealedAt === undefined) {
        if (at >= v.closes) {
          sealVote(c, v, at)
          changed = true
        }
      } else if (at >= v.sealedAt + v.decryptSeconds) {
        countVote(c, v, at)
        changed = true
      }
    }
    const word = lastWord(c, at)
    if (word && !m.sealedBatch && m.openBatch.traders === 0) {
      finish(s, word, at)
      changed = true
    }
    return changed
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
      // other voters, in whichever vote of the court is open
      for (const v of s.court ? [s.court.first, s.court.second] : []) {
        if (!v || v.outcome !== 0 || v.sealedAt !== undefined || at < v.opens || at >= v.closes || v.ballots.size >= 7) continue
        if (rng() < 0.012) {
          const who = traders.find((t) => !v.ballots.has(t))
          if (who) {
            v.ballots.set(who, rng() < m.price ? 1 : 2)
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
      if (s.court) {
        if (stepCourt(s, at)) changed = true
      } else if (!m.sealedBatch && m.openBatch.traders === 0 && canResolve(s, at)) {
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
    pots.pots.forEach((p) => {
      const s = states.get(p.marketId)
      // another forecaster now and then, while the pot takes items
      if (opts.bots && s && s.market.outcome === 'open' && at < p.cutoff && p.items.length < 9 && rng() < 0.004) {
        const guess = clamp(s.target() + (rng() - 0.5) * 0.3, 0.03, 0.97)
        pots.commit(p, traders[Math.floor(rng() * traders.length)], BigInt(Math.round(guess * 10_000)), at)
        changed = true
      }
      if (pots.step(p, at, s?.keeper ?? true, DEMO_WALLET)) changed = true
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
  /** A court question as a market is opened with. What the screens read is rebuilt from the court's state (see `view`). */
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
    disputeWindow: COURT.disputeWindow,
    disputeBond: 0n,
  })
  const feedRules = (feed: Feed, strike: number, resolveTime: number) =>
    `Resolves YES if the Chainlink ${feed.name} price feed on BNB Smart Chain reports a price above $${usd(strike, 2)} at ${utc(resolveTime)}. The price used is the feed round that is live at that moment. Resolves NO otherwise. The answer can be submitted once the feed has reported again after that time, which can take up to an hour. If the feed cannot be read by the deadline, anyone can cancel the market as INVALID.`
  const courtRules = (yesIf: string, source: string) =>
    `Resolves YES if ${yesIf} Source: ${source}. Bonded voters decide after trading ends; each ballot is encrypted and only the Yes and No counts are opened. A count can be disputed for 24 hours, and a second vote then has the last word. If fewer than ${COURT.quorum} people vote, or the count is a tie, the market is INVALID and bonds are returned.`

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

  /** A court question's past: voting closed at `at`, the count came a moment later, and the market took it if it is final by now. */
  function courtPast(s: MarketState, at: number) {
    const c = s.court
    if (!c) return
    sealVote(c, c.first, at)
    countVote(c, c.first, at + c.first.decryptSeconds)
    const word = lastWord(c, t0)
    if (word) finish(s, word, (c.first.countedAt ?? at) + COURT.disputeWindow + 40)
  }

  type PastItem = { percent: number; at: number; note?: string; links?: string[]; sender?: Address; own?: boolean }
  /** Forecasts sent to a pot in the past: the percent, and the reasons, if any. */
  function pastItems(s: MarketState, pot: PotState, items: PastItem[]) {
    items.forEach((it) => {
      const text = it.note ? reasonsText(it.note, it.links) : undefined
      const hash = text ? fakeHash(text) : undefined
      // the wallet's own reasons are kept where the app keeps them: in this browser, until the wallet publishes them
      if (it.own && text && hash) reasonsStore.set(hash, text)
      const sender = it.own ? DEMO_WALLET : (it.sender ?? traders[(s.market.id * 7 + pot.items.length * 3) % traders.length])
      pots.commit(pot, sender, BigInt(Math.round(it.percent * 100)), it.at, hash && { hash, text: it.own ? undefined : text })
    })
  }
  /** A pot's past: opened by `opener`, with the forecasts other people (and the wallet) sent it. */
  function pastPot(
    s: MarketState,
    o: { opener: Address; openedAt: number; stake: number; fee: number; cutoff: number; epochSeconds: number; prior: number; subsidy: number },
    items: PastItem[],
  ): PotState {
    const pot = pots.open(
      { marketId: s.market.id, stake: usdc(o.stake), fee: usdc(o.fee), cutoff: o.cutoff, epochSeconds: o.epochSeconds, prior: o.prior, subsidy: usdc(o.subsidy) },
      o.opener,
      o.openedAt,
    )
    pastItems(s, pot, items)
    return pot
  }
  /** Opens a pot's crowd forecast in the past, over the items it holds at that point. */
  function pastOpening(pot: PotState, at: number) {
    pots.sealForecast(pot, at)
    pots.postForecast(pot)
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
      // Its evidence pot: five forecasts whose mean is open, and the wallet's own, sent since.
      const pot = pastPot(s, { opener: traders[5], openedAt: t0 - 2 * DAY - 5 * HOUR, stake: 5, fee: 0.25, cutoff: resolveTime - HOUR, epochSeconds: HOUR, prior: 0.5, subsidy: 60 }, [
        { percent: 41, at: t0 - 2 * DAY - 3 * HOUR, note: 'BNB has closed below $700 on 19 of the last 30 days, and nothing on the calendar before the date looks like a catalyst.', links: ['https://www.coingecko.com/en/coins/bnb/historical_data'] },
        { percent: 55, at: t0 - 2 * DAY },
        { percent: 30, at: t0 - DAY - 9 * HOUR, note: 'Funding rates turned negative this week. I expect the price to drift down into the date.' },
        { percent: 47, at: t0 - DAY - 2 * HOUR },
        { percent: 36, at: t0 - 20 * HOUR },
      ])
      pastOpening(pot, t0 - 19 * HOUR)
      pastItems(s, pot, [
        { own: true, percent: 38, at: t0 - 6 * HOUR, note: 'The feed has been under $700 since the weekend, and the market still gives it 44%. I think that is too high.', links: ['https://data.chain.link/feeds/bsc/mainnet/bnb-usd'] },
      ])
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
      // A young pot: two forecasts so far, so there is no crowd forecast to open yet.
      pastPot(s, { opener: traders[8], openedAt: t0 - 9 * HOUR, stake: 5, fee: 0.1, cutoff: tradingEnds, epochSeconds: 600, prior: 0.32, subsidy: 25 }, [
        { percent: 22, at: t0 - 7 * HOUR, note: 'The record day so far was about 8.1 million. Nothing announced would add two million more.' },
        { percent: 35, at: t0 - 2 * HOUR },
      ])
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
      // Its pot has three forecasts, and nobody has opened their mean: with the keeper off, that waits for somebody.
      pastPot(s, { opener: traders[11], openedAt: t0 - DAY, stake: 2, fee: 0.1, cutoff: resolveTime - HOUR, epochSeconds: 1800, prior: 0.55, subsidy: 20 }, [
        { percent: 64, at: t0 - 20 * HOUR },
        { percent: 48, at: t0 - 11 * HOUR, note: 'ETH has not held $3,500 for a full day this month.' },
        { percent: 70, at: t0 - 3 * HOUR },
      ])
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
      for (let k = 0; k < 4; k++) s.court?.first.ballots.set(traders[20 + k], k === 3 ? 2 : 1)
      // Its pot is past its cutoff and waits for the outcome. The wallet's own forecast is in it, without reasons.
      const pot = pastPot(s, { opener: traders[13], openedAt: t0 - 8 * DAY, stake: 5, fee: 0.25, cutoff: tradingEnds, epochSeconds: 6 * HOUR, prior: 0.6, subsidy: 40 }, [
        { percent: 66, at: t0 - 7 * DAY, note: 'Daily active addresses were above 2 million on 26 of the 30 days before the date.', links: ['https://bscscan.com/chart/active-address'] },
        { percent: 58, at: t0 - 5 * DAY },
        { own: true, percent: 78, at: t0 - 3 * DAY },
        { percent: 81, at: t0 - 2 * DAY, note: 'The day before and the day after were both above 2.3 million. A one-day dip of that size would be unusual.' },
      ])
      pastOpening(pot, t0 - 2 * DAY + HOUR)
      pots.step(pot, t0, false, DEMO_WALLET) // the others have published their reasons since the cutoff
      pots.openForecast(pot, 1, pot.items[1].sender, tradingEnds + 2 * HOUR)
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
      // Its pot, before the outcome: five forecasts, the wallet's among them with reasons it has not published yet,
      // and a part of the subsidy that the wallet added.
      const pot = pastPot(s, { opener: traders[5], openedAt: t0 - 7 * DAY, stake: 10, fee: 0.5, cutoff: resolveTime - HOUR, epochSeconds: 6 * HOUR, prior: 0.58, subsidy: 80 }, [
        { percent: 70, at: t0 - 7 * DAY + 2 * HOUR, note: 'BTC has closed above $95,000 on every day of the past two weeks. I see no reason for that to end before the date.', links: ['https://data.chain.link/feeds/bsc/mainnet/btc-usd'] },
        { percent: 45, at: t0 - 6 * DAY, note: 'A 5% drop in three days has happened four times this quarter. The market is too sure.' },
        { percent: 90, at: t0 - 5 * DAY },
        { own: true, percent: 80, at: t0 - 5 * DAY + 3 * HOUR, note: 'Spot is 2% above the strike with four days to go, and the daily range has been under 1.5% all week.', links: ['https://data.chain.link/feeds/bsc/mainnet/btc-usd'] },
        { percent: 60, at: t0 - 4 * DAY },
      ])
      pots.addFunds(pot, DEMO_WALLET, usdc(20))
      pastOpening(pot, t0 - 4 * DAY + HOUR)
      const r = s.market.resolver
      if (r.kind === 'chainlink') s.market.resolver = { ...r, answer: 96_812.4 }
      finish(s, 'yes', resolveTime + 36)
      // After the outcome the pot was scored, the others published their reasons and were paid, and one opened a forecast.
      pots.sealScores(pot, resolveTime + 60)
      pots.postScores(pot, resolveTime + 70)
      pots.openForecast(pot, 2, pot.items[2].sender, resolveTime + 3 * HOUR)
      pots.step(pot, t0, true, DEMO_WALLET)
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
      s.court?.first.ballots.set(traders[30], 1)
      s.court?.first.ballots.set(traders[31], 2)
      // The wallet had added to the reward. A vote that decides nothing refunds it.
      if (s.court) {
        s.court.first.reward = usdc(10)
        s.court.first.rewardFrom.set(DEMO_WALLET.toLowerCase(), usdc(10))
      }
      courtPast(s, tradingEnds + 3 * DAY + 95)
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
      votes.forEach((c, k) => s.court?.first.ballots.set(traders[34 + k], c))
      if (s.court) {
        s.court.first.ballots.set(DEMO_WALLET, 2)
        s.court.mine.first = { choice: 2, handle: seal(2n) }
      }
      // A pot that only two forecasts joined, with a part of its subsidy from the wallet.
      const pot = pastPot(s, { opener: traders[20], openedAt: t0 - 12 * DAY, stake: 5, fee: 0.25, cutoff: tradingEnds, epochSeconds: 6 * HOUR, prior: 0.4, subsidy: 30 }, [
        { percent: 28, at: t0 - 11 * DAY, note: 'DefiLlama showed $9.4 billion a week before the date, and it had been falling.', links: ['https://defillama.com/chain/BSC'] },
        { percent: 35, at: t0 - 9 * DAY },
      ])
      pots.addFunds(pot, DEMO_WALLET, usdc(15))
      courtPast(s, tradingEnds + 3 * DAY + 140)
      // Too few for a score: when the pot took the outcome, no sum was opened and everything went back.
      if (s.market.outcome !== 'open') {
        pots.sealScores(pot, tradingEnds + 4 * DAY + 200)
        pots.step(pot, t0, true, DEMO_WALLET)
      }
    }

    // 9. Counted three hours ago: the count is provisional and can still be disputed. The wallet voted YES.
    {
      const tradingEnds = Math.floor((t0 - 30 * HOUR) / HOUR) * HOUR
      const day = tradingEnds - DAY
      const votingCloses = t0 - 3 * HOUR
      const s = open({
        question: `Was the average block time on BNB Smart Chain below one second on ${utcDay(day)}?`,
        rules: courtRules(
          `the average block time on BNB Smart Chain was below 1.00 seconds on ${utcDay(day)} (UTC day).`,
          'the average block time chart on bscscan.com',
        ),
        creator: traders[17],
        resolver: court(tradingEnds, votingCloses, 30),
        createdAt: t0 - 7 * DAY,
        tradingEnds,
        resolveBy: votingCloses + 4 * DAY,
        batchSeconds: 60,
        feeBps: 100,
        blurBits: 28,
        liquidity: usdc(1800),
        openingPrice: 0.5,
        activity: 0,
        target: 0.7,
      })
      history(s, 42, t0 - 7 * DAY, tradingEnds - 240)
      setShares(s, usdc(90), 0n)
      const votes: Choice[] = [1, 1, 1, 2, 2]
      votes.forEach((c, k) => s.court?.first.ballots.set(traders[10 + k], c))
      if (s.court) {
        s.court.first.ballots.set(DEMO_WALLET, 1)
        s.court.mine.first = { choice: 1, handle: seal(1n) }
      }
      courtPast(s, votingCloses)
    }

    // 10. A disputed count: the second vote is open, and its count will be the last word.
    {
      const tradingEnds = Math.floor((t0 - 3 * DAY) / HOUR) * HOUR
      const day = tradingEnds - DAY
      const votingCloses = t0 - 20 * HOUR
      const s = open({
        question: `Was the average gas price on BNB Smart Chain below 1 gwei on ${utcDay(day)}?`,
        rules: courtRules(
          `the average gas price on BNB Smart Chain was below 1 gwei on ${utcDay(day)} (UTC day).`,
          'the average gas price chart on bscscan.com',
        ),
        creator: traders[8],
        resolver: court(tradingEnds, votingCloses, 20),
        createdAt: t0 - 10 * DAY,
        tradingEnds,
        resolveBy: votingCloses + 5 * DAY,
        batchSeconds: 60,
        feeBps: 100,
        blurBits: 28,
        liquidity: usdc(1500),
        openingPrice: 0.5,
        activity: 0,
        target: 0.55,
      })
      history(s, 38, t0 - 10 * DAY, tradingEnds - 240)
      setShares(s, 0n, usdc(45))
      const votes: Choice[] = [1, 1, 2, 2, 2]
      votes.forEach((c, k) => s.court?.first.ballots.set(traders[22 + k], c))
      courtPast(s, votingCloses)
      if (s.court) {
        const second = openSecond(s.court, hex(32), traders[40], t0 - 14 * HOUR)
        const again: Choice[] = [1, 1, 2]
        again.forEach((c, k) => second.ballots.set(traders[28 + k], c))
      }
    }

    // 11. A count that a dispute overturned. The wallet voted NO in both votes and was the disputer: it has a share
    //     to claim in each vote, and its dispute bond comes back.
    {
      const tradingEnds = Math.floor((t0 - 7 * DAY) / HOUR) * HOUR
      const day = tradingEnds - DAY
      const votingCloses = tradingEnds + 2 * DAY
      const s = open({
        question: `Did decentralised exchanges on BNB Smart Chain trade more than $1 billion on ${utcDay(day)}?`,
        rules: courtRules(
          `the total volume of decentralised exchanges on BNB Smart Chain was above $1,000,000,000 on ${utcDay(day)} (UTC day).`,
          'the BSC volume chart on defillama.com/dexs/chains/bsc',
        ),
        creator: traders[13],
        resolver: court(tradingEnds, votingCloses, 20),
        createdAt: t0 - 14 * DAY,
        tradingEnds,
        resolveBy: votingCloses + 6 * DAY,
        batchSeconds: 60,
        feeBps: 100,
        blurBits: 28,
        liquidity: usdc(2200),
        openingPrice: 0.5,
        activity: 0,
        target: 0.4,
      })
      history(s, 46, t0 - 14 * DAY, tradingEnds - 240)
      setShares(s, 0n, usdc(70))
      const c = s.court
      if (c) {
        const votes: Choice[] = [1, 1, 1, 2]
        votes.forEach((b, k) => c.first.ballots.set(traders[14 + k], b))
        c.first.ballots.set(DEMO_WALLET, 2)
        c.mine.first = { choice: 2, handle: seal(2n) }
        sealVote(c, c.first, votingCloses + 30)
        countVote(c, c.first, votingCloses + 36)
        // disputed five hours into the window; the second vote ran for as long as the first
        const second = openSecond(c, hex(32), DEMO_WALLET, votingCloses + 5 * HOUR)
        const again: Choice[] = [2, 2, 2, 1]
        again.forEach((b, k) => second.ballots.set(traders[30 + k], b))
        second.ballots.set(DEMO_WALLET, 2)
        c.mine.second = { choice: 2, handle: seal(2n) }
        sealVote(c, second, second.closes + 20)
        countVote(c, second, second.closes + 26)
        const word = lastWord(c, t0)
        if (word) finish(s, word, second.closes + 90)
      }
    }
  }
  sample()
  // A wallet that shared its shares in one market with the demo wallet before the session began (see demo.ts).
  states.get(DEMO_SHARED_MARKET)?.shared.set(DEMO_SHARER.toLowerCase(), { yes: usdc(310.5), no: 0n })

  // ---- public views ----

  const cloneBatch = (b: Batch): Batch => ({ ...b })
  const view = (s: MarketState): Market => ({
    ...s.market,
    // a court question is read from the court's own state, as the lens reads it on chain
    resolver: s.court ? courtView(s.court, ADDRESSES.court, nowS()) : s.market.resolver,
    paused,
    openBatch: cloneBatch(s.market.openBatch),
    sealedBatch: s.market.sealedBatch ? cloneBatch(s.market.sealedBatch) : undefined,
  })

  /** The wallet's part in one vote of a court question. */
  function myVote(v: Vote | undefined, ballot: Ballot | undefined): MyVote {
    const me = DEMO_WALLET.toLowerCase()
    return {
      voted: !!ballot,
      claimed: !!v && v.claimed.has(me),
      choice: ballot ? sealedView(ballot.handle) : { handle: NO_HANDLE },
      rewardGiven: v?.rewardFrom.get(me) ?? 0n,
    }
  }
  function myVotes(s: MarketState | undefined): MyVote & { second?: MyVote } {
    const c = wallet.connected ? s?.court : undefined
    if (!c) return { voted: false, claimed: false, choice: { handle: NO_HANDLE }, rewardGiven: 0n }
    const first = myVote(c.first, c.mine.first)
    return c.second ? { ...first, second: myVote(c.second, c.mine.second) } : first
  }
  /** One vote of a market's question, for an action. */
  function voteOf(s: MarketState, round: VoteRound = 'first'): { c: NonNullable<MarketState['court']>; v: Vote } {
    const c = s.court
    if (!c) throw new ActionError('Nobody votes on this market: a price feed answers it.')
    if (round === 'first') return { c, v: c.first }
    if (!c.second) throw new ActionError('This count has not been disputed, so there is no second vote.')
    return { c, v: c.second }
  }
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

  /**
   * What a wallet does before it can end a market by hand: the last batch is sealed and cleared, so that every order
   * sent before the end of trading trades. Resolving over a pending batch is refused.
   */
  async function clearLastBatch(s: MarketState, onStep?: OnStep) {
    const m = s.market
    const clearIt = async () => {
      await stepTo(onStep, 'decrypting', 2600, 'The Zama network opens the batch totals')
      await send(onStep, 'Clear the last batch', 1600)
      if (m.sealedBatch) clearSealed(s, nowS())
      emit()
    }
    if (m.sealedBatch) await clearIt()
    if (m.openBatch.traders > 0) {
      await send(onStep, 'Seal the last batch', 1500)
      if (canSeal(s, nowS())) sealOpen(s, nowS())
      emit()
      if (m.sealedBatch) await clearIt()
    }
  }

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
          // The demo wallet is made up, and so is its key: it lets the export and delete dialogs be seen and tested.
          exportKey: wallet.connected ? () => DEMO_KEY : undefined,
          forgetKey: wallet.connected ? disconnect : undefined,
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
          owed: sealedView(account.owedHandle),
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

    useGovernance(): Read<Governance> {
      const v = useVersion()
      // every version: a call's state follows the clock (waiting, then ready, then expired)
      return useMemo(() => (ready ? loaded(governance.read()) : loading<Governance>()), [v])
    },

    useMyVote(market: Market) {
      const v = useVersion()
      const id = market.id
      return useMemo(() => (ready ? loaded(myVotes(states.get(id))) : loading<MyVote & { second?: MyVote }>()), [v, id])
    },

    useMyVotes(markets: Market[]) {
      const v = useVersion()
      const key = markets.map((m) => m.id).join(',')
      return useMemo(() => {
        type Votes = Record<number, MyVote & { second?: MyVote }>
        if (!ready) return loading<Votes>()
        if (!wallet.connected) return { data: undefined, isLoading: false, error: null, refetch } satisfies Read<Votes>
        const out: Votes = {}
        for (const id of key ? key.split(',').map(Number) : []) {
          const s = states.get(id)
          if (s?.court) out[id] = myVotes(s)
        }
        return loaded(out)
      }, [v, key])
    },

    usePots(marketId: number): Read<Pot[]> {
      const v = useVersion()
      return useMemo(() => {
        if (!ready) return loading<Pot[]>()
        return loaded(pots.ofMarket(marketId).map((p) => pots.view(p, wallet.connected ? DEMO_WALLET : undefined)))
      }, [v, marketId])
    },

    usePotItems(potId: number): Read<PotItem[]> {
      const v = useVersion()
      return useMemo(() => {
        if (!ready) return loading<PotItem[]>()
        const p = pots.pots.get(potId)
        return p ? loaded(p.items.map((_, i) => pots.itemView(p, i))) : failed<PotItem[]>('There is no such pot.')
      }, [v, potId])
    },

    usePotBoard(potId: number): Read<BoardEntry[]> {
      const v = useVersion()
      return useMemo(() => {
        if (!ready) return loading<BoardEntry[]>()
        const p = pots.pots.get(potId)
        return p ? loaded(pots.board(p)) : failed<BoardEntry[]>('There is no such pot.')
      }, [v, potId])
    },

    useMyForecasts(): Read<{ pot: Pot; item: PotItem }[]> {
      const v = useVersion()
      return useMemo(() => {
        type Mine = { pot: Pot; item: PotItem }[]
        if (!ready) return loading<Mine>()
        if (!wallet.connected) return { data: undefined, isLoading: false, error: null, refetch } satisfies Read<Mine>
        const mine: Mine = []
        for (const p of [...pots.pots.values()].reverse()) {
          for (let i = p.items.length - 1; i >= 0; i--) {
            if (p.items[i].sender.toLowerCase() === DEMO_WALLET.toLowerCase()) mine.push({ pot: pots.view(p, DEMO_WALLET), item: pots.itemView(p, i) })
          }
        }
        return loaded(mine)
      }, [v])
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
      if (paused) throw new ActionError('New orders are paused.')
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
      if (nowS() >= s.market.tradingEnds) throw new ActionError('Trading has ended, so this order can no longer be cancelled. Its batch still clears, and the order is filled from it.')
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
      account.owedHandle = seal(0n)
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
      if (paused) fail('New markets are paused.')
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

    async vote(market, choice, onStep, round) {
      requireWallet()
      const s = state(market.id)
      const { v } = voteOf(s, round)
      const now = nowS()
      if (v.outcome !== 0 || v.sealedAt !== undefined || now >= v.closes) throw new ActionError('Voting has closed.')
      if (now < v.opens) throw new ActionError('Voting has not opened yet.')
      const which = round === 'second' ? 'second' : 'first'
      if (s.court?.mine[which]) throw new ActionError('You have already voted in this vote.')
      if (account.usdc < v.bond) throw new ActionError('You need the bond in plain USDC to vote.')
      await stepTo(onStep, 'encrypting', 1300, 'One encrypted ballot')
      await send(onStep, 'Allow the court to take the bond', 1300)
      await send(onStep, 'Cast the sealed ballot', 1600)
      if (v.sealedAt !== undefined || nowS() >= v.closes) throw new ActionError('Voting closed before the ballot arrived. Nothing was taken.')
      account.usdc -= v.bond
      const value: Choice = choice === 'yes' ? 1 : choice === 'no' ? 2 : 3
      v.ballots.set(DEMO_WALLET, value)
      if (s.court) s.court.mine[which] = { choice: value, handle: seal(BigInt(value)) }
      done(onStep)
    },

    async claimVote(market, onStep, round) {
      requireWallet()
      const s = state(market.id)
      const { c, v } = voteOf(s, round)
      const ballot = c.mine[round === 'second' ? 'second' : 'first']
      const me = DEMO_WALLET.toLowerCase()
      if (!ballot) throw new ActionError('You did not vote in this vote.')
      if (!lastWord(c, nowS())) throw new ActionError('The court has not said its last word yet. Nobody is paid before that.')
      if (v.claimed.has(me)) throw new ActionError('You have already claimed.')
      await send(onStep, 'Claim', 1500)
      v.claimed.add(me)
      // After a refund the bond comes back as plain USDC. Otherwise the share, or nothing, arrives as a confidential
      // transfer, so the payment does not show which way the wallet voted.
      const pay = payout(c, v, ballot.choice)
      account.usdc += pay.usdc
      setCusdc(account.cusdc + pay.cusdc)
      done(onStep)
    },

    async disputeCount(market, onStep) {
      requireWallet()
      const s = state(market.id)
      const { c, v } = voteOf(s)
      const check = () => {
        if (v.outcome === 0) throw new ActionError('The votes have not been counted yet, so there is nothing to dispute.')
        if (c.second) throw new ActionError('This count has already been disputed. A count can be disputed once.')
        if (nowS() >= (v.countedAt ?? 0) + COURT.disputeWindow) throw new ActionError('The time to dispute this count has passed.')
      }
      check()
      const bond = disputeBondOf(v)
      if (account.usdc < bond) throw new ActionError('You need the dispute bond in plain USDC.')
      await send(onStep, 'Allow the court to take the dispute bond', 1300)
      await send(onStep, 'Dispute the count', 1700)
      check()
      account.usdc -= bond
      openSecond(c, hex(32), DEMO_WALLET, nowS())
      done(onStep)
    },

    async reclaimDispute(market, onStep) {
      requireWallet()
      const { c } = voteOf(state(market.id))
      if (c.bondTo !== 'owed') throw new ActionError('No dispute bond is owed back on this question.')
      await send(onStep, 'Return the dispute bond', 1500)
      c.bondTo = 'returned'
      // the bond goes to the disputer, whoever sends the transaction
      if (c.disputer?.toLowerCase() === DEMO_WALLET.toLowerCase()) account.usdc += c.disputeBond
      done(onStep)
    },

    async addCourtReward(market, amount, onStep, round) {
      requireWallet()
      const { v } = voteOf(state(market.id), round)
      if (amount <= 0n) throw new ActionError('Enter an amount.')
      if (amount > account.usdc) throw new ActionError('You do not have that much USDC.')
      if (v.sealedAt !== undefined || v.outcome !== 0 || nowS() >= v.closes) throw new ActionError('Voting has closed, so the reward can no longer be raised.')
      await send(onStep, 'Allow the court to take the reward', 1300)
      await send(onStep, 'Add to the reward', 1500)
      if (nowS() >= v.closes) throw new ActionError('Voting closed before the reward arrived. Nothing was taken.')
      account.usdc -= amount
      v.reward += amount
      const me = DEMO_WALLET.toLowerCase()
      v.rewardFrom.set(me, (v.rewardFrom.get(me) ?? 0n) + amount)
      done(onStep)
    },

    async reclaimCourtReward(market, onStep, round) {
      requireWallet()
      const { v } = voteOf(state(market.id), round)
      const me = DEMO_WALLET.toLowerCase()
      const given = v.rewardFrom.get(me) ?? 0n
      if (!v.refunded || given === 0n) throw new ActionError('There is no reward of yours to take back from this vote.')
      await send(onStep, 'Take the reward back', 1500)
      v.rewardFrom.set(me, 0n)
      account.usdc += given
      done(onStep)
    },

    // ---- evidence pots ----
    async openPot(input, onStep) {
      requireWallet()
      const refused = pots.checkOpen(input, nowS())
      if (refused) throw new ActionError(refused)
      if (input.subsidy > account.usdc) throw new ActionError('You do not have that much USDC.')
      await send(onStep, 'Allow the pots to take the subsidy', 1300)
      await send(onStep, 'Open the pot', 1700)
      const p = pots.open(input, DEMO_WALLET, nowS())
      account.usdc -= input.subsidy
      done(onStep)
      return { id: p.id }
    },

    async fundPot(potId, amount, onStep) {
      requireWallet()
      const p = pots.pot(potId)
      const refused = pots.checkFund(p, amount, nowS())
      if (refused) throw new ActionError(refused)
      if (amount > account.usdc) throw new ActionError('You do not have that much USDC.')
      await send(onStep, 'Allow the pots to take the subsidy', 1300)
      await send(onStep, 'Add to the subsidy', 1500)
      const late = pots.checkFund(p, amount, nowS())
      if (late) throw new ActionError(late)
      account.usdc -= amount
      pots.addFunds(p, DEMO_WALLET, amount)
      done(onStep)
    },

    async sendForecast(input, onStep) {
      requireWallet()
      const p = pots.pot(input.potId)
      const bps = Math.round(input.percent * 100)
      if (!(bps >= 0 && bps <= 10_000)) throw new ActionError('A forecast is a probability between 0% and 100%.')
      const refused = pots.checkCommit(p, nowS())
      if (refused) throw new ActionError(refused)
      if (p.stake + p.fee > account.usdc) throw new ActionError('You need the stake and the fee in plain USDC.')
      let reasons: { hash: Hex } | undefined
      if (input.reasons) {
        if (new TextEncoder().encode(input.reasons).length > POT_LIMITS.maxReasonsBytes) throw new ActionError('The reasons are too long: at most 8,000 bytes fit in the transaction that publishes them.')
        // only the hash goes on chain; the text stays in this browser until the wallet publishes it
        reasons = { hash: fakeHash(input.reasons) }
        reasonsStore.set(reasons.hash, input.reasons)
      }
      await stepTo(onStep, 'encrypting', 1300, 'One encrypted forecast')
      await send(onStep, 'Allow the pots to take the stake', 1300)
      await send(onStep, 'Send the sealed forecast', 1600)
      const index = pots.commit(p, DEMO_WALLET, BigInt(bps), nowS(), reasons)
      account.usdc -= p.stake + p.fee
      done(onStep)
      return { index }
    },

    async publishReasons(potId, index, text, onStep) {
      requireWallet()
      const p = pots.pot(potId)
      await send(onStep, 'Publish the reasons', 1500)
      pots.publishReasons(p, index, text, nowS())
      done(onStep)
    },

    async openMyForecast(potId, index, onStep) {
      requireWallet()
      const p = pots.pot(potId)
      await send(onStep, 'Open your forecast', 1500)
      pots.openForecast(p, index, DEMO_WALLET, nowS())
      done(onStep)
    },

    async claimForecast(potId, index, onStep) {
      requireWallet()
      const p = pots.pot(potId)
      await send(onStep, 'Claim', 1500)
      const paid = pots.claim(p, index, nowS())
      if (paid.sender.toLowerCase() === DEMO_WALLET.toLowerCase()) setCusdc(account.cusdc + paid.amount)
      done(onStep)
    },

    async refundPot(potId, onStep) {
      requireWallet()
      const p = pots.pot(potId)
      await send(onStep, 'Return the unspent subsidy', 1500)
      setCusdc(account.cusdc + pots.refund(p, DEMO_WALLET))
      done(onStep)
    },

    async claimOwed(onStep) {
      requireWallet()
      await send(onStep, 'Collect what was held back', 1500)
      account.owedHandle = seal(0n)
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
      if (r.kind === 'chainlink') {
        if (nowS() < r.resolveTime) throw new ActionError(`The price feed is read at ${utc(r.resolveTime)}. It is too early.`)
        await send(onStep, 'Read the feed', 1500)
        await clearLastBatch(s, onStep)
        await send(onStep, 'Resolve the market', 1500)
        if (m.outcome === 'open') resolveNow(s, nowS())
        s.keeper = true
        return done(onStep)
      }
      const c = s.court
      if (!c) throw new ActionError('This market has no resolver.')
      // As far as the question can go: close and count whichever vote is over, then take the last word if there is one.
      for (const v of [c.first, c.second]) {
        if (!v || v.outcome !== 0) continue
        if (nowS() < v.closes) {
          if (v === c.first) throw new ActionError(`Voting is open until ${utc(v.closes)}. It is too early.`)
          break
        }
        if (v.sealedAt === undefined) {
          await send(onStep, 'Close the vote', 1500)
          sealVote(c, v, nowS())
          emit()
        }
        if (v.outcome === 0) {
          await stepTo(onStep, 'decrypting', 2600, 'The Zama network opens the two counts')
          await send(onStep, 'Record the count', 1500)
          countVote(c, v, nowS())
          emit()
        }
      }
      const word = lastWord(c, nowS())
      if (word) {
        await clearLastBatch(s, onStep)
        await send(onStep, 'Resolve the market', 1500)
        if (m.outcome === 'open') finish(s, word, nowS())
      } else if (nowS() > m.resolveBy) {
        await clearLastBatch(s, onStep)
        await send(onStep, 'Cancel the unresolved market', 1500)
        if (m.outcome === 'open') finish(s, 'invalid', nowS())
      } else {
        s.keeper = true
        emit()
        if (c.second && c.second.outcome === 0) throw new ActionError(`The count was disputed. The second vote is open until ${utc(c.second.closes)}, and its count is the last word.`)
        throw new ActionError(`The votes are counted. The count can be disputed until ${utc((c.first.countedAt ?? 0) + COURT.disputeWindow)}, and the market resolves after that.`)
      }
      s.keeper = true
      done(onStep)
    },

    async voidStaleBatch(marketId, onStep) {
      requireWallet()
      const s = state(marketId)
      const b = s.market.sealedBatch
      if (!b) throw new ActionError('No batch is waiting for its totals.')
      if (nowS() < b.sealedAt + STALE_AFTER) throw new ActionError(`This batch can be refunded once its totals have been missing for a day: from ${utc(b.sealedAt + STALE_AFTER)}.`)
      await send(onStep, 'Refund the batch', 1500)
      if (s.market.sealedBatch === b) voidBatch(s, b, 'stale', nowS())
      done(onStep)
    },

    async voidStaleTally(market, onStep, round) {
      requireWallet()
      const s = state(market.id)
      const { c, v } = voteOf(s, round)
      if (v.outcome !== 0) throw new ActionError('This vote is already counted.')
      if (v.sealedAt === undefined) throw new ActionError('The count has not been asked for yet.')
      if (nowS() < v.sealedAt + COURT.staleAfter) throw new ActionError(`The vote can be ended once its counts have been missing for a day: from ${utc(v.sealedAt + COURT.staleAfter)}.`)
      await send(onStep, 'End the vote as undecided', 1500)
      if (v.outcome === 0) voidStale(c, v, nowS())
      done(onStep)
    },

    async payCreator(marketId, onStep) {
      requireWallet()
      const s = state(marketId)
      const m = s.market
      if (m.outcome === 'open') throw new ActionError('This market is not resolved yet.')
      if (m.creatorPaid) throw new ActionError('The creator has already been paid.')
      await send(onStep, 'Pay the creator', 1600)
      if (m.creatorPaid) throw new ActionError('The creator has already been paid.')
      m.creatorPaid = true
      // the pool's value and what the noise fund holds, at the outcome; paid to the creator as a confidential transfer
      const { yesMul, noMul } = payoutMultipliers(numberToWad(m.price))
      const worth = (yes: bigint, no: bigint) => (m.outcome === 'yes' ? yes : m.outcome === 'no' ? no : scale(yes, yesMul) + scale(no, noMul))
      const paid = worth(m.reserveYes, m.reserveNo) + worth(s.fund.yes, s.fund.no) + s.fund.cash
      s.fund = { cash: 0n, yes: 0n, no: 0n }
      if (m.creator.toLowerCase() === DEMO_WALLET.toLowerCase()) setCusdc(account.cusdc + paid)
      done(onStep)
    },

    async topUpFund(marketId, amount, onStep) {
      requireWallet()
      const s = state(marketId)
      if (amount <= 0n) throw new ActionError('Enter an amount.')
      if (amount > account.usdc) throw new ActionError('You do not have that much USDC.')
      if (s.market.outcome !== 'open') throw new ActionError('This market is resolved. Its noise fund is no longer used.')
      await send(onStep, 'Allow the market contract to take the top-up', 1300)
      await send(onStep, 'Top up the noise fund', 1500)
      if (s.market.outcome !== 'open') throw new ActionError('The market resolved before the top-up arrived. Nothing was taken.')
      account.usdc -= amount
      s.fund.cash += amount
      done(onStep)
    },

    async openCrowdForecast(potId, onStep) {
      requireWallet()
      const p = pots.pot(potId)
      const refused = pots.checkSealForecast(p, nowS())
      if (refused) throw new ActionError(refused)
      if (!p.pending) {
        await send(onStep, 'Ask for the sum of the forecasts', 1500)
        if (!p.pending) pots.sealForecast(p, nowS())
        emit()
      }
      await stepTo(onStep, 'decrypting', 2600, 'The Zama network opens the sum')
      await send(onStep, 'Post the crowd forecast', 1500)
      if (p.pending) pots.postForecast(p)
      done(onStep)
    },

    async scorePot(potId, onStep) {
      requireWallet()
      const p = pots.pot(potId)
      if (p.scored) throw new ActionError('This pot is already scored.')
      if (p.outcome === 'open') {
        if (state(p.marketId).market.outcome === 'open') throw new ActionError('The market is not resolved yet, so the pot cannot be scored.')
        await send(onStep, 'Take the market’s outcome', 1500)
        if (p.outcome === 'open') pots.sealScores(p, nowS())
        emit()
      }
      if (!p.scored) {
        await stepTo(onStep, 'decrypting', 2600, 'The Zama network opens the two sums')
        await send(onStep, 'Fix the scores', 1500)
        if (!p.scored) pots.postScores(p, nowS())
      }
      done(onStep)
    },

    async voidStaleScores(potId, onStep) {
      requireWallet()
      const p = pots.pot(potId)
      const refused = pots.checkVoidScores(p, nowS())
      if (refused) throw new ActionError(refused)
      await send(onStep, 'Return the pot', 1500)
      if (!p.scored) pots.voidStaleScores(p, nowS())
      done(onStep)
    },

    async runScheduled(call, onStep) {
      requireWallet()
      await send(onStep, 'Run the scheduled call')
      governance.run(call.id)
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
    warp(seconds) {
      skipped += Math.max(0, Math.round(seconds))
      setClockOffset(skipped)
      tick()
      emit()
    },
    setPaused(on) {
      paused = on
      emit()
    },
    usdc: () => account.usdc,
    otherVotes(marketId, choices, round) {
      const { v } = voteOf(state(marketId), round)
      for (const choice of choices) {
        const who = traders.find((t) => !v.ballots.has(t))
        if (who) v.ballots.set(who, choice === 'yes' ? 1 : choice === 'no' ? 2 : 3)
      }
      emit()
    },
    askCount(marketId, round) {
      const s = state(marketId)
      const { c, v } = voteOf(s, round)
      s.keeper = false
      sealVote(c, v, nowS())
      emit()
    },
    askScores(potId) {
      const p = pots.pot(potId)
      state(p.marketId).keeper = false
      pots.sealScores(p, nowS())
      emit()
    },
    otherForecasts(potId, percents) {
      const p = pots.pot(potId)
      percents.forEach((percent, k) => pots.commit(p, traders[(potId * 5 + p.items.length + k) % traders.length], BigInt(Math.round(percent * 100)), nowS()))
      emit()
    },
    setFeedPrice(feed, price) {
      const f = feedByAddress(feed)
      if (f) {
        f.price = price
        f.updatedAt = nowS()
      }
      emit()
    },
  }

  return Object.assign(api, { mock })
}

/** The instance the app uses. */
export const api: MockApi = createMockApi()

if (typeof window !== 'undefined') {
  ;(window as unknown as { __veiledMock?: MockControls }).__veiledMock = api.mock
}
