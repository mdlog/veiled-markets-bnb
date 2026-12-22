// How well the blur hides one order, as two plain numbers and a bar. Every batch's totals are opened only after a
// random order from the noise fund is mixed in; the smaller an order is next to that noise, the less the totals say
// about it. The figures are the measured table in lib/privacy.ts.
import { Split } from 'lucide-react'
import { cn } from '@/lib/cn'
import { formatPct, formatUsdc } from '@/lib/format'
import { blurRatio, exposure, privacyLevel, splitAdvice, type PrivacyLevel } from '@/lib/privacy'
import { Tooltip } from './ui/Tooltip'

const LEVEL: Record<PrivacyLevel, { title: string; body: string; tone: string; bar: string }> = {
  none: { title: 'Enter an amount', body: 'This shows how well the market’s blur hides an order of that size, before you send it.', tone: 'text-text', bar: 'bg-surface-500' },
  hidden: { title: 'Well hidden', body: 'An observer of the batch totals can barely do better than a coin flip.', tone: 'text-yes', bar: 'bg-yes-400' },
  blurred: { title: 'Partly hidden', body: 'The totals lean toward your side. They rarely prove it.', tone: 'text-lamp', bar: 'bg-brand-400' },
  exposed: { title: 'Mostly visible', body: 'An order this large next to the blur shows in the batch totals most of the time.', tone: 'text-warn', bar: 'bg-warn' },
  visible: { title: 'Visible', body: 'An order as large as the blur cannot be hidden by it. The totals give its side away.', tone: 'text-no', bar: 'bg-no-400' },
}

export interface PrivacyMeterProps {
  /** The order's size: USDC for a buy, shares for a sell. */
  amount: bigint
  /** The market's blur (market.blur). */
  blur: bigint
  /** The unit of `amount`, for the split advice. */
  unit?: string
  className?: string
}

export function PrivacyMeter({ amount, blur, unit = 'USDC', className }: PrivacyMeterProps) {
  const ratio = blurRatio(amount, blur)
  const level = privacyLevel(ratio)
  const { guess, proof } = exposure(ratio)
  const split = splitAdvice(amount, blur)
  const meta = LEVEL[level]
  const fill = Math.min(1, ratio)

  return (
    <div className={cn('rounded-xl border border-lamp/20 bg-lamp/[0.03] p-3.5', className)} data-level={level}>
      <div className="flex items-baseline justify-between gap-3">
        <p className="label-mono text-muted">Privacy of this order</p>
        <p className={cn('text-sm font-semibold', meta.tone)} data-testid="privacy-level">
          {meta.title}
        </p>
      </div>

      {/* The bar: the order's size as a share of the blur, with the table's 10% and 30% rows marked. */}
      <div
        className="relative mt-3 h-2 rounded-full bg-white/[0.06]"
        role="meter"
        aria-label="Order size as a share of the blur"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fill * 100)}
        aria-valuetext={`${formatPct(ratio)} of the blur`}
      >
        <div className={cn('h-full rounded-full transition-[width] duration-300 ease-out', meta.bar)} style={{ width: `${Math.max(fill * 100, amount > 0n ? 2 : 0)}%` }} />
        {[0.1, 0.3].map((mark) => (
          <span key={mark} aria-hidden className="absolute top-[-3px] h-[14px] w-px bg-surface-400/50" style={{ left: `${mark * 100}%` }} />
        ))}
      </div>
      <div className="mt-1.5 flex justify-between text-[10px] tabular-nums text-muted">
        <span>
          {amount > 0n ? `${formatPct(ratio, ratio < 0.1 ? 1 : 0)} of the blur` : 'Order size'}
        </span>
        <Tooltip content="The blur is the size of the random order the noise fund adds to each side of every batch. Orders well below it are hidden.">
          <span className="cursor-help underline decoration-dotted underline-offset-2">Blur: {formatUsdc(blur)}</span>
        </Tooltip>
      </div>

      {level !== 'none' && (
      <dl className="mt-3 grid grid-cols-2 gap-3">
        <div>
          <dt className="text-[11px] leading-snug text-muted">An observer’s best guess of your side is right</dt>
          <dd className="mt-1 font-mono text-lg tabular-nums text-white" data-testid="privacy-guess">
            {formatPct(guess)}
            <span className="ml-1.5 text-[10px] font-normal text-muted">coin flip: 50%</span>
          </dd>
        </div>
        <div>
          <dt className="text-[11px] leading-snug text-muted">The batch totals prove your side</dt>
          <dd className="mt-1 font-mono text-lg tabular-nums text-white" data-testid="privacy-proof">
            {formatPct(proof)}
            <span className="ml-1.5 text-[10px] font-normal text-muted">of the time</span>
          </dd>
        </div>
      </dl>
      )}

      <p className="mt-2.5 text-xs leading-relaxed text-text">{meta.body}</p>

      {split && (
        <p className="mt-2.5 flex gap-2 rounded-lg border border-white/[0.06] bg-white/[0.02] p-2.5 text-xs leading-relaxed text-text" data-testid="privacy-split">
          <Split aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-lamp" />
          <span>
            Split it: {split.parts} orders of about {formatUsdc(split.each, { unit })}, one per batch. Each is then guessed right {formatPct(split.exposure.guess)} of
            the time and proven {formatPct(split.exposure.proof)} of the time.
          </span>
        </p>
      )}
    </div>
  )
}
