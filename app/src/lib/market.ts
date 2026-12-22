// What the screens derive from a market's public record: where it is in its life, how to label it, how to list it.
import type { Batch, Market } from '@/lib/api'
import { courtStage } from '@/lib/court'
import { formatDuration } from '@/lib/format'

export type Phase = 'trading' | 'waiting' | 'voting' | 'resolved'

export function phaseOf(m: Market, now: number): Phase {
  if (m.outcome !== 'open') return 'resolved'
  if (now < m.tradingEnds) return 'trading'
  if (m.resolver.kind === 'court') {
    // either vote of the court: the first, or the second that a dispute opened
    const stage = courtStage(m.resolver, now)
    if (stage === 'voting' || stage === 'second-voting') return 'voting'
  }
  return 'waiting'
}

export type StatusTone = 'yes' | 'no' | 'gold' | 'warn' | 'muted'

export function statusOf(m: Market, now: number): { label: string; tone: StatusTone } {
  const phase = phaseOf(m, now)
  if (phase === 'resolved') {
    if (m.outcome === 'yes') return { label: 'Resolved YES', tone: 'yes' }
    if (m.outcome === 'no') return { label: 'Resolved NO', tone: 'no' }
    return { label: 'Invalid', tone: 'warn' }
  }
  if (phase === 'trading') return { label: 'Open', tone: 'yes' }
  if (phase === 'voting') return { label: m.resolver.kind === 'court' && m.resolver.second ? 'Disputed: second vote' : 'Court is voting', tone: 'gold' }
  // After its time a price market still waits: the feed has to report once more before the answer can be proved.
  if (m.resolver.kind === 'chainlink') return { label: now < m.resolver.resolveTime ? 'Waiting for its time' : 'Waiting for the feed', tone: 'warn' }
  return { label: COURT_WAITING[courtStage(m.resolver, now)], tone: 'warn' }
}

// A count is not the answer at once: it can be disputed for a while, and a disputed count waits for its second vote.
const COURT_WAITING: Record<ReturnType<typeof courtStage>, string> = {
  before: 'Voting opens soon',
  voting: 'Court is voting',
  counting: 'Counting the votes',
  provisional: 'Counted, open to dispute',
  'second-voting': 'Disputed: second vote',
  'second-counting': 'Counting the second vote',
  final: 'Final, resolving',
}

export const resolverName = (m: Market) => (m.resolver.kind === 'chainlink' ? 'Chainlink price' : 'Sealed court')

/** The next moment that matters, in words: "Trading ends in 2d 4h". */
export function nextMoment(m: Market, now: number): { label: string; at: number } | null {
  const phase = phaseOf(m, now)
  if (phase === 'resolved') return null
  if (phase === 'trading') return { label: 'Trading ends in', at: m.tradingEnds }
  if (m.resolver.kind === 'chainlink') return now < m.resolver.resolveTime ? { label: 'Feed is read in', at: m.resolver.resolveTime } : null
  const r = m.resolver
  const stage = courtStage(r, now)
  if (stage === 'before') return { label: 'Voting opens in', at: r.votingOpens }
  if (stage === 'voting') return { label: 'Voting closes in', at: r.votingCloses }
  if (stage === 'provisional' && r.disputeUntil !== undefined) return { label: 'Open to dispute for', at: r.disputeUntil }
  if (stage === 'second-voting' && r.second) return { label: 'Second vote closes in', at: r.second.votingCloses }
  return null
}

/** "2d 4h left", "Ended", "Resolved". */
export function timeLeftLabel(m: Market, now: number): string {
  if (m.outcome !== 'open') return 'Resolved'
  const next = nextMoment(m, now)
  if (!next) return m.resolver.kind === 'chainlink' ? 'Waiting for the feed' : COURT_WAITING[courtStage(m.resolver, now)]
  const left = formatDuration(next.at - now)
  return phaseOf(m, now) === 'trading' ? `${left} left` : `${next.label} ${left}`
}

/** Seconds until the open batch can be sealed; null while it has no order (its clock has not started). */
export function sealsIn(m: Market, now: number): number | null {
  const b = m.openBatch
  if (b.traders === 0 || b.openedAt === 0) return null
  if (now >= m.tradingEnds) return 0
  return Math.max(0, b.openedAt + m.batchSeconds - now)
}

/** A sealed batch normally clears within seconds. After this long the app points at the manual step. */
export const SLOW_CLEAR_SECONDS = 45

export type MarketTab = 'all' | 'open' | 'price' | 'court' | 'resolved'
export const MARKET_TABS: { id: MarketTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'open', label: 'Open' },
  { id: 'price', label: 'Price rounds' },
  { id: 'court', label: 'Court' },
  { id: 'resolved', label: 'Resolved' },
]

export function inTab(m: Market, tab: MarketTab, now: number): boolean {
  switch (tab) {
    case 'all':
      return true
    case 'open':
      return phaseOf(m, now) === 'trading'
    case 'price':
      return m.resolver.kind === 'chainlink'
    case 'court':
      return m.resolver.kind === 'court'
    case 'resolved':
      return m.outcome !== 'open'
  }
}

export function matchesQuery(m: Market, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const hay = `${m.question} ${m.resolver.kind === 'chainlink' ? m.resolver.feed : 'court'} #${m.id}`.toLowerCase()
  return q.split(/\s+/).every((word) => hay.includes(word))
}

const PHASE_ORDER: Record<Phase, number> = { trading: 0, voting: 1, waiting: 2, resolved: 3 }

/** Open markets first (the one ending soonest on top), then those being decided, then resolved (newest first). */
export function sortMarkets(markets: Market[], now: number): Market[] {
  return [...markets].sort((a, b) => {
    const pa = phaseOf(a, now)
    const pb = phaseOf(b, now)
    if (pa !== pb) return PHASE_ORDER[pa] - PHASE_ORDER[pb]
    if (pa === 'resolved') return b.tradingEnds - a.tradingEnds
    return a.tradingEnds - b.tradingEnds
  })
}

/** What one share of each side pays, given the outcome. For INVALID both sides pay the last price. */
export function payoutPerShare(m: Market): { yes: number; no: number } | null {
  if (m.outcome === 'open') return null
  if (m.outcome === 'yes') return { yes: 1, no: 0 }
  if (m.outcome === 'no') return { yes: 0, no: 1 }
  return { yes: m.price, no: 1 - m.price }
}

/** The cleared batches, oldest first: the points of the price chart. */
export const clearedOnly = (batches: Batch[]) => batches.filter((b) => b.state === 'cleared' && b.price !== undefined)

export const VOID_REASON: Record<NonNullable<Batch['voidReason']>, string> = {
  'noise-fund-empty': 'The noise fund could not pay for its order, so the totals stayed sealed',
  'too-large': 'The batch was larger than the market allows',
  'price-out-of-range': 'It would have cleared outside 0.1% to 99.9%',
  stale: 'Its totals did not come back within a day',
  'market-ended': 'The market ended before it cleared',
}
