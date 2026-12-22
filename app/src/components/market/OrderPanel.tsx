// The order form. An order is four encrypted amounts (buy YES, buy NO, sell YES, sell NO); the form fills one of them
// and sends zeros for the rest, so the chain cannot tell which one it was.
import { Lock, ShieldCheck } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type Batch, type Market, type Position } from '@/lib/api'
import { estimateFill } from '@/lib/batch-math'
import { cn } from '@/lib/cn'
import { formatCents, formatPct, formatShares, formatUnits, formatUsdc, parseAmount } from '@/lib/format'
import { phaseOf } from '@/lib/market'
import { addReceipt, useLastReceipt } from '@/lib/receipts'
import { useSealedNumber } from '@/lib/reveal'
import { useAction } from '@/lib/useAction'
import { connectWallet } from '@/lib/wallet-ui'
import { ActionButton } from '../ActionButton'
import { PrivacyMeter } from '../PrivacyMeter'
import { SealedValue } from '../SealedValue'
import { Notice, VisibilityTag } from '../ui/kit'
import { Tooltip } from '../ui/Tooltip'
import { OrderStepper, orderProgress } from './OrderStepper'

type Kind = 'buy' | 'sell'
type Side = 'yes' | 'no'

const BUY_PRESETS = ['5', '10', '25', '50']

