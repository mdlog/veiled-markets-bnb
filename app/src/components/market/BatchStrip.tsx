// The market's batches, left to right in time: the last ones that cleared (their one price and their opened totals),
// the one whose totals are being decrypted, and the one taking orders now.
import { AlertTriangle, Check, Loader2, RotateCcw, Users } from 'lucide-react'
import type { Batch, Market } from '@/lib/api'
import { cn } from '@/lib/cn'
import { formatAgo, formatCents, formatDuration, formatUnits } from '@/lib/format'
import { sealsIn, SLOW_CLEAR_SECONDS, VOID_REASON } from '@/lib/market'
import { VisibilityTag } from '../ui/kit'
import { Tooltip } from '../ui/Tooltip'

function Traders({ n }: { n: number }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
      <Users aria-hidden className="h-3 w-3" />
      {n} {n === 1 ? 'trader' : 'traders'}
    </span>
  )
}

function Cell({ children, className, label }: { children: React.ReactNode; className?: string; label: string }) {
  return (
    <li aria-label={label} className={cn('relative flex w-[156px] shrink-0 snap-start flex-col rounded-xl border p-3 sm:w-auto sm:min-w-0 sm:flex-1', className)}>
      {children}
    </li>
  )
}

function ClearedCell({ b, now }: { b: Batch; now: number }) {
  if (b.state === 'voided') {
    return (
      <Cell label={`Batch ${b.id}, refunded`} className="border-white/[0.06] bg-white/[0.015]">
        <p className="label-mono flex items-center gap-1.5 text-muted">
          <RotateCcw aria-hidden className="h-3 w-3" />#{b.id} refunded
        </p>
        <p className="mt-2 text-xs leading-snug text-text">{b.voidReason ? `${VOID_REASON[b.voidReason]}.` : 'Not cleared.'}</p>
        <p className="mt-auto pt-2 text-[10px] text-muted">Every order in it was returned.</p>
      </Cell>
    )
  }
  const net = b.netSell ?? 0n
  return (
    <Cell label={`Batch ${b.id}, cleared at ${formatCents(b.price ?? 0)}`} className="border-day/20 bg-day/[0.03]">
      <p className="label-mono flex items-center gap-1.5 text-day">
        <Check aria-hidden className="h-3 w-3" strokeWidth={3} />#{b.id} cleared
      </p>
      <p className="mt-2 font-mono text-xl font-semibold tabular-nums text-white">{formatCents(b.price ?? 0)}</p>
      <dl className="mt-1.5 space-y-0.5 text-[11px] text-text">
        <div className="flex justify-between gap-2">
          <dt>Bought Yes</dt>
          <dd className="tabular-nums">{formatUnits(b.buyYes ?? 0n, 0)}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt>Bought No</dt>
          <dd className="tabular-nums">{formatUnits(b.buyNo ?? 0n, 0)}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt>
            <Tooltip content="Yes shares sold minus No shares sold in the batch. Negative means more No shares were sold.">
              <span className="cursor-help underline decoration-dotted underline-offset-2">Net sold</span>
            </Tooltip>
          </dt>
          <dd className="tabular-nums">
            {net < 0n ? '−' : ''}
            {formatUnits(net < 0n ? -net : net, 0)}
          </dd>
        </div>
      </dl>
      <p className="mt-auto flex items-center justify-between gap-2 pt-2 text-[10px] text-muted">
        <Traders n={b.traders} />
        <span className="whitespace-nowrap">{formatAgo(b.clearedAt, now)}</span>
      </p>
    </Cell>
  )
}

function Ring({ fraction }: { fraction: number }) {
  const r = 15
  const c = 2 * Math.PI * r
  return (
    <svg viewBox="0 0 36 36" className="h-10 w-10 -rotate-90" aria-hidden>
      <circle cx="18" cy="18" r={r} fill="none" strokeWidth="3" className="ring-track" />
      <circle cx="18" cy="18" r={r} fill="none" strokeWidth="3" strokeLinecap="round" className="ring-fill" strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(1, Math.max(0, fraction)))} />
    </svg>
  )
}

