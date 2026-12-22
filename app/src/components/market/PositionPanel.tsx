// The wallet's stake in one market: its Yes and No shares (sealed), what they are worth once revealed, the order
// that is waiting, and Redeem once the market has its answer.
import { Eye } from 'lucide-react'
import { api, NO_HANDLE, type Market, type Position } from '@/lib/api'
import { formatCents, formatUnits, formatUsdc } from '@/lib/format'
import { payoutPerShare } from '@/lib/market'
import { revealHandles, useSealedNumber } from '@/lib/reveal'
import { ActionButton } from '../ActionButton'
import { SealedValue } from '../SealedValue'
import { Button, VisibilityTag } from '../ui/kit'

/** shares × a price between 0 and 1, in 6-decimal units. */
const times = (shares: bigint, price: number) => (shares * BigInt(Math.round(price * 1e6))) / 1_000_000n

const ORDER_STATE: Record<string, string> = {
  open: 'waiting in the open batch',
  sealed: 'in a sealed batch, clearing',
  cleared: 'cleared, being credited',
  voided: 'refunded, being returned',
}

export function PositionPanel({ market, position }: { market: Market; position: Position | undefined }) {
  const wallet = api.useWallet()
  const yes = useSealedNumber(position?.yes)
  const no = useSealedNumber(position?.no)
  const payout = payoutPerShare(market)
  const resolved = market.outcome !== 'open'
  const empty = position !== undefined && position.yes.handle === NO_HANDLE && position.no.handle === NO_HANDLE
  const known = yes !== undefined && no !== undefined
  const worth = known ? times(yes, payout ? payout.yes : market.price) + times(no, payout ? payout.no : 1 - market.price) : undefined
  const sealedHandles = position ? [position.yes.handle, position.no.handle].filter((h) => h !== NO_HANDLE) : []

  return (
    <section className="glass-card p-5" aria-labelledby="position-title">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 id="position-title" className="text-heading text-white">
          Your position
        </h2>
        <VisibilityTag kind="private" />
      </div>

      {!wallet.connected ? (
        <p className="text-sm leading-relaxed text-muted">Connect a wallet to see your shares in this market.</p>
      ) : !position ? (
        <div className="space-y-2" aria-hidden>
          <div className="skeleton h-8 w-full" />
          <div className="skeleton h-8 w-full" />
        </div>
      ) : (
        <>
          <dl className="divide-y divide-white/[0.04]">
            <div className="flex min-h-[2.5rem] items-center justify-between gap-3 py-1.5">
              <dt className="text-sm font-medium text-yes-400">Yes shares</dt>
              <dd>
                <SealedValue sealed={position.yes} contract="markets" label="Yes shares" size="sm" slot={`m${market.id}:yes`} />
              </dd>
            </div>
            <div className="flex min-h-[2.5rem] items-center justify-between gap-3 py-1.5">
              <dt className="text-sm font-medium text-no-400">No shares</dt>
              <dd>
                <SealedValue sealed={position.no} contract="markets" label="No shares" size="sm" slot={`m${market.id}:no`} />
              </dd>
            </div>
            <div className="flex min-h-[2.5rem] items-center justify-between gap-3 py-1.5">
              <dt className="text-sm text-text">{resolved ? 'Redeem pays' : `Worth at Yes ${formatCents(market.price)}`}</dt>
              <dd className="font-mono text-sm font-medium tabular-nums text-white" data-testid="position-worth">
                {worth !== undefined ? formatUsdc(worth, { unit: resolved ? 'cUSDC' : 'USDC' }) : <span className="text-xs font-normal text-muted">Reveal your shares to see</span>}
              </dd>
            </div>
          </dl>

          {sealedHandles.length > 0 && !known && (
            <Button variant="lamp" size="sm" className="mt-3 w-full" onClick={() => void revealHandles(sealedHandles, 'markets').catch(() => undefined)}>
              <Eye className="h-3.5 w-3.5" />
              Reveal both with one signature
            </Button>
          )}

          {position.order && (
            <div className="mt-4 rounded-xl border border-lamp/20 bg-lamp/[0.04] p-3" data-testid="pending-order">
              <p className="text-sm font-semibold text-white">Order in batch #{position.order.batch}</p>
              <p className="mt-0.5 text-xs leading-relaxed text-text">
                It is {ORDER_STATE[position.order.batchState]}. Its amounts are sealed: see them under What the chain sees.
              </p>
              {position.order.batchState === 'open' && (
                <ActionButton variant="secondary" size="sm" className="mt-2.5" action={(onStep) => api.cancelOrder(market.id, onStep)}>
                  Cancel order
                </ActionButton>
              )}
              {position.order.batchState === 'open' && <p className="mt-1.5 text-[11px] text-muted">You can cancel until the batch seals. Everything you put in comes back.</p>}
            </div>
          )}

          {resolved && (
            <div className="mt-4 border-t border-white/[0.04] pt-4">
              {empty && !position.order ? (
                <p className="text-sm text-muted">Nothing to redeem here. Either you held no shares, or you have already redeemed them.</p>
              ) : (
                <>
                  <p className="text-xs leading-relaxed text-text">
                    {market.outcome === 'invalid'
                      ? `The market is INVALID, so both sides are paid at the last price: ${formatCents(market.price)} per Yes share and ${formatCents(1 - market.price)} per No share.`
                      : `Each ${market.outcome === 'yes' ? 'Yes' : 'No'} share pays 1 USDC. ${market.outcome === 'yes' ? 'No' : 'Yes'} shares pay nothing.`}{' '}
                    The payout arrives as cUSDC, so its amount stays sealed. Winners and losers use the same button.
                  </p>
                  {known && worth === 0n && <p className="mt-1.5 text-xs text-muted">Your side lost: redeeming pays {formatUnits(0n)} and clears the position.</p>}
                  <ActionButton variant="primary" size="md" className="mt-3 w-full" wrapperClassName="w-full" action={(onStep) => api.redeem(market.id, onStep)} doneLabel="Redeemed">
                    Redeem
                  </ActionButton>
                </>
              )}
            </div>
          )}

          {!resolved && empty && !position.order && <p className="mt-3 text-xs leading-relaxed text-muted">You hold no shares in this market yet.</p>}
        </>
      )}
    </section>
  )
}
