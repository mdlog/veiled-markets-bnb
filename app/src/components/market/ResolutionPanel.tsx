// How the market gets its answer. A Chainlink market reads one price at one time. A court market is decided by bonded
// voters whose ballots are encrypted: only the count is ever opened.
import { Activity, Check, Scale } from 'lucide-react'
import { useState } from 'react'
import { api, type Market, type Resolver } from '@/lib/api'
import { cn } from '@/lib/cn'
import { formatAgo, formatDateTime, formatDuration, formatUsd, formatUsdc } from '@/lib/format'
import { connectWallet } from '@/lib/wallet-ui'
import { ActionButton } from '../ActionButton'
import { SealedValue } from '../SealedValue'
import { Address } from '../ui/Address'
import { Fact, Notice, VisibilityTag } from '../ui/kit'

type Chainlink = Extract<Resolver, { kind: 'chainlink' }>
type Court = Extract<Resolver, { kind: 'court' }>

const OUTCOME_WORD = { yes: 'YES', no: 'NO', invalid: 'INVALID', open: '' } as const

function OutcomeBanner({ market }: { market: Market }) {
  if (market.outcome === 'open') return null
  const tone = market.outcome === 'yes' ? 'border-yes/30 bg-yes/[0.06] text-yes' : market.outcome === 'no' ? 'border-no/30 bg-no/[0.06] text-no' : 'border-warn/30 bg-warn/[0.06] text-warn'
  return (
    <p className={cn('mb-4 flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-sm font-semibold', tone)} data-testid="outcome">
      <Check aria-hidden className="h-4 w-4" strokeWidth={3} />
      Resolved {OUTCOME_WORD[market.outcome]}
    </p>
  )
}

function ChainlinkResolution({ market, r, now }: { market: Market; r: Chainlink; now: number }) {
  const feeds = api.useFeeds().data
  const feed = feeds?.find((f) => f.address.toLowerCase() === r.feedAddress.toLowerCase())
  // The price at the set time is the feed's last report before it. That it was the last one can only be shown once
  // the feed has reported again, so the answer comes with the feed's next report after the time.
  const reported = feed !== undefined && feed.updatedAt > r.resolveTime
  return (
    <>
      <p className="mb-3 text-sm leading-relaxed text-text">
        This market resolves from a Chainlink price feed: the price the feed showed at the set time. Above the strike is YES, otherwise NO. Nobody votes and nobody can
        choose the answer. It can take up to an hour after that time, because the feed must report once more before the price at that time can be proved.
      </p>
      <dl className="divide-y divide-white/[0.04]">
        <Fact label="Feed">
          {r.feed} · <Address value={r.feedAddress} copy={false} />
        </Fact>
        <Fact label="YES if the price is above">{formatUsd(r.strike)}</Fact>
        <Fact label="Price is read at">{formatDateTime(r.resolveTime)}</Fact>
        {r.answer !== undefined ? (
          <Fact label="Price that was read">
            <span data-testid="feed-answer">
              {formatUsd(r.answer)} · {r.answer > r.strike ? 'above' : 'not above'} the strike
            </span>
          </Fact>
        ) : (
          <>
            <Fact label="Price now">{feed ? `${formatUsd(feed.price)} · updated ${formatAgo(feed.updatedAt, now)}` : '—'}</Fact>
            <Fact label={now < r.resolveTime ? 'Read in' : 'Status'}>
              <span data-testid="feed-status">{now < r.resolveTime ? formatDuration(r.resolveTime - now) : reported ? 'The feed has reported: ready to resolve' : 'Waiting for the feed’s next report'}</span>
            </Fact>
          </>
        )}
      </dl>
      {market.outcome === 'open' && now >= r.resolveTime && (
        <Notice tone="info" className="mt-3">
          {reported
            ? 'The time has passed and the feed has reported again. The keeper submits the price and resolves the market. If it does not, the step is under “Keeper offline?” below.'
            : 'The time has passed. The market resolves after the feed’s next report, which can take up to an hour. The keeper then submits the price. If it does not, the step is under “Keeper offline?” below.'}
        </Notice>
      )}
    </>
  )
}

const CHOICES = [
  { id: 'yes', label: 'Yes', cls: 'border-yes-400/50 bg-yes-500/[0.12] text-yes-400' },
  { id: 'no', label: 'No', cls: 'border-no-400/50 bg-no-500/[0.12] text-no-400' },
  { id: 'invalid', label: 'Invalid', cls: 'border-warn/50 bg-warn/[0.1] text-warn' },
] as const

const choiceWord = (v: bigint) => (v === 1n ? 'YES' : v === 2n ? 'NO' : 'INVALID')

function Tally({ tally }: { tally: NonNullable<Court['tally']> }) {
  const total = Math.max(1, tally.yes + tally.no + tally.invalid)
  const rows = [
    { label: 'Yes', n: tally.yes, bar: 'bg-yes-400' },
    { label: 'No', n: tally.no, bar: 'bg-no-400' },
    { label: 'Invalid', n: tally.invalid, bar: 'bg-warn' },
  ]
  return (
    <div className="mt-4" data-testid="tally">
      <p className="label-mono mb-2 text-muted">The count, opened after voting closed</p>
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
      {tally.refunded && (
        <p className="mt-2 text-xs leading-relaxed text-text">Too few votes, or a tie: the question is INVALID and every voter gets the bond back.</p>
      )}
    </div>
  )
}

