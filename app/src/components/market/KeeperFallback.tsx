// The steps anyone may run. A keeper (a small program) normally runs them for everybody; it holds no special rights.
// If it is offline, the market does not stop: these buttons send the same transactions from the user's wallet.
import { ChevronDown, Wrench } from 'lucide-react'
import { api, type Market, type OnStep, type Position } from '@/lib/api'
import { cn } from '@/lib/cn'
import { sealsIn } from '@/lib/market'
import { ActionButton } from '../ActionButton'

export function KeeperFallback({ market, position, now, open, onToggle }: { market: Market; position: Position | undefined; now: number; open: boolean; onToggle: (open: boolean) => void }) {
  const wallet = api.useWallet()
  const live = market.outcome === 'open'
  const wait = sealsIn(market, now)
  const canSeal = live && !market.sealedBatch && wait === 0
  const canClear = live && market.sealedBatch !== undefined
  const canSettle = position?.order !== undefined && (position.order.batchState === 'cleared' || position.order.batchState === 'voided')
  const r = market.resolver
  const canResolve = live && (r.kind === 'chainlink' ? now >= r.resolveTime : now >= r.votingCloses)
  const blocked = !wallet.connected || !wallet.rightChain

  const steps = [
    { key: 'seal', label: 'Seal the batch', hint: canSeal ? 'The open batch is ready.' : 'Nothing to seal right now.', enabled: canSeal, run: (id: number, onStep: OnStep) => api.sealBatch(id, onStep) },
    { key: 'clear', label: 'Clear the batch', hint: canClear ? `Batch #${market.sealedBatch?.id} is waiting for its totals.` : 'No batch is waiting.', enabled: canClear, run: (id: number, onStep: OnStep) => api.clearBatch(id, onStep) },
    { key: 'settle', label: 'Settle orders', hint: canSettle ? 'Your order can be credited.' : 'No order of yours is waiting.', enabled: canSettle, run: (id: number, onStep: OnStep) => api.settleOrders(id, onStep) },
    { key: 'resolve', label: 'Resolve the market', hint: canResolve ? (r.kind === 'chainlink' ? 'Works once the feed has reported after the market’s time.' : r.tally ? 'The count is in. Works once it is final.' : 'The count can be opened now.') : live ? 'Too early.' : 'Already resolved.', enabled: canResolve, run: (id: number, onStep: OnStep) => api.resolve(id, onStep) },
  ] as const

  return (
    <section className="rounded-2xl border border-white/[0.05] bg-white/[0.015]" id="keeper" data-testid="keeper-fallback">
      <button type="button" onClick={() => onToggle(!open)} aria-expanded={open} className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left">
        <span className="flex items-center gap-2 text-sm font-medium text-text">
          <Wrench aria-hidden className="h-3.5 w-3.5" />
          Keeper offline? Run this step yourself
        </span>
        <ChevronDown aria-hidden className={cn('h-4 w-4 text-muted transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="border-t border-white/[0.05] px-5 pb-5 pt-4">
          <p className="mb-4 text-xs leading-relaxed text-muted">
            A keeper is a program that runs these steps for everyone. It has no special rights: every step is open to any wallet and costs only gas. Running one cannot change a
            price or a result. The numbers come from the chain and are checked by it.
          </p>
          <ul className="grid gap-3 sm:grid-cols-2">
            {steps.map((s) => (
              <li key={s.key}>
                <ActionButton variant="secondary" size="sm" className="w-full" wrapperClassName="w-full" disabled={!s.enabled || blocked} action={(onStep) => s.run(market.id, onStep)}>
                  {s.label}
                </ActionButton>
                <p className="mt-1 text-[11px] text-muted">{s.hint}</p>
              </li>
            ))}
          </ul>
          {blocked && <p className="mt-3 text-[11px] text-muted">Connect a wallet on {api.chainName} to run a step.</p>}
        </div>
      )}
    </section>
  )
}
