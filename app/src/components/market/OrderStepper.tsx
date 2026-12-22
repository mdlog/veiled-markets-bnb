// The life of one order, from the browser to the fill:
//
//   Encrypting → Confirm in wallet → Sealed in batch #N → Clearing → Filled
//
// The first three stages follow the action's own steps (OnStep). The last two follow the chain: the batch the order
// went into is read from the market's batches until it has cleared (or was refunded) and the order is settled.
import { Check, Loader2, X } from 'lucide-react'
import type { Batch, Market, Position } from '@/lib/api'
import { cn } from '@/lib/cn'
import { estimateFill } from '@/lib/batch-math'
import { formatCents, formatDuration, formatShares, formatUsdc } from '@/lib/format'
import { sealsIn, VOID_REASON } from '@/lib/market'
import type { Receipt } from '@/lib/receipts'
import type { ActionState } from '@/lib/useAction'
import { Address } from '../ui/Address'

export type OrderStage = 'encrypting' | 'wallet' | 'sending' | 'waiting' | 'clearing' | 'crediting' | 'filled' | 'refunded' | 'failed'

export interface OrderProgress {
  stage: OrderStage
  /** The batch the order is in, once known. */
  batch?: Batch
}

/** Where an order is, from the action's state, the receipt of the sent order and the chain's public record. */
export function orderProgress(action: ActionState, receipt: Receipt | undefined, market: Market, batches: Batch[], position: Position | undefined): OrderProgress {
  if (action.status === 'error') return { stage: 'failed' }
  if (action.status === 'running' || !receipt) {
    if (action.step === 'wallet') return { stage: 'wallet' }
    if (action.step === 'pending') return { stage: 'sending' }
    return { stage: 'encrypting' }
  }
  if (market.openBatch.id === receipt.batch) return { stage: 'waiting', batch: market.openBatch }
  const batch = batches.find((b) => b.id === receipt.batch)
  if (!batch || batch.state === 'sealed') return { stage: 'clearing', batch }
  // Cleared or refunded, but the order itself is settled in a separate step.
  if (position?.order?.batch === receipt.batch) return { stage: 'crediting', batch }
  return { stage: batch.state === 'voided' ? 'refunded' : 'filled', batch }
}

/** Which of the five rows a stage belongs to. */
const ROW: Record<OrderStage, number> = { encrypting: 0, wallet: 1, sending: 2, waiting: 3, clearing: 3, crediting: 4, filled: 5, refunded: 5, failed: -1 }

function Row({ state, title, children }: { state: 'done' | 'current' | 'todo' | 'failed'; title: React.ReactNode; children?: React.ReactNode }) {
  return (
    <li className="relative flex gap-3 pb-4 last:pb-0" data-state={state}>
      <span aria-hidden className="absolute bottom-0 left-[9px] top-5 w-px bg-white/[0.08] [li:last-child>&]:hidden" />
      <span
        className={cn(
          'relative z-10 mt-0.5 flex h-[19px] w-[19px] shrink-0 items-center justify-center rounded-full border',
          state === 'done' && 'border-yes/50 bg-yes/15 text-yes',
          state === 'current' && 'border-lamp/60 bg-lamp/15 text-lamp',
          state === 'todo' && 'border-white/[0.12] text-transparent',
          state === 'failed' && 'border-no/50 bg-no/15 text-no',
        )}
      >
        {state === 'done' && <Check className="h-3 w-3" strokeWidth={3} />}
        {state === 'current' && <Loader2 className="h-3 w-3 animate-spin" />}
        {state === 'failed' && <X className="h-3 w-3" strokeWidth={3} />}
      </span>
      <div className="min-w-0 flex-1">
        <p className={cn('text-sm font-semibold', state === 'todo' ? 'text-muted' : 'text-white')}>{title}</p>
        {children && state !== 'todo' && <div className="mt-0.5 text-xs leading-relaxed text-text">{children}</div>}
      </div>
    </li>
  )
}

