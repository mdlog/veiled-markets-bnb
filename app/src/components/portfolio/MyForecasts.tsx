// The wallet's sealed forecasts in every evidence pot, and what stands between each and its payment.
import { ArrowRight } from 'lucide-react'
import { Link } from 'react-router-dom'
import { api, type Market } from '@/lib/api'
import { formatDateTime, formatPct, formatUsdc } from '@/lib/format'
import { itemStep, POT_PHASE, potPhase } from '@/lib/pots'
import { ActionButton } from '../ActionButton'
import { SealedValue } from '../SealedValue'

const percentOf = (bps: bigint) => `${(Number(bps) / 100).toFixed(Number(bps) % 100 === 0 ? 0 : 2)}%`

export function MyForecasts({ byId, now }: { byId: Map<number, Market>; now: number }) {
  const mine = api.useMyForecasts().data
  if (!mine || mine.length === 0) return null
  return (
    <section aria-labelledby="forecasts-title" data-testid="my-forecasts">
      <h2 id="forecasts-title" className="mb-1 font-display text-2xl text-white">
        Your sealed forecasts
      </h2>
      <p className="mb-3 text-sm text-text">
        Forecasts you sent to evidence pots. Only you can decrypt them. Each is paid, as cUSDC, once its pot is scored. One that came with reasons is paid once they are
        published, or 30 days after the pot was scored if they never are.
      </p>
      <ul className="grid gap-3 md:grid-cols-2">
        {mine.map(({ pot, item }) => {
          const market = byId.get(pot.marketId)
          const step = itemStep(item, pot, now)
          const to = `/market/${pot.marketId}#evidence`
          return (
            <li key={`${pot.id}:${item.index}`} className="glass-card flex flex-col gap-2.5 p-4" data-testid="forecast-row" data-step={step}>
              <div className="min-w-0">
                <Link to={to} className="line-clamp-2 text-sm font-medium text-white hover:text-brand-300">
                  {market?.question ?? `Market #${pot.marketId}`}
                </Link>
                <p className="mt-1 text-xs text-muted">
                  Pot #{pot.id} · {POT_PHASE[potPhase(pot, market, now)]} · stake {formatUsdc(pot.stake)} · prior {formatPct(pot.prior, 1)} · sent {formatDateTime(item.sentAt)}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <SealedValue sealed={item.forecast} contract="pots" label="your forecast" size="sm" format={percentOf} showHandle={false} />
                {step === 'claim' ? (
                  <ActionButton variant="primary" size="sm" action={(onStep) => api.claimForecast(pot.id, item.index, onStep)} doneLabel="Claimed">
                    Claim
                  </ActionButton>
                ) : step === 'claimed' ? (
                  <SealedValue sealed={item.paid} contract="pots" label="what the claim paid" size="sm" unit="cUSDC" showHandle={false} />
                ) : step === 'publish' ? (
                  <Link to={to} className="inline-flex items-center gap-1 text-xs font-semibold text-brand-400 hover:text-brand-300">
                    Publish your reasons
                    <ArrowRight className="h-3 w-3" />
                  </Link>
                ) : (
                  <span className="text-xs text-muted">{step === 'wait-cutoff' ? `Reasons can be published after ${formatDateTime(pot.cutoff)}` : pot.outcome === 'open' ? 'Paid after the market resolves' : 'Being scored'}</span>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
