// A court question from its first ballot to its last word. The states, as the court contract has them:
//
//   voting  ->  voting over, count not opened  ->  counted: provisional, and open to dispute for a while
//           ->  (if disputed) a second vote at twice the bond, whose count is the last word  ->  final
//
// Nobody is paid before the last word, and the market shows no answer before it. Each state says what it is, what
// happens next, and what the wallet can do: vote, dispute, claim for either vote, take a dispute bond or a reward
// back, or end a vote whose counts never came.
import { Check, CircleDot, Gavel, Hourglass } from 'lucide-react'
import { useState } from 'react'
import { api, type CourtTally, type Market, type MyVote, type VoteRound } from '@/lib/api'
import { cn } from '@/lib/cn'
import { courtStage, lastWord, roundOf, saysOf, staleFrom, verdictOf, WORD, type CourtQuestion, type CourtStage, type Says } from '@/lib/court'
import { formatDateTime, formatDuration, formatUsdc } from '@/lib/format'
import { connectWallet } from '@/lib/wallet-ui'
import { ActionButton } from '../ActionButton'
import { AmountDialog } from '../AmountDialog'
import { SealedValue } from '../SealedValue'
import { Address } from '../ui/Address'
import { Fact, Notice, VisibilityTag } from '../ui/kit'

const CHOICES = [
  { id: 'yes', label: 'Yes', cls: 'border-yes-400/50 bg-yes-500/[0.12] text-yes-400' },
  { id: 'no', label: 'No', cls: 'border-no-400/50 bg-no-500/[0.12] text-no-400' },
  { id: 'invalid', label: 'Invalid', cls: 'border-warn/50 bg-warn/[0.1] text-warn' },
] as const

const choiceWord = (v: bigint) => (v === 1n ? 'YES' : v === 2n ? 'NO' : 'INVALID')
const ROUND_NAME: Record<VoteRound, string> = { first: 'first vote', second: 'second vote' }

// ---- where the question is -------------------------------------------------------------------------------------------

const STAGE_TEXT: Record<CourtStage, string> = {
  before: 'Voting has not opened',
  voting: 'Voting is open',
  counting: 'Voting is over. The count is being opened',
  provisional: 'Counted. The count can still be disputed',
  'second-voting': 'Disputed. The second vote is open',
  'second-counting': 'Disputed. The second vote is over and its count is being opened',
  final: 'The court has said its last word',
}

/** The road from the first ballot to the last word, with the place the question is at. */
function Road({ stage, disputed }: { stage: CourtStage; disputed: boolean }) {
  const steps = [
    { key: 'vote', label: 'Vote' },
    { key: 'count', label: 'Count' },
    { key: 'window', label: disputed ? 'Second vote' : 'Dispute window' },
    { key: 'final', label: 'Final' },
  ]
  const at = stage === 'before' || stage === 'voting' ? 0 : stage === 'counting' ? 1 : stage === 'final' ? 3 : 2
  return (
    <div className="mb-4 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3.5" data-testid="court-stage" data-stage={stage}>
      <ol className="flex items-center gap-1.5">
        {steps.map((s, i) => (
          <li key={s.key} className="flex min-w-0 flex-1 items-center gap-1.5">
            <span
              className={cn(
                'flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px] font-semibold',
                i < at ? 'border-yes/40 bg-yes/[0.12] text-yes' : i === at ? 'border-lamp/60 bg-lamp/[0.14] text-lamp' : 'border-white/[0.08] text-muted',
              )}
            >
              {i < at || stage === 'final' ? <Check aria-hidden className="h-3 w-3" strokeWidth={3} /> : i + 1}
            </span>
            <span className={cn('truncate text-[11px] font-medium', i === at ? 'text-white' : 'text-muted')}>{s.label}</span>
            {i < steps.length - 1 && <span aria-hidden className="h-px min-w-2 flex-1 bg-white/[0.08]" />}
          </li>
        ))}
      </ol>
      <p className="mt-2.5 flex items-center gap-2 text-xs font-medium text-surface-100">
        {stage === 'final' ? <Gavel aria-hidden className="h-3.5 w-3.5 text-yes" /> : stage === 'counting' || stage === 'second-counting' ? <Hourglass aria-hidden className="h-3.5 w-3.5 text-lamp" /> : <CircleDot aria-hidden className="h-3.5 w-3.5 text-lamp" />}
        {STAGE_TEXT[stage]}
      </p>
    </div>
  )
}

