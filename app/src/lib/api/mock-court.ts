// The sealed court of the in-memory chain: one question, its first vote, and the second vote a dispute opens.
// It follows contracts/src/resolvers/SealedCourt.sol step by step: a vote is closed, then counted; a first count can be
// disputed for a while; a disputed count waits for its second vote, whose count is the last word; nobody is paid
// before that. Ballots are plain numbers here that nothing outside this file reads.
import type { Address, CourtTally, Hex, Resolver, SecondVote } from './types'

export type Choice = 1 | 2 | 3 // 1 = YES, 2 = NO, anything else = INVALID
type Answer = 0 | Choice

/** The court's constants, as the contract and its deployment fix them. */
export const COURT = {
  bond: 5_000_000n,
  quorum: 3,
  /** How long a first count can be disputed. */
  disputeWindow: 86_400,
  /** A dispute costs this many times what the voters bonded (the quorum's worth at least), up to the ceiling. */
  disputeMultiple: 2n,
  disputeCeiling: 1_000_000_000n,
  /** A second vote's bond is this many first bonds. */
  secondVoteBonds: 2n,
  /** Counts that have not come back after this long can be given up by anyone. */
  staleAfter: 86_400,
} as const

export interface Vote {
  id: Hex
  opens: number
  closes: number
  bond: bigint
  reward: bigint
  /** Who added how much to the reward (they can take it back after a refund). */
  rewardFrom: Map<string, bigint>
  ballots: Map<Address, Choice>
  claimed: Set<string>
  /** Voting is closed and the two counts were asked for at this time. */
  sealedAt?: number
  /** How long the pretend decryption of the counts takes. */
  decryptSeconds: number
  outcome: Answer
  refunded: boolean
  refundReason?: 'quorum' | 'tie' | 'stale'
  yesVotes: number
  noVotes: number
  countedAt?: number
  share: bigint
  settled: boolean
}

export interface Court {
  first: Vote
  second?: Vote
  disputer?: Address
  disputeBond: bigint
  /** Where the disputer's bond is. 'first' and 'second': it joined that vote's pot. */
  bondTo: 'held' | 'owed' | 'returned' | 'first' | 'second'
}

export function newVote(id: Hex, opens: number, closes: number, bond: bigint, reward: bigint, decryptSeconds = 6): Vote {
  return {
    id,
    opens,
    closes,
    bond,
    reward,
    rewardFrom: new Map(),
    ballots: new Map(),
    claimed: new Set(),
    decryptSeconds,
    outcome: 0,
    refunded: false,
    yesVotes: 0,
    noVotes: 0,
    share: 0n,
    settled: false,
  }
}

const votesFor = (v: Vote, outcome: Answer): number =>
  outcome === 1 ? v.yesVotes : outcome === 2 ? v.noVotes : v.ballots.size - v.yesVotes - v.noVotes

/** Fixes what each winner of a vote is paid: the bonds, the reward and `extra`, split between them. */
function settle(c: Court, v: Vote, extra: bigint) {
  v.settled = true
  if (v.refunded) return
  const winners = votesFor(v, v.outcome)
  if (winners === 0) return // overturned with nobody right: the pot went to the second vote's winners
  let pot = BigInt(v.ballots.size) * v.bond + v.reward + extra
  if (v === c.first && c.bondTo === 'first') pot += c.disputeBond
  v.share = pot / BigInt(winners)
}

/** The second vote is counted: decides where the dispute bond and the first pot go, and what the last word is. */
function settleSecond(c: Court) {
  const p = c.first
  const s = c.second
  if (!s) return
  let extra = 0n
  if (s.refunded) {
    // no quorum or a tie: the second vote decided nothing, so the first count stands
    c.bondTo = p.refunded ? 'owed' : 'first'
  } else if (s.outcome === p.outcome) {
    c.bondTo = 'second'
    extra = c.disputeBond
  } else {
    c.bondTo = 'owed'
    if (!p.refunded && votesFor(p, s.outcome) === 0) extra = BigInt(p.ballots.size) * p.bond + p.reward
    p.outcome = s.outcome
  }
  settle(c, s, extra)
  settle(c, p, 0n)
}

function ended(c: Court, v: Vote, at: number) {
  v.countedAt = at
  if (v === c.second) settleSecond(c)
}

/** Closes a vote. Below the quorum that ends it at once, undecided; otherwise the two counts go off to be opened. */
export function sealVote(c: Court, v: Vote, at: number) {
  if (v.outcome !== 0 || v.sealedAt !== undefined) return
  if (v.ballots.size < COURT.quorum) {
    v.outcome = 3
    v.refunded = true
    v.refundReason = 'quorum'
    return ended(c, v, at)
  }
  v.sealedAt = at
}

