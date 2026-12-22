import { ArrowLeft, Clock, Lock, SearchX, TrendingUp, Users } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { AppShell } from '@/components/AppShell'
import { EmptyState } from '@/components/EmptyState'
import { BatchStrip } from '@/components/market/BatchStrip'
import { ChainSees } from '@/components/market/ChainSees'
import { CrowdLine, EvidencePanel } from '@/components/market/EvidencePanel'
import { KeeperFallback } from '@/components/market/KeeperFallback'
import { MarketFacts } from '@/components/market/MarketFacts'
import { OrderPanel } from '@/components/market/OrderPanel'
import { PositionPanel } from '@/components/market/PositionPanel'
import { ResolutionPanel } from '@/components/market/ResolutionPanel'
import { RulesCard } from '@/components/market/RulesCard'
import { PriceChart } from '@/components/PriceChart'
import { ResolverBadge } from '@/components/ResolverBadge'
import { Notice } from '@/components/ui/kit'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { api, type Market } from '@/lib/api'
import { courtStage } from '@/lib/court'
import { formatCents, formatCompact, formatDuration } from '@/lib/format'
import { nextMoment, phaseOf, statusOf } from '@/lib/market'
import { useLastReceipt } from '@/lib/receipts'
import { useNow } from '@/lib/time'
import { usePageTitle } from '@/lib/usePageTitle'

function Tile({ icon, label, children, sub }: { icon: React.ReactNode; label: string; children: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-white/[0.04] bg-white/[0.02] p-3.5">
      <p className="flex items-center gap-1.5 text-xs text-muted">
        {icon}
        {label}
      </p>
      <p className="mt-1.5 font-mono text-lg font-semibold tabular-nums text-white">{children}</p>
      {sub && <p className="mt-0.5 text-[11px] text-muted">{sub}</p>}
    </div>
  )
}

function Header({ market, now }: { market: Market; now: number }) {
  const phase = phaseOf(market, now)
  const status = statusOf(market, now)
  const next = nextMoment(market, now)
  return (
    <section className="glass-card p-5 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <ResolverBadge market={market} />
        <StatusBadge label={status.label} tone={status.tone} live={phase === 'trading' || phase === 'voting'} size="md" />
        <span className="ml-auto flex items-center gap-1.5 rounded-md bg-brand-500/[0.08] px-2 py-1">
          <Lock className="h-3 w-3 text-brand-400" />
          <span className="text-[10px] font-semibold text-brand-400">Sealed orders</span>
        </span>
      </div>
      <h1 className="font-display text-2xl leading-tight text-white sm:text-[2rem]" data-testid="market-question">
        {market.question}
      </h1>
      <p className="mt-2 text-xs text-muted">Market #{market.id}</p>

      <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile icon={<span className="h-1.5 w-1.5 rounded-full bg-yes-400" />} label="Yes price" sub={`No ${formatCents(1 - market.price)}`}>
          <span className="text-yes-400">{formatCents(market.price)}</span>
        </Tile>
        <Tile icon={<TrendingUp className="h-3 w-3" />} label="Volume" sub={`${market.clearedBatches} batches cleared`}>
          {formatCompact(market.volume)} <span className="text-xs font-normal text-muted">USDC</span>
        </Tile>
        <Tile
          icon={<Clock className="h-3 w-3" />}
          label={next ? next.label : market.outcome === 'open' ? 'Status' : 'Outcome'}
          sub={phase === 'trading' ? 'then it waits for its answer' : !next && market.outcome === 'open' && market.resolver.kind === 'chainlink' ? 'up to an hour after its time' : undefined}
        >
          {next
            ? formatDuration(next.at - now)
            : market.outcome !== 'open'
              ? market.outcome.toUpperCase()
              : market.resolver.kind === 'chainlink'
                ? 'Feed pending'
                : // a court's count is not shown as the answer here: the market has none until the court's last word
                  courtStage(market.resolver, now) === 'final'
                  ? 'Resolving'
                  : 'Counting'}
        </Tile>
        <Tile icon={<Users className="h-3 w-3" />} label="In the open batch" sub="their orders are sealed">
          {market.openBatch.traders} <span className="text-xs font-normal text-muted">{market.openBatch.traders === 1 ? 'trader' : 'traders'}</span>
        </Tile>
      </div>
      <CrowdLine market={market} now={now} />
      {market.paused && (
        <Notice tone="warn" className="mt-3" title="New orders are paused">
          The governor’s guardian has paused new markets, new orders and new forecasts. Leaving is never paused: you can still cancel an open order, settle, redeem and claim.{' '}
          <Link to="/governance" className="font-semibold text-white underline decoration-dotted underline-offset-2">
            Who can pause, and who can lift it
          </Link>
        </Notice>
      )}
    </section>
  )
}