// ---- a count ---------------------------------------------------------------------------------------------------------

const REFUND_WHY: Record<NonNullable<CourtTally['refundReason']>, string> = {
  quorum: 'Too few people voted, so nothing was counted. Every voter gets the bond back, and a reward goes back to whoever added it.',
  tie: 'The count is a tie, so it decides nothing. Every voter gets the bond back, and a reward goes back to whoever added it.',
  stale: 'The counts did not come back within a day, so the vote was ended as undecided. Every voter gets the bond back, and a reward goes back to whoever added it.',
}

function Tally({ tally, title, note, testId }: { tally: CourtTally; title: string; note?: string; testId: string }) {
  const counted = !(tally.refunded && tally.refundReason !== 'tie')
  const total = Math.max(1, tally.yes + tally.no + tally.invalid)
  const rows = [
    { label: 'Yes', n: tally.yes, bar: 'bg-yes-400' },
    { label: 'No', n: tally.no, bar: 'bg-no-400' },
    { label: 'Invalid', n: tally.invalid, bar: 'bg-warn' },
  ]
  return (
    <div className="mt-4" data-testid={testId}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <p className="label-mono text-muted">{title}</p>
        {note && <p className="text-[11px] font-medium text-surface-100">{note}</p>}
      </div>
      {counted && (
        <ul className="space-y-1.5">
          {rows.map((row) => (
            <li key={row.label} className="flex items-center gap-3 text-xs">
              <span className="w-12 text-text">{row.label}</span>
              <span className="h-2 flex-1 overflow-hidden rounded-full bg-white/[0.05]">
                <span className={cn('block h-full rounded-full', row.bar)} style={{ width: `${(row.n / total) * 100}%` }} />
              </span>
              <span className="w-6 text-right font-mono tabular-nums text-white">{row.n}</span>
            </li>
          ))}
        </ul>
      )}
      {counted && !tally.refunded && (
        <p className="mt-2 text-[11px] leading-relaxed text-muted">Only the Yes and No counts are opened. The Invalid count is the number of voters less those two.</p>
      )}
      {tally.refunded && <p className="mt-2 text-xs leading-relaxed text-text">{REFUND_WHY[tally.refundReason ?? 'tie']}</p>}
    </div>
  )
}

// ---- voting ----------------------------------------------------------------------------------------------------------