export function OrderStepper({
  action,
  receipt,
  market,
  batches,
  position,
  now,
  className,
}: {
  action: ActionState
  receipt: Receipt | undefined
  market: Market
  batches: Batch[]
  position: Position | undefined
  now: number
  className?: string
}) {
  const { stage, batch } = orderProgress(action, receipt, market, batches, position)
  const failedAt = stage === 'failed' ? (action.step === 'wallet' ? 1 : action.step === 'pending' ? 2 : 0) : -1
  const at = stage === 'failed' ? failedAt : ROW[stage]
  const rowState = (row: number): 'done' | 'current' | 'todo' | 'failed' => {
    if (stage === 'failed') return row < failedAt ? 'done' : row === failedAt ? 'failed' : 'todo'
    if (row < at) return 'done'
    if (row === at) return 'current'
    return 'todo'
  }
  const finished = stage === 'filled' || stage === 'refunded'
  const wait = stage === 'waiting' ? sealsIn(market, now) : null
  const fill = receipt && batch?.state === 'cleared' && batch.price !== undefined ? estimateFill(receipt.kind, receipt.side, receipt.amount, batch.price, market.feeBps) : undefined
  const sideWord = receipt ? receipt.side.toUpperCase() : ''

  return (
    <div className={cn('rounded-xl border border-white/[0.06] bg-white/[0.02] p-4', className)} data-testid="order-stepper" data-stage={stage} aria-live="polite">
      <p className="label-mono mb-3 text-muted">Your order{receipt ? ` · ${receipt.kind === 'buy' ? 'buy' : 'sell'} ${sideWord}` : ''}</p>
      <ol>
        <Row state={rowState(0)} title="Encrypting">
          Your browser turns the order into four encrypted amounts and one proof that they are well formed.
          {stage === 'encrypting' && <span data-testid="encrypting-note"> This can take a few seconds the first time, while the encryption keys load.</span>}
        </Row>
        <Row state={rowState(1)} title="Confirm in wallet">
          The transaction names your wallet and this market. The amounts in it are ciphertext.
        </Row>
        <Row state={rowState(2)} title={receipt ? `Sealed in batch #${receipt.batch}` : 'Sealed in a batch'}>
          {receipt ? (
            <>
              On chain. <Address value={receipt.txHash} kind="tx" copy={false} />
            </>
          ) : (
            'Waiting for the chain to include it.'
          )}
        </Row>
        <Row state={rowState(3)} title="Clearing">
          {stage === 'waiting' &&
            (wait === null ? 'The batch is open.' : wait > 0 ? `The batch is open for ${formatDuration(wait)} more. You can still cancel.` : 'The batch can be sealed now. Waiting for the keeper.')}
          {stage === 'clearing' && 'The batch is sealed. Its totals, with the noise order mixed in, are being decrypted to find one price for everyone.'}
          {at > 3 && batch?.state === 'cleared' && batch.price !== undefined && <>Cleared at Yes {formatCents(batch.price)} for everyone in the batch.</>}
          {at > 3 && batch?.state === 'voided' && <>The batch was not cleared.</>}
        </Row>
        <Row state={finished ? 'done' : rowState(4)} title={stage === 'refunded' ? 'Refunded' : 'Filled'}>
          {stage === 'crediting' && 'The batch has a price. Your fill is being credited.'}
          {stage === 'filled' && receipt && fill && (
            <>
              {receipt.kind === 'buy' ? (
                <>
                  About {formatShares(fill.receive)} {sideWord} shares for {formatUsdc(receipt.amount)}, at {formatCents(receipt.side === 'yes' ? (batch?.price ?? 0) : 1 - (batch?.price ?? 0))} a share.
                </>
              ) : (
                <>
                  About {formatUsdc(fill.receive, { unit: 'cUSDC' })} for {formatShares(receipt.amount)} {sideWord} shares.
                </>
              )}{' '}
              The exact figure is in your sealed position: reveal it to check.
            </>
          )}
          {stage === 'refunded' && (
            <>
              {batch?.voidReason ? `${VOID_REASON[batch.voidReason]}.` : 'The batch was refunded.'} Everything you put in is back in your balance.
            </>
          )}
        </Row>
      </ol>
      {stage === 'failed' && (
        <p role="alert" className="mt-3 rounded-lg border border-no/30 bg-no/[0.06] p-2.5 text-xs leading-relaxed text-surface-100">
          {action.error} <span className="text-text">It stopped here. The order was not placed.</span>
        </p>
      )}
    </div>
  )
}
