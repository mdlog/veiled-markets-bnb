import { Clock, Lock, TrendingUp, Users } from 'lucide-react'
import { useRef } from 'react'
import { Link } from 'react-router-dom'
import type { Market } from '@/lib/api'
import { cn } from '@/lib/cn'
import { formatCents, formatCompact, formatUsd } from '@/lib/format'
import { payoutPerShare, phaseOf, statusOf, timeLeftLabel } from '@/lib/market'
import { useNow } from '@/lib/time'
import { ResolverBadge } from './ResolverBadge'
import { StatusBadge } from './ui/StatusBadge'
import { Tooltip } from './ui/Tooltip'

export function MarketCard({ market, index = 0 }: { market: Market; index?: number }) {
  const now = useNow()
  const phase = phaseOf(market, now)
  const status = statusOf(market, now)
  const payout = payoutPerShare(market)

  // Animate on first mount only, not when the data refreshes.
  const animated = useRef(false)
  const animate = !animated.current
  if (animate) animated.current = true

  return (
    <Link
      to={`/market/${market.id}`}
      style={animate ? { animationDelay: `${Math.min(index, 8) * 60}ms` } : undefined}
      className={cn('market-card group relative flex flex-col overflow-hidden', animate && 'animate-fade-in-up', phase === 'resolved' && 'opacity-80 hover:opacity-100')}
      data-testid="market-card"
    >
      <div
        className="pointer-events-none absolute inset-0 rounded-2xl opacity-0 transition-opacity duration-500 group-hover:opacity-100"
        style={{ background: 'radial-gradient(ellipse at 50% 0%, rgba(201, 168, 76, 0.08), transparent 70%)' }}
      />

      <div className="relative flex flex-1 flex-col">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <ResolverBadge market={market} />
            {phase !== 'trading' && <StatusBadge label={status.label} tone={status.tone} live={phase === 'voting'} />}
          </div>
          <div className="flex flex-shrink-0 items-center gap-1.5 rounded-md bg-brand-500/[0.08] px-2 py-1">
            <Lock className="h-3 w-3 text-brand-400" />
            <span className="text-[10px] font-semibold text-brand-400">Sealed orders</span>
          </div>
        </div>

        <h3 className="mb-4 line-clamp-3 min-h-[3.9em] text-[15px] font-semibold leading-[1.3] text-white">{market.question}</h3>

        <div className="mb-4 space-y-2">
          {payout ? (
            <>
              <div className={cn('flex items-center justify-between rounded-xl px-3 py-2.5', payout.yes > 0 ? 'bg-yes-500/[0.08]' : 'bg-white/[0.02]')}>
                <span className={cn('text-sm font-medium', payout.yes > 0 ? 'text-yes-400' : 'text-muted')}>Yes pays</span>
                <span className={cn('text-sm font-bold tabular-nums', payout.yes > 0 ? 'text-yes-400' : 'text-muted')}>{formatUsd(payout.yes)}</span>
              </div>
              <div className={cn('flex items-center justify-between rounded-xl px-3 py-2.5', payout.no > 0 ? 'bg-no-500/[0.08]' : 'bg-white/[0.02]')}>
                <span className={cn('text-sm font-medium', payout.no > 0 ? 'text-no-400' : 'text-muted')}>No pays</span>
                <span className={cn('text-sm font-bold tabular-nums', payout.no > 0 ? 'text-no-400' : 'text-muted')}>{formatUsd(payout.no)}</span>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between rounded-xl bg-yes-500/5 px-3 py-2.5">
                <span className="text-sm font-medium text-yes-400">Yes</span>
                <span className="text-sm font-bold tabular-nums text-yes-400">{formatCents(market.price)}</span>
              </div>
              <div className="flex items-center justify-between rounded-xl bg-no-500/5 px-3 py-2.5">
                <span className="text-sm font-medium text-no-400">No</span>
                <span className="text-sm font-bold tabular-nums text-no-400">{formatCents(1 - market.price)}</span>
              </div>
            </>
          )}
        </div>

        <div className="mt-auto flex items-center gap-4 border-t border-white/[0.03] pt-3 text-xs text-muted">
          <Tooltip content="Everything bought in cleared batches so far, in USDC. The figure includes the noise fund's own orders.">
            <span className="flex items-center gap-1.5 tabular-nums">
              <TrendingUp className="h-3 w-3" />
              {formatCompact(market.volume)} USDC
            </span>
          </Tooltip>
          {phase === 'trading' && (
            <Tooltip content="Wallets with an order in the batch that is open now. The count is public. What each one ordered is not.">
              <span className="flex items-center gap-1.5 tabular-nums">
                <Users className="h-3 w-3" />
                {market.openBatch.traders} in batch
              </span>
            </Tooltip>
          )}
          <span className="ml-auto flex items-center gap-1.5 tabular-nums">
            <Clock className="h-3 w-3" />
            {timeLeftLabel(market, now)}
          </span>
        </div>
      </div>
    </Link>
  )
}

export function MarketCardSkeleton() {
  return (
    <div className="market-card !cursor-default" aria-hidden>
      <div className="skeleton mb-4 h-6 w-32" />
      <div className="skeleton mb-2 h-4 w-full" />
      <div className="skeleton mb-5 h-4 w-3/4" />
      <div className="skeleton mb-2 h-10 w-full" />
      <div className="skeleton mb-4 h-10 w-full" />
      <div className="skeleton h-4 w-2/3" />
    </div>
  )
}
