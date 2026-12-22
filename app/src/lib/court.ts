// What the screens derive from a court question's public record: where it is between the first ballot and the last
// word, what each count says, and what is left to do. A count is not the answer until the dispute window has passed
// with no dispute, or the second vote is counted.
import type { CourtTally, Market, MyVote, Resolver, VoteRound } from '@/lib/api'

export type CourtQuestion = Extract<Resolver, { kind: 'court' }>

/** Counts that have not come back this long after they were asked for can be given up by anyone (seconds). */
export const STALE_AFTER = 86_400

export type CourtStage =
  /** Voting has not opened. */
  | 'before'
  | 'voting'
  /** Voting is over and the count is not in. */
  | 'counting'
  /** Counted; the count can still be disputed. */
  | 'provisional'
  /** Disputed: the second vote is open. */
  | 'second-voting'
  /** Disputed: the second vote is over and its count is not in. */
  | 'second-counting'
  /** The court has said its last word. */
  | 'final'

export type Says = 'yes' | 'no' | 'invalid'

/** What a count says by itself. Undefined for a count that decided nothing (too few voters, a tie, counts that never came). */
export function saysOf(t: CourtTally): Says | undefined {
  if (t.refunded) return undefined
  if (t.yes > t.no && t.yes > t.invalid) return 'yes'
  if (t.no > t.yes && t.no > t.invalid) return 'no'
  return 'invalid'
}

/**
 * The court's last word, or undefined while there is none. The chain says it (`final`); it is also worked out from
 * the record, so that a screen is right in the seconds before the next read.
 */
export function lastWord(r: CourtQuestion, now: number): Says | undefined {
  if (r.final) return r.final
  if (!r.tally) return undefined
  const first = saysOf(r.tally) ?? 'invalid'
  if (r.second) {
    if (!r.second.tally) return undefined
    // a second vote that decided nothing leaves the first count standing
    return saysOf(r.second.tally) ?? first
  }
  return r.disputeUntil !== undefined && now >= r.disputeUntil ? first : undefined
}

export function courtStage(r: CourtQuestion, now: number): CourtStage {
  if (lastWord(r, now)) return 'final'
  if (r.second) return now < r.second.votingCloses && r.second.countAskedAt === undefined ? 'second-voting' : 'second-counting'
  if (r.tally) return 'provisional'
  if (now < r.votingOpens) return 'before'
  return now < r.votingCloses && r.countAskedAt === undefined ? 'voting' : 'counting'
}

/** How the last word came about. */
export type Verdict = 'undisputed' | 'confirmed' | 'overturned' | 'stands'

export function verdictOf(r: CourtQuestion, now: number): Verdict | undefined {
  const word = lastWord(r, now)
  if (!word || !r.tally) return undefined
  if (!r.second?.tally) return 'undisputed'
  const second = saysOf(r.second.tally)
  if (!second) return 'stands'
  // the court compares outcomes, and a first count that decided nothing stands as INVALID
  return second === (saysOf(r.tally) ?? 'invalid') ? 'confirmed' : 'overturned'
}

/** One vote of the question, by round. */
export function roundOf(r: CourtQuestion, round: VoteRound) {
  if (round === 'first') {
    return { questionId: r.questionId, votingOpens: r.votingOpens, votingCloses: r.votingCloses, bond: r.bond, reward: r.reward, voters: r.voters, tally: r.tally, countAskedAt: r.countAskedAt, share: r.share }
  }
  return r.second
}

/** When counts that were asked for can be given up; undefined when none are waiting. */
export function staleFrom(r: CourtQuestion, round: VoteRound): number | undefined {
  const v = roundOf(r, round)
  return v?.countAskedAt !== undefined && !v.tally ? v.countAskedAt + STALE_AFTER : undefined
}

export const WORD: Record<Says, string> = { yes: 'YES', no: 'NO', invalid: 'INVALID' }

/** What the wallet can still collect from a court question. */
export interface CourtClaims {
  /** Votes the wallet cast and can claim now. */
  claims: VoteRound[]
  /** Votes the wallet cast that pay only once the court has said its last word. */
  waiting: VoteRound[]
  /** Rewards the wallet added that a refund returns. */
  rewards: VoteRound[]
  /** The wallet disputed the count and its bond is owed back. */
  disputeBond: boolean
}

export function courtClaims(m: Market, mine: (MyVote & { second?: MyVote }) | undefined, wallet: string | undefined, now: number): CourtClaims {
  const out: CourtClaims = { claims: [], waiting: [], rewards: [], disputeBond: false }
  const r = m.resolver
  if (r.kind !== 'court' || !mine) return out
  const final = lastWord(r, now) !== undefined
  const rounds: [VoteRound, MyVote | undefined][] = [
    ['first', mine],
    ['second', mine.second],
  ]
  for (const [round, v] of rounds) {
    if (!v) continue
    if (v.voted && !v.claimed) (final ? out.claims : out.waiting).push(round)
    if (v.rewardGiven > 0n && roundOf(r, round)?.tally?.refunded) out.rewards.push(round)
  }
  out.disputeBond = r.disputeBondState === 'owed' && !!wallet && r.disputer?.toLowerCase() === wallet.toLowerCase()
  return out
}

export const hasCourtClaims = (c: CourtClaims) => c.claims.length > 0 || c.rewards.length > 0 || c.disputeBond