function Ballot({ market, round, bond, closes, now }: { market: Market; round: VoteRound; bond: bigint; closes: number; now: number }) {
  const wallet = api.useWallet()
  const [choice, setChoice] = useState<'yes' | 'no' | 'invalid'>('yes')
  return (
    <div className="mt-4 rounded-xl border border-lamp/25 bg-lamp/[0.04] p-4" data-testid={round === 'first' ? 'ballot' : 'ballot-second'}>
      <div className="mb-2 flex items-center justify-between gap-3">
        <p className="text-sm font-semibold text-white">{round === 'first' ? 'Your ballot' : 'Your ballot in the second vote'}</p>
        <VisibilityTag kind="private" label="Sealed" />
      </div>
      <p className="mb-3 text-xs leading-relaxed text-text">
        Read the rules, check the source they name, then vote for what happened. Voting closes in {formatDuration(closes - now)}.
      </p>
      <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label={round === 'first' ? 'Your vote' : 'Your vote in the second vote'}>
        {CHOICES.map((c) => (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={choice === c.id}
            onClick={() => setChoice(c.id)}
            className={cn('rounded-xl border py-2.5 text-sm font-semibold transition-all duration-200', choice === c.id ? c.cls : 'border-white/[0.06] bg-white/[0.02] text-text hover:text-white')}
          >
            {c.label}
          </button>
        ))}
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-muted">
        Vote Invalid if the rules cannot be answered with Yes or No. The bond is {formatUsdc(bond)} in plain USDC{round === 'second' ? ', twice the bond of the first vote' : ''}. You get a share of the
        whole pot if you vote with the court’s last word, and nothing if you do not. What is public: that your wallet voted, and when. Not how. You can read your own ballot
        later, and you could show it to somebody else.
      </p>
      {!wallet.connected ? (
        <button type="button" onClick={() => connectWallet(wallet)} className="btn-primary mt-3 w-full text-sm">
          Connect wallet to vote
        </button>
      ) : (
        <ActionButton variant="primary" size="md" className="mt-3 w-full" wrapperClassName="w-full" action={(onStep) => api.vote(market, choice, onStep, round)} data-testid={round === 'first' ? 'cast-ballot' : 'cast-ballot-second'}>
          Cast a sealed ballot · bond {formatUsdc(bond)}
        </ActionButton>
      )}
    </div>
  )
}

/** The wallet's own ballot in one vote, and what it can claim for it. */
function MyBallot({ market, r, round, mine, word }: { market: Market; r: CourtQuestion; round: VoteRound; mine: MyVote; word: Says | undefined }) {
  const v = roundOf(r, round)
  if (!v || !mine.voted) return null
  const final = word !== undefined
  // What a winner of this vote is paid. The court fixes it when the second vote is counted, or, for a count nobody
  // disputed, at the first claim: until then it is worked out here the way the court will.
  const winners = v.tally && word ? (word === 'yes' ? v.tally.yes : word === 'no' ? v.tally.no : v.tally.invalid) : 0
  const share = v.share ?? (!r.second && winners > 0 ? (BigInt(v.voters) * v.bond + v.reward) / BigInt(winners) : undefined)
  return (
    <div className="mt-4 rounded-xl border border-lamp/25 bg-lamp/[0.04] p-4" data-testid={round === 'first' ? 'my-vote' : 'my-vote-second'}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-semibold text-white">Your ballot in the {ROUND_NAME[round]}</p>
        <SealedValue sealed={mine.choice} contract="court" label={`your ballot in the ${ROUND_NAME[round]}`} size="sm" format={choiceWord} />
      </div>
      {mine.claimed ? (
        <p className="mt-1.5 text-xs leading-relaxed text-text">You have claimed for this vote.</p>
      ) : !final ? (
        <p className="mt-1.5 text-xs leading-relaxed text-text" data-testid="claim-waits">
          {v.tally
            ? 'This vote is counted, but the court has not said its last word. Nobody is paid before that: you can claim once it has.'
            : 'Your ballot is in. Only you can read it. The count is opened after voting closes.'}
        </p>
      ) : (
        <>
          <p className="mt-1.5 text-xs leading-relaxed text-text">
            {v.tally?.refunded
              ? `This vote decided nothing, so it was refunded. Claim returns your bond of ${formatUsdc(v.bond)} in plain USDC.`
              : winners === 0
                ? `Nobody in this vote voted ${word ? WORD[word] : 'with the last word'}, so its pot went to the winners of the second vote. Claim pays nothing here.`
                : `Claim pays ${share ? formatUsdc(share) : 'a share of this vote’s pot'} to each voter of this vote who voted ${word ? WORD[word] : 'with the last word'}, and nothing to the others. It arrives as cUSDC whether you won or not, so the payment does not show which way you voted.`}
          </p>
          <ActionButton variant="primary" size="sm" className="mt-2.5" action={(onStep) => api.claimVote(market, onStep, round)} doneLabel="Claimed" data-testid={round === 'first' ? 'claim-vote' : 'claim-vote-second'}>
            Claim for the {ROUND_NAME[round]}
          </ActionButton>
        </>
      )}
    </div>
  )
}

