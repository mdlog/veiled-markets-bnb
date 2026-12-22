// The wallet's part in court questions: its ballots in the first vote and in the second vote of a disputed count,
// what it can claim for each once the court has said its last word, a dispute bond that is owed back, and a reward
// it added to a vote that was refunded.
import { ArrowRight } from 'lucide-react'
import { Link } from 'react-router-dom'
import { api, type Market, type MyVote, type VoteRound } from '@/lib/api'
import { courtClaims, courtStage, lastWord, roundOf, WORD, type CourtQuestion } from '@/lib/court'
import { formatUsdc } from '@/lib/format'
import { statusOf } from '@/lib/market'
import { ActionButton } from '../ActionButton'
import { SealedValue } from '../SealedValue'
import { StatusBadge } from '../ui/StatusBadge'

const choiceWord = (v: bigint) => (v === 1n ? 'YES' : v === 2n ? 'NO' : 'INVALID')
const NAME: Record<VoteRound, string> = { first: 'First vote', second: 'Second vote' }

function VoteLine({ market, r, round, vote, final }: { market: Market; r: CourtQuestion; round: VoteRound; vote: MyVote; final: boolean }) {
  const v = roundOf(r, round)
  if (!v || !vote.voted) return null
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-2.5" data-testid="court-claim" data-round={round}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-xs font-semibold text-surface-100">{NAME[round]}</span>
        <SealedValue sealed={vote.choice} contract="court" label={`your ballot in the ${NAME[round].toLowerCase()}`} size="sm" format={choiceWord} showHandle={false} />
        <span className="text-xs text-muted">bond {formatUsdc(v.bond)}</span>
      </div>
      {vote.claimed ? (
        <span className="text-xs text-muted">Claimed</span>
      ) : final ? (
        <ActionButton variant="primary" size="sm" action={(onStep) => api.claimVote(market, onStep, round)} doneLabel="Claimed">
          {v.tally?.refunded ? `Take back the bond` : 'Claim'}
        </ActionButton>
      ) : (
        <span className="text-xs text-muted">Pays after the court’s last word</span>
      )}
    </li>
  )
}

function Row({ market, mine, wallet, now }: { market: Market; mine: (MyVote & { second?: MyVote }) | undefined; wallet: string; now: number }) {
  const r = market.resolver
  if (r.kind !== 'court') return null
  const claims = courtClaims(market, mine, wallet, now)
  const disputer = r.disputer?.toLowerCase() === wallet.toLowerCase()
  const voted = !!mine?.voted || !!mine?.second?.voted
  if (!voted && !disputer && claims.rewards.length === 0) return null
  const word = lastWord(r, now)
  const status = statusOf(market, now)
  return (
    <li className="glass-card p-4 sm:p-5" data-testid="court-row" data-stage={courtStage(r, now)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <Link to={`/market/${market.id}#resolution`} className="line-clamp-2 text-sm font-medium text-white hover:text-brand-300">
            {market.question}
          </Link>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <StatusBadge label={status.label} tone={status.tone} />
            <span className="text-xs text-muted">{word ? `The court’s last word: ${WORD[word]}` : 'No last word yet: nobody is paid before it'}</span>
          </div>
        </div>
        <Link to={`/market/${market.id}#resolution`} className="inline-flex items-center gap-1 text-xs font-semibold text-brand-400 hover:text-brand-300">
          Open
          <ArrowRight className="h-3 w-3" />
        </Link>
      </div>
      <ul className="mt-2 divide-y divide-white/[0.04]">
        {mine && <VoteLine market={market} r={r} round="first" vote={mine} final={!!word} />}
        {mine?.second && <VoteLine market={market} r={r} round="second" vote={mine.second} final={!!word} />}
        {disputer && (
          <li className="flex flex-wrap items-center justify-between gap-3 py-2.5" data-testid="court-bond" data-bond={r.disputeBondState}>
            <span className="text-xs text-surface-100">
              <span className="font-semibold">Your dispute bond</span> <span className="text-muted">· {formatUsdc(r.disputeBond)}</span>
            </span>
            {r.disputeBondState === 'owed' ? (
              <ActionButton variant="primary" size="sm" action={(onStep) => api.reclaimDispute(market, onStep)} doneLabel="Returned">
                Take back {formatUsdc(r.disputeBond)}
              </ActionButton>
            ) : (
              <span className="text-xs text-muted">
                {r.disputeBondState === 'returned' ? 'Returned to you' : r.disputeBondState === 'forfeited' ? 'Went to the winning voters' : 'Held until the second vote is counted'}
              </span>
            )}
          </li>
        )}
        {claims.rewards.map((round) => {
          const given = (round === 'first' ? mine : mine?.second)?.rewardGiven ?? 0n
          return (
            <li key={round} className="flex flex-wrap items-center justify-between gap-3 py-2.5" data-testid="court-reward">
              <span className="text-xs text-surface-100">
                <span className="font-semibold">Your reward for the {NAME[round].toLowerCase()}</span> <span className="text-muted">· that vote was refunded</span>
              </span>
              <ActionButton variant="secondary" size="sm" action={(onStep) => api.reclaimCourtReward(market, onStep, round)} doneLabel="Taken back">
                Take back {formatUsdc(given)}
              </ActionButton>
            </li>
          )
        })}
      </ul>
    </li>
  )
}

/** Every court question the wallet has a ballot, a dispute bond or a refundable reward in. Nothing is rendered when there is none. */
export function CourtClaims({ markets, now }: { markets: Market[]; now: number }) {
  const wallet = api.useWallet()
  const courts = markets.filter((m) => m.resolver.kind === 'court')
  const votes = api.useMyVotes(courts).data
  if (!wallet.address || !votes) return null
  const address = wallet.address
  const rows = courts.filter((m) => {
    const mine = votes[m.id]
    const r = m.resolver
    return mine?.voted || mine?.second?.voted || (mine?.rewardGiven ?? 0n) > 0n || (mine?.second?.rewardGiven ?? 0n) > 0n || (r.kind === 'court' && r.disputer?.toLowerCase() === address.toLowerCase())
  })
  if (rows.length === 0) return null
  return (
    <section aria-labelledby="court-title" data-testid="court-claims">
      <h2 id="court-title" className="mb-1 font-display text-2xl text-white">
        Court votes
      </h2>
      <p className="mb-3 text-sm text-text">
        Your ballots in both votes of a question, and what they pay. A claim works once the court has said its last word: after the dispute window, or after the second vote.
      </p>
      <ul className="grid gap-3">
        {rows.map((m) => (
          <Row key={m.id} market={m} mine={votes[m.id]} wallet={address} now={now} />
        ))}
      </ul>
    </section>
  )
}