/** Records the opened counts of a closed vote. */
export function countVote(c: Court, v: Vote, at: number) {
  if (v.outcome !== 0 || v.sealedAt === undefined) return
  let yes = 0
  let no = 0
  v.ballots.forEach((b) => (b === 1 ? yes++ : b === 2 ? no++ : 0))
  const invalid = v.ballots.size - yes - no
  v.yesVotes = yes
  v.noVotes = no
  if (yes > no && yes > invalid) v.outcome = 1
  else if (no > yes && no > invalid) v.outcome = 2
  else if (invalid > yes && invalid > no) v.outcome = 3
  else {
    // a tie decides nothing: INVALID, and everybody gets their money back
    v.outcome = 3
    v.refunded = true
    v.refundReason = 'tie'
  }
  ended(c, v, at)
}

/** Gives up on counts that never came back: the vote ends undecided and everything goes back. */
export function voidStale(c: Court, v: Vote, at: number) {
  v.outcome = 3
  v.refunded = true
  v.refundReason = 'stale'
  ended(c, v, at)
}

export function disputeBondOf(v: Vote): bigint {
  const voters = BigInt(Math.max(v.ballots.size, COURT.quorum))
  const amount = COURT.disputeMultiple * voters * v.bond
  return amount > COURT.disputeCeiling ? COURT.disputeCeiling : amount
}

/** Opens the second vote: at once, at twice the bond, for as long as the first vote ran (the window at least). */
export function openSecond(c: Court, id: Hex, who: Address, at: number): Vote {
  const p = c.first
  const length = Math.max(p.closes - p.opens, COURT.disputeWindow)
  c.second = newVote(id, at, at + length, p.bond * COURT.secondVoteBonds, 0n)
  c.disputer = who
  c.disputeBond = disputeBondOf(p)
  c.bondTo = 'held'
  return c.second
}

/** Whether the court has said its last word on the question. */
export function isFinal(c: Court, at: number): boolean {
  const p = c.first
  if (p.outcome === 0) return false
  if (c.second) return c.second.outcome !== 0
  return at >= (p.countedAt ?? 0) + COURT.disputeWindow
}

export const lastWord = (c: Court, at: number): 'yes' | 'no' | 'invalid' | undefined =>
  isFinal(c, at) ? (c.first.outcome === 1 ? 'yes' : c.first.outcome === 2 ? 'no' : 'invalid') : undefined

/** What a claim pays one voter of one vote: the bond in plain USDC after a refund, otherwise the share or nothing, confidentially. */
export function payout(c: Court, v: Vote, choice: Choice): { usdc: bigint; cusdc: bigint } {
  if (!v.settled) settle(c, v, 0n) // a question nobody disputed, at its first claim
  if (v.refunded) return { usdc: v.bond, cusdc: 0n }
  const won = v.outcome === 3 ? choice !== 1 && choice !== 2 : choice === v.outcome
  return { usdc: 0n, cusdc: won ? v.share : 0n }
}

function tallyOf(v: Vote): CourtTally | undefined {
  if (v.outcome === 0) return undefined
  if (v.refunded && v.refundReason !== 'tie') return { yes: 0, no: 0, invalid: 0, refunded: true, refundReason: v.refundReason }
  const tally: CourtTally = { yes: v.yesVotes, no: v.noVotes, invalid: v.ballots.size - v.yesVotes - v.noVotes, refunded: v.refunded }
  if (v.refunded) tally.refundReason = 'tie'
  return tally
}

const asked = (v: Vote) => (v.sealedAt !== undefined && v.outcome === 0 ? v.sealedAt : undefined)

/** The question as the screens read it (the lens's view, plus the court's own record). */
export function courtView(c: Court, address: Address, at: number): Resolver {
  const p = c.first
  const s = c.second
  const second: SecondVote | undefined = s && {
    questionId: s.id,
    votingOpens: s.opens,
    votingCloses: s.closes,
    bond: s.bond,
    reward: s.reward,
    voters: s.ballots.size,
    tally: tallyOf(s),
    countAskedAt: asked(s),
    share: s.share > 0n ? s.share : undefined,
  }
  return {
    kind: 'court',
    address,
    questionId: p.id,
    votingOpens: p.opens,
    votingCloses: p.closes,
    bond: p.bond,
    quorum: COURT.quorum,
    reward: p.reward,
    voters: p.ballots.size,
    tally: tallyOf(p),
    countAskedAt: asked(p),
    share: p.share > 0n ? p.share : undefined,
    disputeWindow: COURT.disputeWindow,
    disputeUntil: p.countedAt !== undefined ? p.countedAt + COURT.disputeWindow : undefined,
    disputeBond: s ? c.disputeBond : p.outcome !== 0 ? disputeBondOf(p) : 0n,
    disputer: c.disputer,
    disputeBondState: s ? (c.bondTo === 'first' || c.bondTo === 'second' ? 'forfeited' : c.bondTo) : undefined,
    second,
    final: lastWord(c, at),
  }
}