/** A reward the wallet added to a vote that was then refunded. */
function RewardBack({ market, round, mine, refunded }: { market: Market; round: VoteRound; mine: MyVote | undefined; refunded: boolean }) {
  if (!mine || mine.rewardGiven === 0n || !refunded) return null
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3.5" data-testid="reward-back">
      <p className="min-w-0 flex-1 text-xs leading-relaxed text-text">
        You added {formatUsdc(mine.rewardGiven)} to the reward of the {ROUND_NAME[round]}. That vote was refunded, so the reward is yours to take back.
      </p>
      <ActionButton variant="secondary" size="sm" action={(onStep) => api.reclaimCourtReward(market, onStep, round)} doneLabel="Taken back">
        Take back {formatUsdc(mine.rewardGiven)}
      </ActionButton>
    </div>
  )
}

/** Counts that were asked for and have not come back: after a day anyone can end the vote as undecided. */
function StaleCount({ market, r, round, now }: { market: Market; r: CourtQuestion; round: VoteRound; now: number }) {
  const wallet = api.useWallet()
  const from = staleFrom(r, round)
  if (from === undefined) return null
  if (now < from) {
    return (
      <p className="mt-3 text-xs leading-relaxed text-muted" data-testid="count-waiting">
        The two counts of the {ROUND_NAME[round]} are being decrypted. That normally takes seconds. If they have not come back by {formatDateTime(from)}, anyone can end the
        vote as undecided, and every bond and the reward go back.
      </p>
    )
  }
  return (
    <Notice
      tone="warn"
      className="mt-3"
      title={`The counts of the ${ROUND_NAME[round]} have not come back for a day`}
      action={
        wallet.connected ? (
          <ActionButton variant="secondary" size="sm" action={(onStep) => api.voidStaleTally(market, onStep, round)} data-testid="void-stale-tally">
            End the vote as undecided
          </ActionButton>
        ) : (
          <button type="button" onClick={() => connectWallet(wallet)} className="btn-primary text-sm">
            Connect wallet
          </button>
        )
      }
    >
      Anyone can now end this vote as undecided. Every voter gets the bond back and the reward goes back to whoever added it.
      {round === 'second' ? ' The first count then stands.' : ' The question is then INVALID, unless somebody disputes that within the window.'}
    </Notice>
  )
}

// ---- the dispute -----------------------------------------------------------------------------------------------------

