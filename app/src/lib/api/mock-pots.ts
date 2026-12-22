// Evidence pots on the in-memory chain. It follows contracts/src/EvidencePots.sol: a pot belongs to a market and has
// a prior, fixed when it opens; an item is a sealed forecast with a stake; only the sum of all forecasts is ever
// opened (three new ones at least, once per epoch); when the market resolves, two more sums fix one payment rule and
// every item is paid by it, against the prior. A pot that fewer than three forecasts joined is not scored at all.
// Forecasts are plain numbers here that nothing outside this file reads, except through a handle its sender may decrypt.
import { reasonsStore } from '../reasons'
import { ActionError, NO_HANDLE, POT_LIMITS } from './types'
import type { Address, BoardEntry, Handle, Hex, NewPotInput, Outcome, Pot, PotItem, Sealed } from './types'

const BPS = 10_000n
const SCALE = 100_000_000n

export interface PotsHost {
  seal(value: bigint): Handle
  sealedView(handle: Handle): Sealed
  /** The hash a reasons text is committed with (the mock's stand-in for keccak256). */
  hash(text: string): Hex
  market(id: number): { price: number; outcome: Outcome; tradingEnds: number; paused: boolean } | undefined
}

interface Item {
  sender: Address
  sentAt: number
  reasonsHash?: Hex
  /** Another sender's text, which they publish after the cutoff. The wallet's own is in this browser's storage. */
  text?: string
  published?: string
  forecastOpened: boolean
  claimed: boolean
  forecast: bigint
  handle: Handle
  paidHandle: Handle
}

export interface PotState {
  id: number
  marketId: number
  opener: Address
  stake: bigint
  fee: bigint
  cutoff: number
  epoch: number
  /** What every forecast is scored against, in basis points. */
  prior: bigint
  subsidy: bigint
  funded: bigint
  fundedBy: Map<string, bigint>
  items: Item[]
  /** How many items the last sum that was asked for holds, and when it was asked for. */
  opened: number
  openedAt: number
  pending?: { items: number; sum: bigint; seconds: number }
  forecast: bigint
  forecastItems: number
  outcome: Outcome
  scoresAskedAt?: number
  scored: boolean
  scoredAt?: number
  /** Settled without scores: every stake and the whole subsidy go back. */
  returned?: 'invalid' | 'few' | 'stale'
  gainMul: bigint
  lossMul: bigint
  gains: bigint
}

const fail = (message: string): never => {
  throw new ActionError(message)
}

/** The sizes of an item's credit for each outcome, and whether the forecast is above the prior (EvidencePots._credits). */
function credits(f: bigint, m: bigint) {
  const abs = (v: bigint) => (v < 0n ? -v : v)
  return {
    up: f > m,
    yesMag: abs((BPS - m) * (BPS - m) - (BPS - f) * (BPS - f)),
    noMag: abs(m * m - f * f),
  }
}

