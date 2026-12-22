// The steps anyone may run. A keeper (a small program) normally runs them for everybody; it holds no special rights.
// If it is offline, the market does not stop: these buttons send the same transactions from the user's wallet.
import { ChevronDown, Wrench } from 'lucide-react'
import { api, type Market, type OnStep, type Position } from '@/lib/api'
import { cn } from '@/lib/cn'
import { courtStage, staleFrom } from '@/lib/court'
import { formatDateTime } from '@/lib/format'
import { sealsIn } from '@/lib/market'
import { canOpenCrowd, canScore, staleScoresFrom } from '@/lib/pots'
import { ActionButton } from '../ActionButton'

/** A sealed batch whose totals have not come back for this long can be refunded by anyone (seconds). */
const STALE_BATCH = 86_400

interface KeeperStep {
  key: string
  label: string
  hint: string
  enabled: boolean
  run: (onStep: OnStep) => Promise<unknown>
}

export function KeeperFallback({ market, position, now, open, onToggle }: { market: Market; position: Position | undefined; now: number; open: boolean; onToggle: (open: boolean) => void }) {
  const wallet = api.useWallet()
  const pots = api.usePots(market.id).data ?? []
  const id = market.id
  const live = market.outcome === 'open'
  const wait = sealsIn(market, now)
  // After the end of trading the open batch can be sealed at once: it is the last one, and it still has to trade.
  const tradingOver = now >= market.tradingEnds
  const canSeal = live && !market.sealedBatch && market.openBatch.traders > 0 && (wait === 0 || tradingOver)
  const canClear = live && market.sealedBatch !== undefined
  // The market cannot end over orders: the last batch clears first, and "resolve" does that on its way.
  const pending = live && (market.sealedBatch !== undefined || market.openBatch.traders > 0)
  const canSettle = position?.order !== undefined && (position.order.batchState === 'cleared' || position.order.batchState === 'voided')
  const r = market.resolver
  const blocked = !wallet.connected || !wallet.rightChain

  // A court's count is not the answer at once, so "resolve" has work to do only when a vote is over and uncounted,
  // when the court has said its last word, or when the market's deadline has passed with no answer.
  const stage = r.kind === 'court' ? courtStage(r, now) : undefined
  const overdue = live && now > market.resolveBy
  const canResolve = live && (r.kind === 'chainlink' ? now >= r.resolveTime : stage === 'counting' || stage === 'second-counting' || stage === 'final' || overdue)
  const lastBatchFirst = pending && tradingOver ? ' The last batch has to clear first: this seals and clears it on the way.' : ''
  const resolveHint = !live
    ? 'Already resolved.'
    : r.kind === 'chainlink'
      ? canResolve
        ? `Works once the feed has reported after the market’s time.${lastBatchFirst}`
        : 'Too early.'
      : stage === 'counting'
        ? 'Voting is over: this closes the vote and opens its two counts.'
        : stage === 'second-counting'
          ? 'The second vote is over: this opens its two counts and resolves the market.'
          : stage === 'final'
            ? `The court has said its last word: this has the market take it.${lastBatchFirst}`
            : overdue
              ? `The deadline has passed with no answer: this ends the market as INVALID.${lastBatchFirst}`
              : stage === 'provisional'
                ? `Counted. The count can be disputed until ${formatDateTime(r.kind === 'court' ? (r.disputeUntil ?? 0) : 0)}.`
                : stage === 'second-voting'
                  ? 'The count was disputed. The second vote is still open.'
                  : 'Too early.'

  const stuck = market.sealedBatch
  const batchStaleAt = stuck ? stuck.sealedAt + STALE_BATCH : undefined
  const canVoidBatch = live && batchStaleAt !== undefined && now >= batchStaleAt

  const steps: KeeperStep[] = [
    {
      key: 'seal',
      label: 'Seal the batch',
      hint: canSeal ? (tradingOver ? 'Trading has ended. This is the last batch: its orders still trade.' : 'The open batch is ready.') : 'Nothing to seal right now.',
      enabled: canSeal,
      run: (onStep) => api.sealBatch(id, onStep),
    },
    { key: 'clear', label: 'Clear the batch', hint: canClear ? `Batch #${market.sealedBatch?.id} is waiting for its totals.` : 'No batch is waiting.', enabled: canClear, run: (onStep) => api.clearBatch(id, onStep) },
    { key: 'settle', label: 'Settle orders', hint: canSettle ? 'Your order can be credited.' : 'No order of yours is waiting.', enabled: canSettle, run: (onStep) => api.settleOrders(id, onStep) },
    { key: 'resolve', label: 'Resolve the market', hint: resolveHint, enabled: canResolve, run: (onStep) => api.resolve(id, onStep) },
    {
      key: 'void-batch',
      label: 'Refund a stuck batch',
      hint: canVoidBatch
        ? `Batch #${stuck?.id} has waited a day for its totals. This refunds every order in it, and the market can go on.`
        : batchStaleAt !== undefined
          ? `Batch #${stuck?.id} can be refunded if its totals are still missing on ${formatDateTime(batchStaleAt)}.`
          : 'No batch is waiting for its totals.',
      enabled: canVoidBatch,
      run: (onStep) => api.voidStaleBatch(id, onStep),
    },
  ]

  if (r.kind === 'court') {
    for (const round of ['first', 'second'] as const) {
      const from = staleFrom(r, round)
      if (round === 'second' && !r.second) continue
      steps.push({
        key: `void-tally-${round}`,
        label: round === 'first' ? 'End a stuck vote' : 'End a stuck second vote',
        hint:
          from === undefined
            ? 'No count is waiting to come back.'
            : now >= from
              ? 'The counts have not come back for a day. This ends the vote as undecided: bonds and reward go back.'
              : `If the counts are still missing on ${formatDateTime(from)}, this ends the vote as undecided.`,
        enabled: from !== undefined && now >= from,
        run: (onStep) => api.voidStaleTally(market, onStep, round),
      })
    }
  }

  steps.push({
    key: 'pay-creator',
    label: 'Pay the creator',
    hint: live ? 'After the market resolves: returns the pool and the noise fund to the creator.' : market.creatorPaid ? 'The creator has been paid.' : 'Returns what the pool and the noise fund are worth to the creator. Once.',
    enabled: !live && !market.creatorPaid,
    run: (onStep) => api.payCreator(id, onStep),
  })

  for (const pot of pots) {
    if (pot.scored) continue
    const ready = canOpenCrowd(pot, now)
    steps.push({
      key: `open-crowd-${pot.id}`,
      label: `Open the crowd forecast · pot #${pot.id}`,
      hint: pot.opening
        ? 'A sum is waiting: this fetches it and posts the mean.'
        : ready
          ? `${pot.unopened} new forecasts have joined: this opens their mean. No single forecast is opened.`
          : pot.unopened < 3
            ? `Needs three new forecasts. ${pot.unopened} so far.`
            : `Can be opened from ${formatDateTime(pot.nextOpeningAt)}.`,
      enabled: ready,
      run: (onStep) => api.openCrowdForecast(pot.id, onStep),
    })
    const small = pot.items < 3
    steps.push({
      key: `score-${pot.id}`,
      label: `Score the pot · pot #${pot.id}`,
      hint: canScore(pot, market)
        ? small
          ? 'The market has its outcome. Fewer than three forecasts joined, so this returns every stake and the subsidy without opening anything.'
          : 'The market has its outcome: this fixes how every forecast is paid.'
        : 'After the market resolves.',
      enabled: canScore(pot, market),
      run: (onStep) => api.scorePot(pot.id, onStep),
    })
    const staleAt = staleScoresFrom(pot)
    if (staleAt !== undefined) {
      steps.push({
        key: `void-scores-${pot.id}`,
        label: `Return a stuck pot · pot #${pot.id}`,
        hint:
          now >= staleAt
            ? 'The two sums that fix the payments have not come back for a day. This returns every stake and the subsidy.'
            : `If the two sums are still missing on ${formatDateTime(staleAt)}, this returns every stake and the subsidy.`,
        enabled: now >= staleAt,
        run: (onStep) => api.voidStaleScores(pot.id, onStep),
      })
    }
  }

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
              <li key={s.key} data-step={s.key}>
                <ActionButton variant="secondary" size="sm" className="w-full" wrapperClassName="w-full" disabled={!s.enabled || blocked} action={(onStep) => s.run(onStep)} data-testid={`keeper-${s.key}`}>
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
