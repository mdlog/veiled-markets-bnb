import { Link } from 'react-router-dom'
import { ArrowRight, RefreshCw } from 'lucide-react'
import { api, apiKind, type Market } from '@/lib/api'
import { formatCents, formatCompact, formatDuration, formatPct, formatSpan, formatUsdc } from '@/lib/format'
import { resolverName, sealsIn, sortMarkets, timeLeftLabel } from '@/lib/market'
import { useNow } from '@/lib/time'
import { Container, GrowBar, Reveal, SectionHeading, Stagger, StaggerItem } from './shared'

const MAX_TILES = 4

const BATCH_STEPS = [
  'Sealed orders join the open batch. Its clock starts with the first one.',
  'The batch closes, and the contract adds a random order of its own.',
  'Three totals are opened. Everyone in the batch gets the same price.',
]

export function LiveMarkets({ markets, loading, error, retry }: { markets: Market[]; loading: boolean; error: Error | null; retry: () => void }) {
  const now = useNow()
  const open = sortMarkets(
    markets.filter((m) => m.outcome === 'open'),
    now,
  )
  const shown = open.slice(0, MAX_TILES)
  // The board shows the market whose batch is running now, if there is one.
  const board = open.find((m) => m.openBatch.traders > 0 || m.sealedBatch) ?? open[0]

  return (
    <section id="markets" aria-labelledby="markets-title" className="relative py-24 sm:py-32">
      <Container>
        <SectionHeading
          id="markets-title"
          index="04"
          eyebrow="Markets"
          title={apiKind === 'mock' ? 'Markets you can try now, on demo data.' : api.unavailable ? 'Markets, once the contracts are on chain.' : /local/i.test(api.chainName) ? 'Markets trading now, on a local node.' : 'Markets trading now, on testnet.'}
          lead="Each price is the result of the market’s last cleared batch. Open a market to see its chart, its rules and what the chain holds of your order. You can look around without a wallet."
        />

        <div className="mt-14 grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div>
            {loading ? (
              <div className="grid gap-4 sm:grid-cols-2" aria-busy="true" aria-label="Loading markets">
                {Array.from({ length: 4 }, (_, i) => (
                  <div key={i} className="h-[232px] animate-pulse rounded-2xl border border-white/[0.06] bg-white/[0.02]" />
                ))}
              </div>
            ) : error ? (
              <div className="flex h-full min-h-[232px] flex-col items-start justify-center rounded-2xl border border-white/[0.08] bg-white/[0.02] p-8">
                <p className="text-[16px] text-vl-ivory">The markets could not be loaded just now.</p>
                <button type="button" onClick={retry} className="mt-4 inline-flex items-center gap-2 text-[14px] text-brand-300 hover:text-brand-200">
                  <RefreshCw className="h-4 w-4" aria-hidden /> Try again
                </button>
              </div>
            ) : api.unavailable ? (
              <div className="flex h-full min-h-[232px] flex-col items-start justify-center rounded-2xl border border-white/[0.08] bg-white/[0.02] p-8">
                <p className="text-[16px] text-vl-ivory">{api.unavailable}</p>
                <Link to="/docs" className="mt-4 inline-flex items-center gap-1.5 text-[14px] text-brand-300 hover:text-brand-200">
                  Read how it works <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
              </div>
            ) : shown.length === 0 ? (
              <div className="flex h-full min-h-[232px] flex-col items-start justify-center rounded-2xl border border-white/[0.08] bg-white/[0.02] p-8">
                <p className="text-[16px] text-vl-ivory">No market is open right now.</p>
                <Link to="/create" className="mt-4 inline-flex items-center gap-1.5 text-[14px] text-brand-300 hover:text-brand-200">
                  Open the first one <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
              </div>
            ) : (
              <Stagger as="ul" gap={0.1} className="grid gap-4 sm:grid-cols-2">
                {shown.map((m) => (
                  <StaggerItem as="li" key={m.id}>
                    <MarketTile market={m} now={now} />
                  </StaggerItem>
                ))}
              </Stagger>
            )}

            {markets.length > shown.length && !loading && !error && (
              <Link to="/markets" className="mt-5 inline-flex items-center gap-1.5 text-[14px] text-brand-300 hover:text-brand-200">
                See all {markets.length} markets in the app <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            )}
          </div>

          <Reveal from="right" delay={0.15}>
            <BatchBoard market={board} now={now} />
          </Reveal>
        </div>
      </Container>
    </section>
  )
}