function DisputeOffer({ market, r, now }: { market: Market; r: CourtQuestion; now: number }) {
  const wallet = api.useWallet()
  const balances = api.useBalances().data
  if (!r.tally || r.disputeUntil === undefined) return null
  const says = saysOf(r.tally)
  const secondLength = Math.max(r.votingCloses - r.votingOpens, r.disputeWindow)
  const short = balances !== undefined && balances.usdc < r.disputeBond
  return (
    <div className="mt-4 rounded-xl border border-warn/30 bg-warn/[0.05] p-4" data-testid="dispute-offer">
      <p className="text-sm font-semibold text-white">
        This count says {says ? WORD[says] : 'nothing: the question would be INVALID'}. It is not the answer yet.
      </p>
      <p className="mt-1.5 text-xs leading-relaxed text-text" data-testid="dispute-until">
        Anyone can dispute it until {formatDateTime(r.disputeUntil)}: for another {formatDuration(r.disputeUntil - now)}. If nobody does, it becomes final then, the market
        resolves and voters are paid.
      </p>
      <dl className="mt-3 divide-y divide-white/[0.05] border-y border-white/[0.05]">
        <Fact label="Dispute bond">
          <span data-testid="dispute-bond">{formatUsdc(r.disputeBond)} (plain USDC)</span>
        </Fact>
        <Fact label="Second vote">
          opens at once · runs {formatDuration(secondLength)} · bond {formatUsdc(r.bond * 2n)} a voter
        </Fact>
      </dl>
      <p className="mt-3 text-xs leading-relaxed text-text">
        What happens to the bond: it comes back to you if the second vote changes the outcome. If the second vote confirms this count, its winners split your bond. If the
        second vote decides nothing (too few voters, or a tie), this count stands and your bond goes to its winners{r.tally.refunded ? '; but as this count decided nothing either, the bond would come back' : ''}.
        A count can be disputed once, and the second vote’s count is the last word.
      </p>
      {!wallet.connected ? (
        <button type="button" onClick={() => connectWallet(wallet)} className="btn-primary mt-3 text-sm">
          Connect wallet to dispute
        </button>
      ) : (
        <ActionButton variant="danger" size="md" className="mt-3" disabled={short} action={(onStep) => api.disputeCount(market, onStep)} data-testid="dispute-count">
          Dispute this count · bond {formatUsdc(r.disputeBond)}
        </ActionButton>
      )}
      {short && wallet.connected && <p className="mt-1.5 text-[11px] text-muted">You hold less plain USDC than the bond.</p>}
    </div>
  )
}

const BOND_TEXT = {
  held: 'The court holds it until the second vote is counted.',
  owed: 'The outcome changed, or neither vote decided anything, so it is owed back to the disputer.',
  returned: 'It has been returned to the disputer.',
  forfeited: 'The dispute did not change the outcome, so the bond went to the winning voters.',
} as const

function DisputeRecord({ market, r }: { market: Market; r: CourtQuestion }) {
  const wallet = api.useWallet()
  if (!r.second || !r.disputer) return null
  const state = r.disputeBondState ?? 'held'
  const mine = !!wallet.address && wallet.address.toLowerCase() === r.disputer.toLowerCase()
  return (
    <div className="mt-4 rounded-xl border border-warn/30 bg-warn/[0.05] p-4" data-testid="dispute-record" data-bond={state}>
      <p className="text-sm font-semibold text-white">The first count was disputed{mine ? ' by you' : ''}</p>
      <dl className="mt-2 divide-y divide-white/[0.05]">
        <Fact label="Disputer">
          <Address value={r.disputer} copy={false} />
        </Fact>
        <Fact label="Dispute bond">{formatUsdc(r.disputeBond)}</Fact>
      </dl>
      <p className="mt-2 text-xs leading-relaxed text-text">{BOND_TEXT[state]}</p>
      {state === 'owed' &&
        (wallet.connected ? (
          <ActionButton variant={mine ? 'primary' : 'secondary'} size="sm" className="mt-2.5" action={(onStep) => api.reclaimDispute(market, onStep)} doneLabel="Returned" data-testid="reclaim-dispute">
            {mine ? `Take back your bond of ${formatUsdc(r.disputeBond)}` : 'Send the bond back to the disputer'}
          </ActionButton>
        ) : (
          <p className="mt-2 text-[11px] text-muted">Any wallet can send it back. The money goes to the disputer.</p>
        ))}
    </div>
  )
}

// ---- the last word ---------------------------------------------------------------------------------------------------