function Loading() {
  return (
    <div className="grid gap-6 lg:grid-cols-3 lg:gap-8" aria-busy="true" aria-label="Loading the market">
      <div className="space-y-6 lg:col-span-2">
        <div className="glass-card space-y-4 p-6">
          <div className="skeleton h-6 w-40" />
          <div className="skeleton h-9 w-full" />
          <div className="skeleton h-9 w-2/3" />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="skeleton h-20" />
            ))}
          </div>
        </div>
        <div className="glass-card p-6">
          <div className="skeleton h-64 w-full" />
        </div>
      </div>
      <div className="glass-card h-[28rem] p-6">
        <div className="skeleton h-full w-full" />
      </div>
    </div>
  )
}

export default function MarketDetail() {
  const { id } = useParams()
  const marketId = Number(id)
  const valid = Number.isInteger(marketId) && marketId > 0
  const market = api.useMarket(valid ? marketId : 0)
  const batches = api.useBatches(valid ? marketId : 0)
  const positions = api.usePositions(valid ? [marketId] : [])
  const receipt = useLastReceipt(marketId)
  const now = useNow()
  const [keeperOpen, setKeeperOpen] = useState(false)
  usePageTitle(market.data ? market.data.question : 'Market')

  const m = market.data
  const position = positions.data?.[0]
  const list = batches.data ?? []

  return (
    <AppShell>
      <Link to="/markets" className="mb-5 inline-flex items-center gap-2 text-sm text-muted transition-colors hover:text-white">
        <ArrowLeft className="h-4 w-4" />
        All markets
      </Link>

      {!valid || (!market.isLoading && !m) ? (
        <EmptyState
          as="h1"
          icon={<SearchX className="h-7 w-7 text-muted" />}
          title="This market does not exist"
          subtitle={market.error?.message ?? 'Check the link, or pick a market from the list.'}
          action={
            <Link to="/markets" className="btn-primary text-sm">
              Browse markets
            </Link>
          }
        />
      ) : !m ? (
        <Loading />
      ) : (
        <div className="grid gap-6 lg:grid-cols-3 lg:gap-8">
          <div className="min-w-0 lg:col-span-2 lg:row-start-1">
            <Header market={m} now={now} />
          </div>

          <aside className="min-w-0 lg:col-start-3 lg:row-span-2 lg:row-start-1">
            <div className="space-y-6 lg:sticky lg:top-24 lg:max-h-[calc(100vh-7rem)] lg:overflow-y-auto lg:pb-2 lg:pr-1">
              <OrderPanel market={m} batches={list} position={position} now={now} />
              <PositionPanel market={m} position={position} />
            </div>
          </aside>

          <div className="min-w-0 space-y-6 lg:col-span-2 lg:row-start-2">
            <section className="glass-card p-5 sm:p-6" aria-labelledby="price-title">
              <h2 id="price-title" className="mb-3 text-heading text-white">
                Price of Yes
              </h2>
              <PriceChart batches={list} now={now} live={m.outcome === 'open'} />
            </section>

            <BatchStrip
              market={m}
              batches={list}
              now={now}
              onSlow={() => {
                setKeeperOpen(true)
                document.getElementById('keeper')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
              }}
            />
            <ChainSees market={m} position={position} receipt={receipt} />
            <RulesCard market={m} />
            <EvidencePanel market={m} now={now} />
            <ResolutionPanel market={m} now={now} />
            <MarketFacts market={m} />
            <KeeperFallback market={m} position={position} now={now} open={keeperOpen} onToggle={setKeeperOpen} />
          </div>
        </div>
      )}
    </AppShell>
  )
}