function MarketTile({ market, now }: { market: Market; now: number }) {
  const sides = [
    { label: 'Yes', share: market.price, text: 'text-yes-400', bar: 'bg-yes-400' },
    { label: 'No', share: 1 - market.price, text: 'text-no-400', bar: 'bg-no-400' },
  ]
  return (
    <Link
      to={`/market/${market.id}`}
      className="group flex h-full flex-col rounded-2xl border border-white/[0.08] bg-vl-panel p-5 transition-[border-color,transform] duration-300 hover:-translate-y-0.5 hover:border-brand-400/35 sm:p-6"
    >
      <div className="flex items-center justify-between font-mono text-[10.5px] uppercase tracking-[0.18em]">
        <span className="text-brand-300">{resolverName(market)}</span>
        <span className="text-vl-muted">
          {market.openBatch.traders} in the open batch
        </span>
      </div>

      <h3 className="mt-3 line-clamp-3 text-[17px] font-semibold leading-snug text-vl-ivory">{market.question}</h3>

      <div className="mt-5 space-y-2.5">
        {sides.map((o) => (
          <div key={o.label} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3">
            <span className="truncate text-[13.5px] text-vl-text">{o.label}</span>
            <span className={`font-mono text-[13px] tabular-nums ${o.text}`}>{formatPct(o.share, 1)}</span>
            <div className="col-span-2 mt-1 h-1 overflow-hidden rounded-full bg-white/[0.06]">
              <GrowBar pct={o.share * 100} className={o.bar} />
            </div>
          </div>
        ))}
      </div>

      <div className="mt-auto flex items-center justify-between pt-6 font-mono text-[12px] text-vl-muted">
        <span className="tabular-nums">Vol {formatCompact(market.volume)} USDC</span>
        <span className="inline-flex items-center gap-1.5 tabular-nums">
          {timeLeftLabel(market, now)}
          <ArrowRight className="h-3.5 w-3.5 text-vl-text transition-transform duration-300 group-hover:translate-x-0.5" aria-hidden />
        </span>
      </div>
    </Link>
  )
}

/** One market's batch as it runs: the public facts of a batch, read from the market. */
function BatchBoard({ market, now }: { market?: Market; now: number }) {
  const left = market ? sealsIn(market, now) : null
  const state = !market ? '—' : market.sealedBatch ? `#${market.sealedBatch.id} is clearing` : market.openBatch.traders === 0 ? 'Waiting for its first order' : left !== null && left > 0 ? `Closes in ${formatDuration(left)}` : 'Closing'
  const rows: [string, string][] = [
    ['Open batch', market ? `#${market.openBatch.id}` : '—'],
    ['Traders in it', market ? String(market.openBatch.traders) : '—'],
    ['State', state],
    ['Last price of Yes', market ? formatCents(market.price) : '—'],
    ['Batch length', market ? formatSpan(market.batchSeconds) : '—'],
    ['Blur', market ? formatUsdc(market.blur) : '—'],
  ]

  return (
    <div className="flex h-full flex-col rounded-2xl border border-brand-400/20 bg-[linear-gradient(180deg,rgba(201,168,76,0.06),rgb(var(--vl-panel)/0.9)_45%)] p-5 sm:p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="font-mono text-[10.5px] uppercase tracking-[0.2em] text-brand-300">A batch, right now</p>
          <h3 className="mt-2 line-clamp-2 text-[19px] font-semibold leading-snug text-vl-ivory">{market ? market.question : 'No market is open'}</h3>
        </div>
        <span className="mt-0.5 shrink-0 rounded-full border border-white/10 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-vl-muted">Public</span>
      </div>
      <dl className="mt-5 divide-y divide-white/[0.06] border-y border-white/[0.06]">
        {rows.map(([k, v]) => (
          <div key={k} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-3">
            <dt className="text-[13.5px] text-vl-text">{k}</dt>
            <dd className="text-right font-mono text-[13px] tabular-nums text-vl-ivory">{v}</dd>
          </div>
        ))}
      </dl>

      <ol className="mt-6 space-y-3 text-[14px] leading-snug text-vl-text">
        {BATCH_STEPS.map((step, i) => (
          <li key={step} className="flex gap-3">
            <span className="pt-px font-mono text-[11px] text-brand-300">0{i + 1}</span>
            {step}
          </li>
        ))}
      </ol>

      {market && (
        <Link to={`/market/${market.id}`} className="mt-auto inline-flex items-center gap-1.5 pt-6 text-[14px] font-medium text-brand-300 hover:text-brand-200">
          Watch this market <ArrowRight className="h-4 w-4" aria-hidden />
        </Link>
      )}
    </div>
  )
}