function LastWord({ market, r, now }: { market: Market; r: CourtQuestion; now: number }) {
  const word = lastWord(r, now)
  const verdict = verdictOf(r, now)
  if (!word || !verdict) return null
  const how = {
    undisputed: r.tally?.refunded ? 'The vote decided nothing, and nobody disputed that within the window.' : 'Nobody disputed the count within the window.',
    confirmed: 'The second vote confirmed the first count.',
    overturned: 'The second vote overturned the first count.',
    stands: 'The second vote decided nothing, so the first count stands.',
  }[verdict]
  const tone = word === 'yes' ? 'border-yes/30 bg-yes/[0.06]' : word === 'no' ? 'border-no/30 bg-no/[0.06]' : 'border-warn/30 bg-warn/[0.06]'
  return (
    <div className={cn('mt-4 rounded-xl border p-4', tone)} data-testid="last-word" data-word={word} data-verdict={verdict}>
      <p className="flex items-center gap-2 text-sm font-semibold text-white">
        <Gavel aria-hidden className="h-4 w-4" />
        The court’s last word: {WORD[word]}
      </p>
      <p className="mt-1.5 text-xs leading-relaxed text-text">
        {how} Voters can claim now.
        {market.outcome === 'open' && ' The market has not taken the answer yet. The keeper does that within moments. If it does not, the step is under “Keeper offline?” below.'}
      </p>
    </div>
  )
}

// ---- the panel -------------------------------------------------------------------------------------------------------

