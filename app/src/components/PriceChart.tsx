// The price history of a market: one point per cleared batch, nothing in between. A market's price changes only when a
// batch clears, so the line is drawn in steps: flat until the next batch, then straight to its price.
import { useMemo, useState } from 'react'
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { Batch } from '@/lib/api'
import { cn } from '@/lib/cn'
import { formatCents, formatDateTime, formatUsdc } from '@/lib/format'
import { clearedOnly } from '@/lib/market'
import { themeInk, useTheme } from '@/lib/theme'

type Range = '1h' | '24h' | '7d' | 'all'
const RANGES: { key: Range; label: string; seconds: number }[] = [
  { key: '1h', label: '1H', seconds: 3600 },
  { key: '24h', label: '24H', seconds: 86400 },
  { key: '7d', label: '7D', seconds: 7 * 86400 },
  { key: 'all', label: 'All', seconds: 0 },
]

interface Row {
  t: number
  yes: number
  batch?: Batch
}

function PulsingDot({ cx, cy, index, last, color }: { cx?: number; cy?: number; index?: number; last: number; color: string }) {
  if (index !== last || cx == null || cy == null) return null
  return (
    <g>
      <circle cx={cx} cy={cy} r={6} fill={color} opacity={0.2}>
        <animate attributeName="r" values="4;8;4" dur="2s" repeatCount="indefinite" />
        <animate attributeName="opacity" values="0.3;0.1;0.3" dur="2s" repeatCount="indefinite" />
      </circle>
      <circle cx={cx} cy={cy} r={3} fill={color} />
    </g>
  )
}

function BatchTooltip({ active, payload }: { active?: boolean; payload?: { payload: Row }[] }) {
  const row = active ? payload?.[0]?.payload : undefined
  const b = row?.batch
  if (!row || !b) return null
  return (
    <div className="rounded-lg border border-line-strong bg-panel px-3 py-2.5 text-xs shadow-elevated-md">
      <p className="label-mono text-muted">Batch #{b.id}</p>
      <p className="mt-1.5 font-mono text-base tabular-nums text-white">Yes {formatCents(row.yes / 100)}</p>
      <dl className="mt-2 space-y-0.5 text-text">
        <div className="flex justify-between gap-6">
          <dt>Bought Yes</dt>
          <dd className="tabular-nums">{formatUsdc(b.buyYes ?? 0n)}</dd>
        </div>
        <div className="flex justify-between gap-6">
          <dt>Bought No</dt>
          <dd className="tabular-nums">{formatUsdc(b.buyNo ?? 0n)}</dd>
        </div>
        <div className="flex justify-between gap-6">
          <dt>Traders</dt>
          <dd className="tabular-nums">{b.traders}</dd>
        </div>
      </dl>
      <p className="mt-2 text-[10px] text-muted">{formatDateTime(b.clearedAt)} · totals include the noise order</p>
    </div>
  )
}

const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })

export function PriceChart({ batches, now, live, height = 260, className }: { batches: Batch[]; now: number; live: boolean; height?: number; className?: string }) {
  const [range, setRange] = useState<Range>('all')
  const theme = useTheme()
  const ink = themeInk(theme)
  const cleared = useMemo(() => clearedOnly(batches), [batches])

  const rows = useMemo<Row[]>(() => {
    const seconds = RANGES.find((r) => r.key === range)?.seconds ?? 0
    const from = seconds ? now - seconds : 0
    const inRange = cleared.filter((b) => b.clearedAt >= from)
    // The batch before the window gives the price the window starts at.
    const before = seconds ? cleared.filter((b) => b.clearedAt < from).at(-1) : undefined
    const out: Row[] = []
    if (before && inRange.length > 0) out.push({ t: from, yes: (before.price ?? 0) * 100 })
    for (const b of inRange) out.push({ t: b.clearedAt, yes: (b.price ?? 0) * 100, batch: b })
    return out
    // `now` moves the window's edge; a minute's resolution is enough for that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cleared, range, Math.floor(now / 60)])

  const span = rows.length > 1 ? rows[rows.length - 1].t - rows[0].t : 0
  const tick = (t: number) => (span > 2 * 86400 ? day.format(new Date(t * 1000)) : clock.format(new Date(t * 1000)))
  const points = rows.filter((r) => r.batch).length

  return (
    <div className={className}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted">
          <span className="font-semibold text-text">{points}</span> {points === 1 ? 'point' : 'points'}: one per cleared batch. The price does not move between batches.
        </p>
        <div className="flex items-center gap-1 rounded-lg border border-white/[0.04] bg-white/[0.02] p-0.5" role="group" aria-label="Time range">
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              onClick={() => setRange(r.key)}
              aria-pressed={range === r.key}
              className={cn('rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors', range === r.key ? 'bg-white/[0.08] text-white' : 'text-muted hover:text-text')}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {points >= 2 ? (
        <ResponsiveContainer width="100%" height={height}>
          <ComposedChart data={rows} margin={{ top: 8, right: 4, bottom: 4, left: 4 }}>
            <defs>
              <linearGradient id="price-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={ink.yes} stopOpacity={0.18} />
                <stop offset="95%" stopColor={ink.yes} stopOpacity={0.01} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke={ink.ink(0.05)} horizontal vertical={false} />
            <XAxis dataKey="t" type="number" domain={['dataMin', 'dataMax']} tickFormatter={tick} tickCount={6} stroke={ink.ink(0.15)} tick={{ fontSize: 10, fill: ink.ink(0.4) }} tickLine={false} axisLine={false} />
            <YAxis orientation="right" domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v: number) => `${v}¢`} stroke={ink.ink(0.15)} tick={{ fontSize: 10, fill: ink.ink(0.4) }} tickLine={false} axisLine={false} width={36} />
            <Tooltip content={<BatchTooltip />} cursor={{ stroke: ink.ink(0.18), strokeDasharray: '3 3' }} isAnimationActive={false} />
            <Area type="stepAfter" dataKey="yes" stroke="none" fill="url(#price-fill)" isAnimationActive={false} />
            <Line
              type="stepAfter"
              dataKey="yes"
              stroke={ink.yes}
              strokeWidth={2}
              isAnimationActive={false}
              dot={(props: { cx?: number; cy?: number; index?: number }) => <PulsingDot key={props.index} cx={props.cx} cy={props.cy} index={props.index} last={live ? rows.length - 1 : -1} color={ink.yes} />}
              activeDot={{ r: 4, fill: ink.yes, stroke: ink.panel, strokeWidth: 2 }}
            />
          </ComposedChart>
        </ResponsiveContainer>
      ) : (
        <div className="flex items-center justify-center rounded-lg bg-surface-800/20 px-6 text-center" style={{ height }}>
          <p className="max-w-sm text-xs leading-relaxed text-muted">
            {cleared.length === 0
              ? 'No batch has cleared yet. The first point appears when the first batch clears.'
              : cleared.length === 1 && range === 'all'
                ? `One batch has cleared so far, at ${formatCents(cleared[0].price ?? 0)}. The line starts with the second.`
                : 'Fewer than two batches cleared in this time range. Pick a longer one.'}
          </p>
        </div>
      )}
    </div>
  )
}