export function OrderPanel({ market, batches, position, now }: { market: Market; batches: Batch[]; position: Position | undefined; now: number }) {
  const wallet = api.useWallet()
  const balances = api.useBalances().data
  const [kind, setKind] = useState<Kind>('buy')
  const [side, setSide] = useState<Side>('yes')
  const [text, setText] = useState('')
  const order = useAction()
  const receipt = useLastReceipt(market.id)
  const [dismissed, setDismissed] = useState<string | null>(null)

  const amount = parseAmount(text) ?? 0n
  const trading = phaseOf(market, now) === 'trading'
  const sidePrice = side === 'yes' ? market.price : 1 - market.price
  const estimate = useMemo(() => estimateFill(kind, side, amount, market.price, market.feeBps), [kind, side, amount, market.price, market.feeBps])

  // What the wallet holds of the thing this order spends, if it has been revealed.
  const cusdc = useSealedNumber(balances?.cusdc)
  const yesShares = useSealedNumber(position?.yes)
  const noShares = useSealedNumber(position?.no)
  const held = kind === 'buy' ? cusdc : side === 'yes' ? yesShares : noShares
  const tooMuch = held !== undefined && amount > held
  const earlierClearing = position?.order?.batchState === 'sealed'

  const progress = orderProgress(order.state, receipt, market, batches, position)
  const showStepper = order.state.status !== 'idle' || (receipt !== undefined && dismissed !== receipt.txHash)
  const inFlight = order.busy || (showStepper && receipt !== undefined && order.state.status !== 'error' && !['filled', 'refunded'].includes(progress.stage))

  const submit = async () => {
    const input = {
      marketId: market.id,
      buyYes: kind === 'buy' && side === 'yes' ? amount : 0n,
      buyNo: kind === 'buy' && side === 'no' ? amount : 0n,
      sellYes: kind === 'sell' && side === 'yes' ? amount : 0n,
      sellNo: kind === 'sell' && side === 'no' ? amount : 0n,
    }
    const sent = { kind, side, amount }
    const out = await order.run((onStep) => api.placeOrder(input, onStep))
    if (out.ok) {
      addReceipt({ marketId: market.id, batch: out.value.batch, txHash: out.value.txHash, placedAt: Math.floor(Date.now() / 1000), ...sent })
      setText('')
    }
  }

  return (
    <section className="glass-card p-5 sm:p-6" aria-labelledby="order-title" id="order">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 id="order-title" className="text-heading text-white">
          Place an order
        </h2>
        <VisibilityTag kind="private" label="Sealed" />
      </div>

      {/* Buy or sell */}
      <div className="mb-3 grid grid-cols-2 gap-1 rounded-xl border border-white/[0.04] bg-white/[0.02] p-1" role="group" aria-label="Buy or sell">
        {(['buy', 'sell'] as const).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => {
              setKind(k)
              setText('')
            }}
            aria-pressed={kind === k}
            className={cn('rounded-lg py-2 text-sm font-semibold capitalize transition-all duration-200', kind === k ? 'bg-white/[0.08] text-white shadow-inner-glow' : 'text-muted hover:text-text')}
          >
            {k}
          </button>
        ))}
      </div>

      {/* Yes or No */}
      <div className="mb-4 grid grid-cols-2 gap-2" role="group" aria-label="Outcome">
        <button type="button" onClick={() => setSide('yes')} aria-pressed={side === 'yes'} className={cn('rounded-xl border px-3 py-3 text-left transition-all duration-200', side === 'yes' ? 'border-yes-400/50 bg-yes-500/[0.12]' : 'border-white/[0.06] bg-white/[0.02] hover:border-yes-400/25')}>
          <span className="block text-xs font-medium text-text">Yes</span>
          <span className="mt-0.5 block font-mono text-lg font-semibold tabular-nums text-yes-400">{formatCents(market.price)}</span>
        </button>
        <button type="button" onClick={() => setSide('no')} aria-pressed={side === 'no'} className={cn('rounded-xl border px-3 py-3 text-left transition-all duration-200', side === 'no' ? 'border-no-400/50 bg-no-500/[0.12]' : 'border-white/[0.06] bg-white/[0.02] hover:border-no-400/25')}>
          <span className="block text-xs font-medium text-text">No</span>
          <span className="mt-0.5 block font-mono text-lg font-semibold tabular-nums text-no-400">{formatCents(1 - market.price)}</span>
        </button>
      </div>

      {/* Amount */}
      <label htmlFor="order-amount" className="mb-1.5 flex items-center justify-between text-xs font-medium text-text">
        <span>{kind === 'buy' ? 'Amount to spend' : `${side === 'yes' ? 'Yes' : 'No'} shares to sell`}</span>
        <span className="text-muted">{kind === 'buy' ? 'cUSDC' : 'shares'}</span>
      </label>
      <input
        id="order-amount"
        inputMode="decimal"
        autoComplete="off"
        placeholder="0.00"
        value={text}
        onChange={(e) => setText(e.target.value.replace(/[^0-9.]/g, ''))}
        className="input-field font-mono text-lg tabular-nums"
        aria-invalid={tooMuch || undefined}
        aria-describedby="order-held"
      />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1.5">
          {kind === 'buy' ? (
            BUY_PRESETS.map((p) => (
              <button key={p} type="button" onClick={() => setText(p)} className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1 text-xs font-medium text-text transition-colors hover:border-brand-400/30 hover:text-white">
                {p}
              </button>
            ))
          ) : held !== undefined && held > 0n ? (
            [25, 50, 100].map((pct) => (
              <button key={pct} type="button" onClick={() => setText(formatUnits((held * BigInt(pct)) / 100n, 6).replace(/,/g, '').replace(/\.?0+$/, ''))} className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1 text-xs font-medium text-text transition-colors hover:border-brand-400/30 hover:text-white">
                {pct === 100 ? 'All' : `${pct}%`}
              </button>
            ))
          ) : null}
        </div>
        <div id="order-held" className="flex items-center gap-1.5 text-xs text-muted">
          <span>You hold</span>
          {!wallet.connected ? (
            <span>—</span>
          ) : kind === 'buy' ? (
            balances ? <SealedValue sealed={balances.cusdc} contract="token" label="cUSDC balance" unit="cUSDC" size="sm" slot="cusdc" showHandle={false} /> : <span>—</span>
          ) : position ? (
            <SealedValue sealed={side === 'yes' ? position.yes : position.no} contract="markets" label={`${side === 'yes' ? 'Yes' : 'No'} shares`} unit="shares" size="sm" slot={`m${market.id}:${side}`} showHandle={false} />
          ) : (
            <span>—</span>
          )}
        </div>
      </div>
      {tooMuch && (
        <p role="alert" className="mt-2 text-xs text-no">
          That is more than you hold. {kind === 'buy' ? <Link to="/portfolio" className="underline">Shield more USDC</Link> : 'Lower the amount.'}
        </p>
      )}
      {wallet.connected && held === undefined && amount > 0n && (
        <p className="mt-2 text-xs leading-relaxed text-muted">
          Your balance is sealed, so this form cannot check it. Reveal it to be sure: an order for more than you hold is recorded as zero.
        </p>
      )}

      {/* Estimate and privacy of the order being written. Put away while an order is on its way, so its progress is in view. */}
      {!inFlight && (
      <>
      <dl className="mt-4 space-y-2 rounded-xl border border-white/[0.04] bg-white/[0.02] p-3.5 text-sm">
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-muted">
            <Tooltip content="What the order would get if its batch cleared at the price of the last batch. The batch's own price is set when it clears, and everyone in the batch gets that price.">
              <span className="cursor-help underline decoration-dotted underline-offset-2">Estimated fill at {formatCents(sidePrice)}</span>
            </Tooltip>
          </dt>
          <dd className="font-mono font-medium tabular-nums text-white" data-testid="order-estimate">
            {amount > 0n ? (kind === 'buy' ? `≈ ${formatShares(estimate.receive)} shares` : `≈ ${formatUsdc(estimate.receive, { unit: 'cUSDC' })}`) : '—'}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-muted">
            <Tooltip content="The fee is charged on buys only, never on sells. It goes to the market's noise fund, the money that pays for the blur.">
              <span className="cursor-help underline decoration-dotted underline-offset-2">Fee ({formatPct(market.feeBps / 10_000, market.feeBps % 100 === 0 ? 0 : 1)} on buys)</span>
            </Tooltip>
          </dt>
          <dd className="font-mono tabular-nums text-text" data-testid="order-fee">
            {amount > 0n ? (kind === 'buy' ? formatUsdc(estimate.fee) : 'None') : '—'}
          </dd>
        </div>
        {kind === 'buy' && (
          <div className="flex items-baseline justify-between gap-3 border-t border-white/[0.04] pt-2">
            <dt className="text-muted">If {side === 'yes' ? 'Yes' : 'No'} wins you receive</dt>
            <dd className="font-mono font-medium tabular-nums text-yes">{amount > 0n ? `≈ ${formatUsdc(estimate.receive)}` : '—'}</dd>
          </div>
        )}
      </dl>

      <PrivacyMeter amount={amount} blur={market.blur} unit={kind === 'buy' ? 'USDC' : 'shares'} className="mt-4" />
      </>
      )}

      {/* What happens next */}
      <div className="mt-4 space-y-3">
        {!trading ? (
          <Notice tone="info" title={market.outcome === 'open' ? 'Trading has ended' : 'This market is resolved'}>
            {market.outcome === 'open' ? 'No new orders are taken. The market is waiting for its answer.' : 'No new orders are taken. If you hold shares, redeem them under Your position.'}
          </Notice>
        ) : !wallet.connected ? (
          <button type="button" onClick={() => connectWallet(wallet)} className="btn-primary w-full">
            Connect wallet to trade
          </button>
        ) : !wallet.rightChain ? (
          <button type="button" onClick={() => wallet.switchChain()} className="btn-primary w-full">
            Switch to {api.chainName}
          </button>
        ) : balances && !balances.operatorApproved ? (
          <div className="rounded-xl border border-lamp/25 bg-lamp/[0.04] p-3.5" data-testid="approve-step">
            <p className="flex items-center gap-2 text-sm font-semibold text-white">
              <ShieldCheck className="h-4 w-4 text-lamp" />
              One-time step before your first order
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-text">
              Let the market contract take cUSDC for the orders you send, and nothing else. You do this once.
            </p>
            <ActionButton variant="primary" size="md" className="mt-3 w-full" wrapperClassName="w-full" action={(onStep) => api.approveMarkets(onStep)}>
              Allow the market to take cUSDC
            </ActionButton>
          </div>
        ) : (
          <>
            {earlierClearing && !inFlight && (
              <Notice tone="info">Your earlier order is clearing. You can send the next one as soon as that batch has a price.</Notice>
            )}
            <button type="button" onClick={() => void submit()} disabled={amount === 0n || tooMuch || inFlight || earlierClearing} className="btn-primary flex w-full items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0" data-testid="place-order">
              <Lock className="h-4 w-4" />
              {inFlight ? 'Order in progress' : `Seal and send: ${kind} ${side === 'yes' ? 'Yes' : 'No'}`}
            </button>
          </>
        )}

        {showStepper && (
          <>
            <OrderStepper action={order.state} receipt={order.state.status === 'error' || order.busy ? undefined : receipt} market={market} batches={batches} position={position} now={now} />
            {!inFlight && (
              <button
                type="button"
                onClick={() => {
                  order.reset()
                  if (receipt) setDismissed(receipt.txHash)
                }}
                className="w-full text-center text-xs font-medium text-muted underline-offset-2 hover:text-white hover:underline"
              >
                Clear this and place another order
              </button>
            )}
          </>
        )}
      </div>

      <p className="mt-4 flex gap-2 border-t border-white/[0.04] pt-4 text-xs leading-relaxed text-muted">
        <Lock aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-400" />
        <span>
          Your browser encrypts the side and the size before anything is sent. Your wallet address, the market and the time of the order are public.
        </span>
      </p>
    </section>
  )
}