export function BatchStrip({ market, batches, now, onSlow }: { market: Market; batches: Batch[]; now: number; onSlow?: () => void }) {
  const done = batches.filter((b) => b.state === 'cleared' || b.state === 'voided').slice(-4)
  const sealed = market.sealedBatch
  const open = market.openBatch
  const trading = market.outcome === 'open' && now < market.tradingEnds
  const wait = sealsIn(market, now)
  const sealedFor = sealed ? now - sealed.sealedAt : 0
  const slow = sealed !== undefined && sealedFor > SLOW_CLEAR_SECONDS

  return (
    <section className="glass-card p-5 sm:p-6" aria-labelledby="batches-title">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
        <h2 id="batches-title" className="text-heading text-white">
          Batches
        </h2>
        <VisibilityTag kind="public" />
      </div>
      <p className="mb-4 max-w-2xl text-sm leading-relaxed text-text">
        Orders wait in the open batch. When it seals, its totals are decrypted with a random noise order mixed in, and everyone in the batch gets the same price.
        Nobody can trade ahead of you inside a batch.
      </p>

      <ol className="-mx-1 flex snap-x gap-2.5 overflow-x-auto px-1 pb-1 sm:gap-3">
        {done.length === 0 && (
          <Cell label="No batch has cleared yet" className="border-dashed border-white/[0.08]">
            <p className="label-mono text-muted">No batch cleared yet</p>
            <p className="mt-2 text-xs leading-snug text-muted">The first one appears here with its price and totals.</p>
          </Cell>
        )}
        {done.map((b) => (
          <ClearedCell key={b.id} b={b} now={now} />
        ))}

        {sealed && (
          <Cell label={`Batch ${sealed.id}, sealed, totals being decrypted`} className={cn('hatch-lamp', slow ? 'border-warn/40 bg-warn/[0.04]' : 'border-lamp/35 bg-lamp/[0.05]')}>
            <p className={cn('label-mono flex items-center gap-1.5', slow ? 'text-warn' : 'text-lamp')}>
              {slow ? <AlertTriangle aria-hidden className="h-3 w-3" /> : <Loader2 aria-hidden className="h-3 w-3 animate-spin" />}#{sealed.id} sealed
            </p>
            <p className="mt-2 text-sm font-semibold text-white">{slow ? 'Still waiting' : 'Decrypting totals'}</p>
            <p className="mt-1 text-[11px] leading-snug text-text">
              {slow ? 'This usually takes seconds. The keeper may be offline.' : 'No more orders. The price is worked out from the totals.'}
            </p>
            {slow && onSlow && (
              <button type="button" onClick={onSlow} className="mt-1.5 text-left text-[11px] font-semibold text-warn underline underline-offset-2">
                Run the step yourself
              </button>
            )}
            <p className="mt-auto flex items-center justify-between gap-2 pt-2 text-[10px] text-muted">
              <Traders n={sealed.traders} />
              <span className="whitespace-nowrap">{formatAgo(sealed.sealedAt, now)}</span>
            </p>
          </Cell>
        )}

        {market.outcome === 'open' && (
          <Cell label={`Batch ${open.id}, open`} className="border-brand-400/40 bg-brand-400/[0.05]">
            <p className="label-mono flex items-center gap-1.5 text-brand-400">
              <span className={cn('h-1.5 w-1.5 rounded-full bg-brand-400', trading && 'animate-pulse')} />#{open.id} open
            </p>
            <div className="mt-2 flex items-center gap-2.5">
              <Ring fraction={wait === null ? 0 : 1 - wait / market.batchSeconds} />
              <div className="min-w-0">
                <p className="font-mono text-base font-semibold tabular-nums text-white" data-testid="seals-in">
                  {wait === null ? '—' : wait > 0 ? formatDuration(wait) : 'Ready'}
                </p>
                <p className="text-[11px] leading-snug text-text">
                  {!trading
                    ? 'Trading has ended'
                    : wait === null
                      ? 'Starts with the first order'
                      : wait > 0
                        ? 'until it seals'
                        : sealed
                          ? 'Seals after the one before it'
                          : 'Sealing'}
                </p>
              </div>
            </div>
            <p className="mt-auto flex items-center justify-between gap-2 pt-2 text-[10px] text-muted">
              <Traders n={open.traders} />
              <span className="whitespace-nowrap">{trading ? 'open' : 'closed'}</span>
            </p>
          </Cell>
        )}
      </ol>

      <p className="mt-3 text-[11px] leading-relaxed text-muted">
        Totals are in USDC and shares, and include the noise fund's own order. That is why one trader's order cannot be read off them.
      </p>
    </section>
  )
}