export function CourtResolution({ market, r, now }: { market: Market; r: CourtQuestion; now: number }) {
  const wallet = api.useWallet()
  const balances = api.useBalances().data
  const mine = api.useMyVote(market).data
  const [rewardFor, setRewardFor] = useState<VoteRound | null>(null)
  const stage = courtStage(r, now)
  const word = lastWord(r, now)
  const second = r.second
  const firstSays = r.tally ? saysOf(r.tally) : undefined
  const verdict = verdictOf(r, now)
  const firstNote = !r.tally
    ? undefined
    : stage === 'provisional'
      ? 'Provisional'
      : verdict === 'overturned'
        ? 'Overturned by the second vote'
        : verdict === 'confirmed'
          ? 'Confirmed by the second vote'
          : verdict === 'stands'
            ? 'Stands: the second vote decided nothing'
            : verdict === 'undisputed'
              ? 'Final: not disputed'
              : 'Disputed'
  const canAddReward = (round: VoteRound) => {
    const v = roundOf(r, round)
    return !!v && !v.tally && v.countAskedAt === undefined && now < v.votingCloses
  }
  const rewardRound = rewardFor && roundOf(r, rewardFor)

  return (
    <>
      <p className="mb-3 text-sm leading-relaxed text-text">
        No price feed can answer this question, so people do. After trading ends, anyone can vote by putting down a bond. Each ballot is encrypted, and only the Yes and No
        counts are ever opened, never a single ballot. A ballot is secret, but its voter can read it and could show it to somebody else. A count is not the answer at once: it can
        be disputed for {formatDuration(r.disputeWindow)}, and a disputed count goes to a second vote that has the last word. Nobody is paid before that.
      </p>

      <Road stage={stage} disputed={!!second} />

      <dl className="divide-y divide-white/[0.04]">
        <Fact label="Voting opens">{formatDateTime(r.votingOpens)}</Fact>
        <Fact label="Voting closes">{formatDateTime(r.votingCloses)}</Fact>
        <Fact label="Bond to vote">{formatUsdc(r.bond)} (plain USDC)</Fact>
        <Fact label="Votes needed">{r.quorum}</Fact>
        <Fact label="Votes so far">{r.voters}</Fact>
        <Fact label="Reward for voters">
          <span className="inline-flex items-center gap-2">
            {formatUsdc(r.reward)}
            {canAddReward('first') && wallet.connected && (
              <button type="button" onClick={() => setRewardFor('first')} className="rounded-md border border-white/[0.1] px-1.5 py-0.5 text-[11px] font-semibold text-lamp transition-colors hover:bg-lamp/10" data-testid="add-reward">
                Add
              </button>
            )}
          </span>
        </Fact>
      </dl>

      {stage === 'before' && <p className="mt-3 text-xs text-muted">Voting opens in {formatDuration(r.votingOpens - now)}, when trading has ended.</p>}

      {stage === 'voting' && !mine?.voted && <Ballot market={market} round="first" bond={r.bond} closes={r.votingCloses} now={now} />}

      {stage === 'counting' && r.countAskedAt === undefined && (
        <Notice tone="info" className="mt-3">
          Voting has closed. The two counts are opened next: the keeper asks for them and posts them. If it does not, the step is under “Keeper offline?” below.
        </Notice>
      )}
      <StaleCount market={market} r={r} round="first" now={now} />

      {r.tally && <Tally tally={r.tally} title="The first count" note={firstNote} testId="tally" />}

      {stage === 'provisional' && <DisputeOffer market={market} r={r} now={now} />}

      <DisputeRecord market={market} r={r} />

      {second && (
        <div className="mt-4 rounded-xl border border-white/[0.08] bg-white/[0.02] p-4" data-testid="second-vote">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-white">The second vote</p>
            <span className="label-mono text-muted">Its count is the last word</span>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-text">
            Anyone can vote again, whether they voted the first time or not, at twice the bond. {firstSays ? `The first count said ${WORD[firstSays]}.` : 'The first count decided nothing.'} If
            fewer than {r.quorum} people vote this time, or the count is a tie, the first count stands.
          </p>
          <dl className="mt-2 divide-y divide-white/[0.04]">
            <Fact label="Voting opened">{formatDateTime(second.votingOpens)}</Fact>
            <Fact label="Voting closes">{formatDateTime(second.votingCloses)}</Fact>
            <Fact label="Bond to vote">{formatUsdc(second.bond)} (plain USDC)</Fact>
            <Fact label="Votes so far">{second.voters}</Fact>
            <Fact label="Reward for voters">
              <span className="inline-flex items-center gap-2">
                {formatUsdc(second.reward)}
                {canAddReward('second') && wallet.connected && (
                  <button type="button" onClick={() => setRewardFor('second')} className="rounded-md border border-white/[0.1] px-1.5 py-0.5 text-[11px] font-semibold text-lamp transition-colors hover:bg-lamp/10" data-testid="add-reward-second">
                    Add
                  </button>
                )}
              </span>
            </Fact>
          </dl>
          {stage === 'second-voting' && !mine?.second?.voted && <Ballot market={market} round="second" bond={second.bond} closes={second.votingCloses} now={now} />}
          {stage === 'second-counting' && second.countAskedAt === undefined && (
            <Notice tone="info" className="mt-3">
              The second vote has closed. Its two counts are opened next. If the keeper does not do it, the step is under “Keeper offline?” below.
            </Notice>
          )}
          <StaleCount market={market} r={r} round="second" now={now} />
          {second.tally && <Tally tally={second.tally} title="The second count" note="Final" testId="tally-second" />}
        </div>
      )}

      <LastWord market={market} r={r} now={now} />

      {mine && <MyBallot market={market} r={r} round="first" mine={mine} word={word} />}
      {mine?.second && <MyBallot market={market} r={r} round="second" mine={mine.second} word={word} />}
      <RewardBack market={market} round="first" mine={mine} refunded={!!r.tally?.refunded} />
      <RewardBack market={market} round="second" mine={mine?.second} refunded={!!second?.tally?.refunded} />

      <AmountDialog
        open={rewardFor !== null}
        onOpenChange={(open) => !open && setRewardFor(null)}
        title={rewardFor === 'second' ? 'Add to the second vote’s reward' : 'Add to the reward'}
        description="The reward joins the bonds in the pot that the winning voters split. A larger pot gives more people a reason to check the source and vote."
        unit="USDC"
        available={balances?.usdc}
        presets={['5', '20', '50']}
        submitLabel="Add to the reward"
        action={(amount, onStep) => api.addCourtReward(market, amount, onStep, rewardFor ?? 'first')}
        note={
          <>
            Paid in plain USDC, so the amount and your address are public. It can be added until voting closes
            {rewardRound ? ` (${formatDateTime(rewardRound.votingCloses)})` : ''}. If the vote decides nothing, you can take it back.
          </>
        }
      />
    </>
  )
}
