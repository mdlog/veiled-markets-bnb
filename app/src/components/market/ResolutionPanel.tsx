// How the market gets its answer. A Chainlink market reads one price at one time. A court market is decided by bonded
// voters whose ballots are encrypted: only the Yes and No counts are ever opened (see CourtResolution.tsx).
import { Activity, Check, Scale } from 'lucide-react'
import { api, type Market, type Resolver } from '@/lib/api'
import { cn } from '@/lib/cn'
import { formatAgo, formatDateTime, formatDuration, formatUsd } from '@/lib/format'
import { Address } from '../ui/Address'
import { Fact, Notice } from '../ui/kit'
import { CourtResolution } from './CourtResolution'

type Chainlink = Extract<Resolver, { kind: 'chainlink' }>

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
        <p className="mt-3 text-xs leading-relaxed text-text" data-testid="invalid-note">
          INVALID means the question got no usable answer. Every position is closed at the market’s own last word: a Yes share is paid the last cleared price, a No share the
          rest. Any other rule, such as an average of earlier prices, would pay somebody for making a market end this way.
        </p>
      )}
    </section>
  )
}