function CourtResolution({ market, r, now }: { market: Market; r: Court; now: number }) {
  const wallet = api.useWallet()
  const mine = api.useMyVote(market).data
  const [choice, setChoice] = useState<'yes' | 'no' | 'invalid'>('yes')
  const votingOpen = market.outcome === 'open' && now >= r.votingOpens && now < r.votingCloses

  return (
    <>
      <p className="mb-3 text-sm leading-relaxed text-text">
        No price feed can answer this question, so people do. After trading ends, anyone can vote by putting down a bond. Each ballot is encrypted: nobody sees how anyone
        voted, not even after the vote. Only the count is opened. Voters on the winning side share the bonds of the others and the reward.
      </p>
      <dl className="divide-y divide-white/[0.04]">
        <Fact label="Voting opens">{formatDateTime(r.votingOpens)}</Fact>
        <Fact label="Voting closes">{formatDateTime(r.votingCloses)}</Fact>
        <Fact label="Bond to vote">{formatUsdc(r.bond)} (plain USDC)</Fact>
        <Fact label="Votes needed">{r.quorum}</Fact>
        <Fact label="Votes so far">{r.voters}</Fact>
        <Fact label="Reward for voters">{formatUsdc(r.reward)}</Fact>
      </dl>

      {r.tally && <Tally tally={r.tally} />}

      {/* The ballot */}
      {votingOpen && !mine?.voted && (
        <div className="mt-4 rounded-xl border border-lamp/25 bg-lamp/[0.04] p-4" data-testid="ballot">
          <div className="mb-2 flex items-center justify-between gap-3">
            <p className="text-sm font-semibold text-white">Your ballot</p>
            <VisibilityTag kind="private" label="Sealed" />
          </div>
          <p className="mb-3 text-xs leading-relaxed text-text">
            Read the rules, check the source they name, then vote for what happened. Voting closes in {formatDuration(r.votingCloses - now)}.
          </p>
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Your vote">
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
            Vote Invalid if the rules cannot be answered with Yes or No. The bond is {formatUsdc(r.bond)}. You get it back, with a share of the reward, if you vote with the result.
            What is public: that your wallet voted, and when. Not how.
          </p>
          {!wallet.connected ? (
            <button type="button" onClick={() => connectWallet(wallet)} className="btn-primary mt-3 w-full text-sm">
              Connect wallet to vote
            </button>
          ) : (
            <ActionButton variant="primary" size="md" className="mt-3 w-full" wrapperClassName="w-full" action={(onStep) => api.vote(market, choice, onStep)}>
              Cast a sealed ballot · bond {formatUsdc(r.bond)}
            </ActionButton>
          )}
        </div>
      )}

      {/* The wallet's own vote */}
      {mine?.voted && (
        <div className="mt-4 rounded-xl border border-lamp/25 bg-lamp/[0.04] p-4" data-testid="my-vote">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-semibold text-white">Your vote</p>
            <SealedValue sealed={mine.choice} contract="court" label="your vote" size="sm" format={choiceWord} />
          </div>
          {!r.tally ? (
            <p className="mt-1.5 text-xs leading-relaxed text-text">Your ballot is in. The count is opened after voting closes, and then you can claim.</p>
          ) : mine.claimed ? (
            <p className="mt-1.5 text-xs leading-relaxed text-text">You have claimed.</p>
          ) : market.outcome === 'open' ? (
            <p className="mt-1.5 text-xs leading-relaxed text-text" data-testid="claim-waits">
              The count is in, but it is not final yet. You can claim once the market has resolved.
            </p>
          ) : (
            <>
              <p className="mt-1.5 text-xs leading-relaxed text-text">
                {r.tally.refunded
                  ? `The vote was refunded. Claim returns your bond of ${formatUsdc(r.bond)}.`
                  : 'Claim pays your bond and your share if you voted with the result, as cUSDC, so the payment does not show which way you voted.'}
              </p>
              <ActionButton variant="primary" size="sm" className="mt-2.5" action={(onStep) => api.claimVote(market, onStep)} doneLabel="Claimed">
                Claim
              </ActionButton>
            </>
          )}
        </div>
      )}

      {market.outcome === 'open' && now < r.votingOpens && (
        <p className="mt-3 text-xs text-muted">Voting opens in {formatDuration(r.votingOpens - now)}, when trading has ended.</p>
      )}
      {market.outcome === 'open' && now >= r.votingCloses && !r.tally && (
        <Notice tone="info" className="mt-3">
          Voting has closed. The count is being opened. If that does not happen, the step is under “Keeper offline?” below.
        </Notice>
      )}
      {market.outcome === 'open' && r.tally && (
        <Notice tone="info" className="mt-3">
          The count is in, but it is not the market’s answer yet: the court holds a count open to dispute for a while before it is final. The market resolves, and voters
          are paid, after that.
        </Notice>
      )}
    </>
  )
}

export function ResolutionPanel({ market, now }: { market: Market; now: number }) {
  const r = market.resolver
  return (
    <section className="glass-card p-5 sm:p-6" aria-labelledby="resolution-title" id="resolution">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="resolution-title" className="flex items-center gap-2 text-heading text-white">
          {r.kind === 'chainlink' ? <Activity aria-hidden className="h-4 w-4 text-day" /> : <Scale aria-hidden className="h-4 w-4 text-lamp" />}
          How this market is decided
        </h2>
        <span className="label-mono text-muted">{r.kind === 'chainlink' ? 'Chainlink price' : 'Sealed court'}</span>
      </div>
      <OutcomeBanner market={market} />
      {r.kind === 'chainlink' ? <ChainlinkResolution market={market} r={r} now={now} /> : <CourtResolution market={market} r={r} now={now} />}
      {market.outcome === 'invalid' && (
        <p className="mt-3 text-xs leading-relaxed text-text">
          INVALID means the question got no usable answer. Nobody loses everything: Yes and No shares are both paid at the market's last price.
        </p>
      )}
    </section>
  )
}
