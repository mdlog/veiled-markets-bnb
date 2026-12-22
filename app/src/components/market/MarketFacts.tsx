import { useState } from 'react'
import { api, type Market } from '@/lib/api'
import { formatCents, formatDateTime, formatPct, formatSpan, formatUsdc } from '@/lib/format'
import { ActionButton } from '../ActionButton'
import { AmountDialog } from '../AmountDialog'
import { Address } from '../ui/Address'
import { Fact } from '../ui/kit'
import { Tooltip } from '../ui/Tooltip'

const Hint = ({ label, tip }: { label: string; tip: string }) => (
  <Tooltip content={tip}>
    <span className="cursor-help underline decoration-dotted underline-offset-2">{label}</span>
  </Tooltip>
)

/** The market's public settings and the contracts behind it. */
export function MarketFacts({ market }: { market: Market }) {
  const wallet = api.useWallet()
  const balances = api.useBalances().data
  const [topUp, setTopUp] = useState(false)
  const live = market.outcome === 'open'
  const chip = 'rounded-md border border-white/[0.1] px-1.5 py-0.5 text-[11px] font-semibold text-lamp transition-colors hover:bg-lamp/10'
  return (
    <section className="glass-card p-5" aria-labelledby="facts-title">
      <h2 id="facts-title" className="mb-2 text-heading text-white">
        Market facts
      </h2>
      <dl className="divide-y divide-white/[0.04]">
        <Fact label={<Hint label="Liquidity" tip="The USDC the creator put into the pool that every batch trades against. More liquidity means an order moves the price less." />}>{formatUsdc(market.liquidity)}</Fact>
        <Fact label={<Hint label="Blur" tip="The size of the random order the noise fund adds to each side of every batch. Orders well below the blur are hidden in the batch totals." />}>
          {formatUsdc(market.blur)} <span className="text-muted">· 2^{market.blurBits} units</span>
        </Fact>
        <Fact
          label={
            <Hint
              label="Noise fund"
              tip="Pays for the random order in every batch, from the creator’s funding and the fee on buys. Its balance is sealed. If it cannot pay for a batch, that batch is refunded, and anyone can top the fund up. What is left goes to the creator when the market is over."
            />
          }
        >
          <span className="inline-flex flex-wrap items-center justify-end gap-2" data-testid="noise-fund">
            {live ? 'Balance sealed' : market.creatorPaid ? 'Paid out to the creator' : 'Not paid out yet'}
            {live && wallet.connected && (
              <button type="button" onClick={() => setTopUp(true)} className={chip} data-testid="top-up-fund">
                Top up
              </button>
            )}
          </span>
        </Fact>
        <Fact label={<Hint label="Fee" tip="Charged on buys only, never on sells. It goes to the noise fund, which pays for the blur." />}>{formatPct(market.feeBps / 10_000, market.feeBps % 100 === 0 ? 0 : 1)} on buys</Fact>
        <Fact label={<Hint label="Batch length" tip="How long a batch takes orders, counted from its first order." />}>{formatSpan(market.batchSeconds)}</Fact>
        <Fact label="Batches cleared">{market.clearedBatches}</Fact>
        <Fact label={<Hint label="Volume" tip="Everything bought in cleared batches, noise orders included." />}>{formatUsdc(market.volume)}</Fact>
        <Fact label="Last price">Yes {formatCents(market.price)}</Fact>
        <Fact label={<Hint label="Pool reserves" tip="The Yes and No shares the pool holds. Public: the price follows from them." />}>
          {formatUsdc(market.reserveYes, { unit: 'Yes' })} · {formatUsdc(market.reserveNo, { unit: 'No' })}
        </Fact>
        <Fact label="Opened">{formatDateTime(market.createdAt)}</Fact>
        <Fact label="Trading ends">{formatDateTime(market.tradingEnds)}</Fact>
        <Fact label={<Hint label="Resolve by" tip="If the market has no answer by this time, anyone can cancel it as INVALID, and both sides are paid at the last price." />}>{formatDateTime(market.resolveBy)}</Fact>
        <Fact label="Creator">
          <Address value={market.creator} copy={false} />
        </Fact>
        {!live && (
          <Fact label={<Hint label="Creator’s payout" tip="After the outcome, what the pool and the noise fund are worth goes back to the creator, as cUSDC. Anyone may send that transaction, once." />}>
            <span className="inline-flex flex-wrap items-center justify-end gap-2" data-testid="creator-payout">
              {market.creatorPaid ? (
                'Paid'
              ) : wallet.connected ? (
                <ActionButton variant="secondary" size="xs" action={(onStep) => api.payCreator(market.id, onStep)} doneLabel="Paid" data-testid="pay-creator">
                  Pay the creator
                </ActionButton>
              ) : (
                'Not paid yet · any wallet can send it'
              )}
            </span>
          </Fact>
        )}
        <Fact label="Markets contract">
          <Address value={api.addresses.markets} copy={false} />
        </Fact>
        <Fact label="cUSDC token">
          <Address value={api.addresses.token} copy={false} />
        </Fact>
        <Fact label={market.resolver.kind === 'chainlink' ? 'Chainlink resolver' : 'Sealed court'}>
          <Address value={market.resolver.address} copy={false} />
        </Fact>
      </dl>
      <AmountDialog
        open={topUp}
        onOpenChange={setTopUp}
        title="Top up the noise fund"
        description="The noise fund pays for the random order that hides small orders in every batch. If it runs dry, batches are refunded instead of cleared."
        unit="USDC"
        available={balances?.usdc}
        presets={['10', '50', '200']}
        submitLabel="Top up the noise fund"
        action={(amount, onStep) => api.topUpFund(market.id, amount, onStep)}
        note={
          <>
            Paid in plain USDC, so the amount and your address are public. It is a gift to this market: what the fund holds at the end goes to the market’s creator, not back to
            you.
          </>
        }
      />
    </section>
  )
}
