// What the screens derive from an evidence pot's public record, and the scoring rule as the pots contract applies it
// (contracts/src/EvidencePots.sol): every forecast in a pot is scored against the pot's prior, a probability fixed
// when the pot opened.
import { POT_LIMITS } from '@/lib/api/types'
import type { Market, Pot, PotItem } from '@/lib/api/types'

const BPS = 10_000n
const SCALE = 100_000_000n

/**
 * What an item gets back for each outcome, before the subsidy's limit. With f the forecast and m the pot's prior,
 * both as fractions, an item above the prior gains stake × ((1 − m)² − (1 − f)²) if YES and loses stake × (f² − m²)
 * if NO; an item below the prior the reverse. Gains come from the subsidy and shrink for everybody if it runs out;
 * a loss is never more than the stake.
 */
export function forecastPayout(stake: bigint, percent: number, prior: number): { ifYes: bigint; ifNo: bigint } {
  const f = BigInt(Math.round(Math.min(100, Math.max(0, percent)) * 100))
  const m = BigInt(Math.round(Math.min(1, Math.max(0, prior)) * 10_000))
  const abs = (v: bigint) => (v < 0n ? -v : v)
  const yesMag = abs((BPS - m) * (BPS - m) - (BPS - f) * (BPS - f))
  const noMag = abs(m * m - f * f)
  const unit = (stake << 32n) / SCALE
  const part = (mag: bigint) => (mag * unit) >> 32n
  const up = f > m
  return {
    ifYes: up ? stake + part(yesMag) : stake - part(yesMag),
    ifNo: up ? stake - part(noMag) : stake + part(noMag),
  }
}

/** The prior a new pot proposes: the market's price, in whole basis points, inside the contract's range. */
export const proposedPrior = (price: number): number =>
  Math.min(POT_LIMITS.maxPriorBps, Math.max(POT_LIMITS.minPriorBps, Math.round(price * 10_000))) / 10_000

export type PotPhase =
  /** Takes forecasts and subsidy. */
  | 'open'
  /** Past its cutoff, or its market has stopped: waits for the market's outcome. */
  | 'closed'
  /** The two sums that fix the payments are being opened. */
  | 'scoring'
  | 'scored'
  /** Settled without scores: every stake and the whole subsidy go back. */
  | 'returned'

export function potPhase(pot: Pot, market: Market | undefined, now: number): PotPhase {
  if (pot.scored) return pot.returned ? 'returned' : 'scored'
  if (pot.scoring) return 'scoring'
  return now < pot.cutoff && (!market || market.outcome === 'open') ? 'open' : 'closed'
}

export const POT_PHASE: Record<PotPhase, string> = {
  open: 'Taking forecasts',
  closed: 'Closed, waiting for the outcome',
  scoring: 'Being scored',
  scored: 'Scored',
  returned: 'Not scored: stakes returned',
}

/** Why a pot was settled without scores, as a sentence. */
export const RETURNED: Record<NonNullable<Pot['returned']>, string> = {
  invalid: 'The market ended INVALID, so the pot was not scored. Every stake and the whole subsidy go back.',
  few: 'Fewer than three forecasts joined, so the pot was not scored and no sum was opened. Every stake and the whole subsidy go back.',
  stale: 'The sums that fix the payments did not come back within a day, so the pot was not scored. Every stake and the whole subsidy go back.',
}

/** Whether the crowd forecast can be opened now: a sum is waiting, or three new forecasts have joined and an epoch has passed. */
export const canOpenCrowd = (pot: Pot, now: number): boolean => pot.opening || (pot.unopened >= POT_LIMITS.minCrowd && now >= pot.nextOpeningAt)

/** Whether the pot can be scored now: its market has an outcome and the pot is not scored. */
export const canScore = (pot: Pot, market: Market | undefined): boolean => !pot.scored && !!market && market.outcome !== 'open'

/** From when anyone can return a pot whose scoring sums are missing; undefined while no sums are waiting. */
export const staleScoresFrom = (pot: Pot): number | undefined => (pot.scoring && pot.scoresAskedAt !== undefined ? pot.scoresAskedAt + POT_LIMITS.staleAfterSeconds : undefined)

/**
 * From when an item whose reasons were never published can be claimed anyway: 30 days after its pot was scored.
 * Undefined until the pot is scored.
 */
export const reasonsGraceEnds = (pot: Pot): number | undefined => (pot.scored && pot.scoredAt !== undefined ? pot.scoredAt + POT_LIMITS.reasonsGraceSeconds : undefined)

/** What stands between one of the wallet's forecasts and its payment. */
export type ItemStep = 'wait-cutoff' | 'publish' | 'wait-score' | 'claim' | 'claimed'

export function itemStep(item: PotItem, pot: Pot, now: number): ItemStep {
  if (item.claimed) return 'claimed'
  const needsReasons = !!item.reasonsHash && !item.reasonsPublished
  if (needsReasons) {
    if (now < pot.cutoff) return 'wait-cutoff'
    const grace = reasonsGraceEnds(pot)
    return grace !== undefined && now >= grace ? 'claim' : 'publish'
  }
  return pot.scored ? 'claim' : 'wait-score'
}

/** The pot whose crowd forecast a market's header shows: the one whose opened mean holds the most forecasts. */
export function leadPot(pots: Pot[]): Pot | undefined {
  return [...pots].sort((a, b) => (b.crowd?.items ?? 0) - (a.crowd?.items ?? 0) || b.items - a.items)[0]
}
