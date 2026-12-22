import { PlusCircle, Search, SearchX } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { AppShell, PageHeading } from '@/components/AppShell'
import { EmptyState } from '@/components/EmptyState'
import { MarketCard, MarketCardSkeleton } from '@/components/MarketCard'
import { Notice } from '@/components/ui/kit'
import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { inTab, MARKET_TABS, matchesQuery, sortMarkets, type MarketTab } from '@/lib/market'
import { useNow } from '@/lib/time'
import { usePageTitle } from '@/lib/usePageTitle'

const PANEL_ID = 'markets-list'

export default function Markets() {
  usePageTitle('Markets')
  const markets = api.useMarkets()
  const now = useNow()
  const [tab, setTab] = useState<MarketTab>('all')
  const [query, setQuery] = useState('')

  // The list is re-sorted when the data changes, not every second: a card must not move while it is being read.
  const all = useMemo(() => sortMarkets(markets.data ?? [], Math.floor(Date.now() / 1000)), [markets.data])
  const counts = useMemo(() => Object.fromEntries(MARKET_TABS.map((t) => [t.id, all.filter((m) => inTab(m, t.id, now)).length])) as Record<MarketTab, number>, [all, now])
  const shown = all.filter((m) => inTab(m, tab, now) && matchesQuery(m, query))

  return (
    <AppShell>
      <PageHeading
        overline="Markets"
        title="Public prices. Sealed orders."
        lead="Every market shows its price to everyone. What each trader ordered stays encrypted: the side, the size, and whether it was a buy or a sell."
        actions={
          <Link to="/create" className="btn-secondary flex items-center gap-2 !py-2.5 text-sm">
            <PlusCircle className="h-4 w-4" />
            Create a market
          </Link>
        }
      />

      <div className="mb-6 space-y-4">
        <div role="tablist" aria-label="Markets" className="flex gap-3 overflow-x-auto border-b border-white/[0.06] sm:gap-6">
          {MARKET_TABS.map((t) => {
            const on = t.id === tab
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`markets-tab-${t.id}`}
                aria-selected={on}
                aria-controls={PANEL_ID}
                onClick={() => setTab(t.id)}
                className={cn(
                  '-mb-px inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 pb-3 text-sm transition-colors focus-visible:text-white focus-visible:outline-none sm:gap-2',
                  on ? 'border-brand-400 text-white' : 'border-transparent text-muted hover:text-text',
                )}
              >
                {t.label}
                <span className="rounded-full bg-white/[0.06] px-1.5 py-0.5 text-[10px] tabular-nums text-text">{counts[t.id]}</span>
              </button>
            )
          })}
        </div>

        <div className="relative">
          <Search className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search markets, for example BTC or court"
            aria-label="Search markets"
            className="w-full rounded-xl border border-white/[0.06] bg-surface-900/80 py-2.5 pl-11 pr-4 text-sm text-white outline-none transition-all duration-200 placeholder:text-muted focus:border-brand-400/40"
          />
        </div>
      </div>

      {markets.error && (
        <Notice tone="error" title="The markets could not be loaded" className="mb-6" action={<button onClick={() => markets.refetch()} className="btn-secondary !px-3 !py-1.5 text-xs">Try again</button>}>
          {markets.error.message}
        </Notice>
      )}

      <div id={PANEL_ID} role="tabpanel" aria-labelledby={`markets-tab-${tab}`}>
        {markets.isLoading ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4" aria-busy="true" aria-label="Loading markets">
            {Array.from({ length: 8 }, (_, i) => (
              <MarketCardSkeleton key={i} />
            ))}
          </div>
        ) : shown.length === 0 ? (
          <EmptyState
            icon={<SearchX className="h-7 w-7 text-muted" />}
            title={query ? 'No market matches that search' : 'No markets here yet'}
            subtitle={query ? 'Try fewer words, or look in another tab.' : 'Markets in this state will show up here. You can also open one yourself.'}
            action={
              query ? (
                <button type="button" onClick={() => setQuery('')} className="btn-secondary text-sm">
                  Clear the search
                </button>
              ) : (
                <Link to="/create" className="btn-primary text-sm">
                  Create a market
                </Link>
              )
            }
          />
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4" data-testid="markets-grid">
            {shown.map((m, i) => (
              <MarketCard key={m.id} market={m} index={i} />
            ))}
          </div>
        )}
      </div>
    </AppShell>
  )
}