export function createMockPots(host: PotsHost) {
  const pots = new Map<number, PotState>()
  let nextId = 1
  /** Forfeits and unspent fees of earlier pots. Only the governor can move it into a pot. */
  let seed = 0n

  const pot = (id: number): PotState => pots.get(id) ?? fail('There is no such pot.')
  const item = (p: PotState, index: number): Item => p.items[index] ?? fail('There is no such forecast in this pot.')

  function addFunds(p: PotState, who: Address, amount: bigint) {
    p.subsidy += amount
    p.funded += amount
    p.fundedBy.set(who.toLowerCase(), (p.fundedBy.get(who.toLowerCase()) ?? 0n) + amount)
  }

  /** What `open` would refuse, as a sentence; undefined when the pot can be opened. */
  function checkOpen(input: NewPotInput, at: number): string | undefined {
    const k = host.market(input.marketId)
    if (!k) return 'This market does not exist.'
    if (k.paused) return 'New pots are paused.'
    if (k.outcome !== 'open') return 'This market is resolved. A pot can only be opened while its market is open.'
    if (input.cutoff <= at) return 'The cutoff has to be in the future.'
    if (input.cutoff > k.tradingEnds) return 'The cutoff cannot be later than the end of trading.'
    if (input.stake < POT_LIMITS.minStake || input.stake > POT_LIMITS.maxStake) return 'The stake has to be between 1 and 500 USDC.'
    if (input.fee * POT_LIMITS.minFeeDivisor < input.stake || input.fee > input.stake / POT_LIMITS.maxFeeDivisor) return 'The fee has to be between 1% and 10% of the stake.'
    const prior = Math.round(input.prior * 10_000)
    if (!(prior >= POT_LIMITS.minPriorBps && prior <= POT_LIMITS.maxPriorBps)) return 'The prior has to be between 1% and 99%.'
    if (input.epochSeconds < POT_LIMITS.minEpochSeconds || input.epochSeconds > POT_LIMITS.maxEpochSeconds) return 'The crowd forecast can be opened once a minute at most, and once a week at least.'
    if (input.subsidy < input.stake) return 'The subsidy has to be at least one stake.'
    return undefined
  }

  function open(input: NewPotInput, opener: Address, at: number): PotState {
    const refused = checkOpen(input, at)
    if (refused) fail(refused)
    const p: PotState = {
      id: nextId++,
      marketId: input.marketId,
      opener,
      stake: input.stake,
      fee: input.fee,
      cutoff: input.cutoff,
      epoch: input.epochSeconds,
      prior: BigInt(Math.round(input.prior * 10_000)),
      subsidy: 0n,
      funded: 0n,
      fundedBy: new Map(),
      items: [],
      opened: 0,
      openedAt: 0,
      forecast: 0n,
      forecastItems: 0,
      outcome: 'open',
      scored: false,
      gainMul: 0n,
      lossMul: 0n,
      gains: 0n,
    }
    pots.set(p.id, p)
    addFunds(p, opener, input.subsidy)
    return p
  }

  function checkFund(p: PotState, amount: bigint, at: number): string | undefined {
    if (host.market(p.marketId)?.paused) return 'Adding to a pot is paused.'
    if (at >= p.cutoff) return 'This pot no longer takes subsidy: its cutoff has passed.'
    if (amount <= 0n) return 'Enter an amount.'
    return undefined
  }

  function checkCommit(p: PotState, at: number): string | undefined {
    const k = host.market(p.marketId)
    if (k?.paused) return 'New forecasts are paused.'
    if (at >= p.cutoff) return 'This pot no longer takes forecasts: its cutoff has passed.'
    if (!k || k.outcome !== 'open') return 'This pot no longer takes forecasts: its market has resolved.'
    return undefined
  }

  /** Adds an item. A forecast above 100% counts as the pot's prior: it earns and loses nothing. */
  function commit(p: PotState, sender: Address, bps: bigint, at: number, reasons?: { hash: Hex; text?: string }): number {
    const refused = checkCommit(p, at)
    if (refused) fail(refused)
    const forecast = bps <= BPS ? bps : p.prior
    p.subsidy += p.fee
    p.items.push({
      sender,
      sentAt: at,
      reasonsHash: reasons?.hash,
      text: reasons?.text,
      forecastOpened: false,
      claimed: false,
      forecast,
      handle: host.seal(forecast),
      paidHandle: NO_HANDLE,
    })
    return p.items.length - 1
  }

  function publishReasons(p: PotState, index: number, text: string, at: number) {
    if (at < p.cutoff) fail('Reasons can be published once the pot’s cutoff has passed.')
    const it = item(p, index)
    if (!it.reasonsHash) fail('This forecast was sent without reasons.')
    if (it.published !== undefined) fail('These reasons are already published.')
    if (new TextEncoder().encode(text).length > POT_LIMITS.maxReasonsBytes || host.hash(text) !== it.reasonsHash) {
      fail('This is not the text the forecast was sent with. Not one character may differ.')
    }
    it.published = text
  }

  function openForecast(p: PotState, index: number, who: Address, at: number) {
    if (at < p.cutoff) fail('A forecast can be opened once the pot’s cutoff has passed.')
    const it = item(p, index)
    if (it.sender.toLowerCase() !== who.toLowerCase()) fail('Only its sender can open a forecast.')
    if (it.forecastOpened) fail('This forecast is already open.')
    it.forecastOpened = true
  }

  /** What `sealForecast` would refuse, as a sentence. */
  function checkSealForecast(p: PotState, at: number): string | undefined {
    if (p.pending) return undefined
    if (p.items.length - p.opened < POT_LIMITS.minCrowd) {
      const missing = POT_LIMITS.minCrowd - (p.items.length - p.opened)
      return `The crowd forecast opens when three forecasts that no earlier sum held have joined. ${missing} more ${missing === 1 ? 'is' : 'are'} needed.`
    }
    if (at < p.openedAt + p.epoch) return 'It is too early: the crowd forecast was opened less than an epoch ago.'
    return undefined
  }

  function sealForecast(p: PotState, at: number, seconds = 5) {
    const refused = checkSealForecast(p, at)
    if (refused) fail(refused)
    if (p.pending) return
    p.opened = p.items.length
    p.openedAt = at
    p.pending = { items: p.items.length, sum: p.items.reduce((s, it) => s + it.forecast, 0n), seconds }
  }

  function postForecast(p: PotState) {
    if (!p.pending) fail('No sum is waiting to be posted.')
    const pending = p.pending!
    p.forecast = pending.sum / BigInt(pending.items)
    p.forecastItems = pending.items
    p.pending = undefined
  }

  /** Fixes how items are paid, and moves what nobody can claim to the seed (EvidencePots._score). */
  function score(p: PotState, pos: bigint, neg: bigint, at: number) {
    p.scored = true
    p.scoredAt = at
    const unit = (p.stake << 32n) / SCALE
    let gains = (p.stake * pos) / SCALE
    let gainMul = unit
    if (gains > p.subsidy) {
      gainMul = (unit * p.subsidy) / gains
      gains = p.subsidy
    }
    p.gainMul = gainMul
    p.lossMul = unit
    p.gains = gains
    const lost = (p.stake * neg) / SCALE
    const slack = 2n * BigInt(p.items.length)
    const forfeits = lost > slack ? lost - slack : 0n
    const unfunded = p.subsidy > 0n ? ((p.subsidy - p.funded) * (p.subsidy - gains)) / p.subsidy : 0n
    seed += forfeits + unfunded
  }

  /**
   * Takes the market's outcome. An INVALID market, or a pot that fewer than three forecasts joined, is settled at
   * once and without scores: no sum is opened, and every stake and the whole subsidy go back.
   */
  function sealScores(p: PotState, at: number) {
    if (p.outcome !== 'open') fail('This pot has already taken its market’s outcome.')
    const outcome = host.market(p.marketId)?.outcome ?? 'open'
    if (outcome === 'open') fail('The market is not resolved yet, so the pot cannot be scored.')
    p.outcome = outcome
    if (outcome === 'invalid' || p.items.length < POT_LIMITS.minCrowd) {
      p.returned = outcome === 'invalid' ? 'invalid' : 'few'
      return score(p, 0n, 0n, at)
    }
    p.scoresAskedAt = at
  }

  function postScores(p: PotState, at: number) {
    if (p.scoresAskedAt === undefined || p.scored) fail('This pot is already scored.')
    let pos = 0n
    let neg = 0n
    for (const it of p.items) {
      const c = credits(it.forecast, p.prior)
      const mag = p.outcome === 'yes' ? c.yesMag : c.noMag
      const gained = p.outcome === 'yes' ? c.up : !c.up
      if (gained) pos += mag
      else neg += mag
    }
    score(p, pos, neg, at)
  }

  /** What `voidStaleScores` would refuse, as a sentence. */
  function checkVoidScores(p: PotState, at: number): string | undefined {
    if (p.scored) return 'This pot is already settled.'
    if (p.scoresAskedAt === undefined) return 'The sums that fix this pot’s payments have not been asked for yet.'
    if (at < p.scoresAskedAt + POT_LIMITS.staleAfterSeconds) return 'This pot can be returned once its sums have been missing for a day.'
    return undefined
  }

  /** Settles a pot whose scoring sums never came back: every stake and the whole subsidy go back. */
  function voidStaleScores(p: PotState, at: number) {
    const refused = checkVoidScores(p, at)
    if (refused) fail(refused)
    p.returned = 'stale'
    score(p, 0n, 0n, at)
  }

  /** Pays an item: every item makes the same call, and the amount is confidential whether it gained or lost. */
  function claim(p: PotState, index: number, at: number): { sender: Address; amount: bigint } {
    if (!p.scored) fail('This pot has not been scored yet.')
    const it = item(p, index)
    if (it.claimed) fail('This forecast has already been paid.')
    if (it.reasonsHash && it.published === undefined && at < (p.scoredAt ?? at) + POT_LIMITS.reasonsGraceSeconds) {
      fail('This forecast came with written reasons. It is paid once they are published, or 30 days after the pot was scored.')
    }
    it.claimed = true
    let amount = p.stake
    if (!p.returned) {
      const c = credits(it.forecast, p.prior)
      const yes = p.outcome === 'yes'
      const mag = yes ? c.yesMag : c.noMag
      const gained = yes ? c.up : !c.up
      amount = gained ? ((mag * p.gainMul) >> 32n) + p.stake : p.stake - ((mag * p.lossMul) >> 32n)
    }
    it.paidHandle = host.seal(amount)
    return { sender: it.sender, amount }
  }

  /** Returns a funder's share of the subsidy the items did not gain. */
  function refund(p: PotState, funder: Address): bigint {
    if (!p.scored) fail('This pot has not been scored yet.')
    const put = p.fundedBy.get(funder.toLowerCase()) ?? 0n
    if (put === 0n) fail('This wallet has nothing to take back from this pot.')
    p.fundedBy.set(funder.toLowerCase(), 0n)
    return (put * (p.subsidy - p.gains)) / p.subsidy
  }

  // ---- views ----

  function view(p: PotState, me?: Address): Pot {
    return {
      id: p.id,
      marketId: p.marketId,
      opener: p.opener,
      stake: p.stake,
      fee: p.fee,
      cutoff: p.cutoff,
      epochSeconds: p.epoch,
      prior: Number(p.prior) / 10_000,
      subsidy: p.subsidy,
      items: p.items.length,
      crowd: p.forecastItems > 0 ? { mean: Number(p.forecast) / 10_000, items: p.forecastItems, ...(p.pending ? {} : { asOf: p.openedAt }) } : undefined,
      opening: !!p.pending,
      unopened: p.items.length - p.opened,
      nextOpeningAt: p.openedAt + p.epoch,
      outcome: p.outcome,
      scoring: p.scoresAskedAt !== undefined && !p.scored,
      scoresAskedAt: p.scoresAskedAt,
      scored: p.scored,
      scoredAt: p.scoredAt,
      gains: p.scored ? p.gains : undefined,
      returned: p.returned,
      fundedByMe: me ? (p.fundedBy.get(me.toLowerCase()) ?? 0n) : 0n,
    }
  }

  function itemView(p: PotState, index: number): PotItem {
    const it = p.items[index]!
    return {
      potId: p.id,
      index,
      sender: it.sender,
      sentAt: it.sentAt,
      reasonsHash: it.reasonsHash,
      reasonsPublished: it.published !== undefined,
      forecastOpened: it.forecastOpened,
      claimed: it.claimed,
      forecast: host.sealedView(it.handle),
      paid: host.sealedView(it.paidHandle),
      reasonsHere: reasonsStore.get(it.reasonsHash),
    }
  }

  const board = (p: PotState): BoardEntry[] =>
    p.items.flatMap((it, index) =>
      it.published !== undefined || it.forecastOpened
        ? [{ potId: p.id, index, sender: it.sender, sentAt: it.sentAt, reasons: it.published, forecast: it.forecastOpened ? Number(it.forecast) / 10_000 : undefined, forecastOpened: it.forecastOpened }]
        : [],
    )

  /**
   * The keeper's part for one pot, and what other senders do by themselves: the crowd forecast is opened when it
   * can be, the others publish their reasons after the cutoff, the pot is scored once its market has an outcome and
   * the others' items are paid. Returns whether anything changed.
   */
  function step(p: PotState, at: number, keeper: boolean, me: Address): boolean {
    let changed = false
    if (at >= p.cutoff) {
      for (const it of p.items) {
        if (it.text !== undefined && it.published === undefined) {
          it.published = it.text
          changed = true
        }
      }
    }
    if (!keeper) return changed
    if (p.pending) {
      if (at >= p.openedAt + p.pending.seconds) {
        postForecast(p)
        changed = true
      }
    } else if (!checkSealForecast(p, at)) {
      sealForecast(p, at)
      changed = true
    }
    const outcome = host.market(p.marketId)?.outcome ?? 'open'
    if (p.outcome === 'open' && outcome !== 'open') {
      sealScores(p, at)
      changed = true
    } else if (p.scoresAskedAt !== undefined && !p.scored && at >= p.scoresAskedAt + 5) {
      postScores(p, at)
      changed = true
    }
    if (p.scored) {
      p.items.forEach((it, index) => {
        if (it.sender.toLowerCase() !== me.toLowerCase() && !it.claimed && (!it.reasonsHash || it.published !== undefined)) {
          claim(p, index, at)
          changed = true
        }
      })
    }
    return changed
  }

  return {
    pots,
    pot,
    item,
    open,
    checkOpen,
    checkFund,
    checkCommit,
    checkSealForecast,
    addFunds,
    commit,
    publishReasons,
    openForecast,
    sealForecast,
    postForecast,
    sealScores,
    postScores,
    checkVoidScores,
    voidStaleScores,
    claim,
    refund,
    view,
    itemView,
    board,
    step,
    ofMarket: (marketId: number) => [...pots.values()].filter((p) => p.marketId === marketId),
    seed: () => seed,
  }
}
