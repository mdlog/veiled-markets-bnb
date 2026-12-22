import { api, type Market } from '@/lib/api'
import { formatCents, formatDateTime, formatPct, formatSpan, formatUsdc } from '@/lib/format'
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
  return (
    <section className="glass-card p-5" aria-labelledby="facts-title">
      <h2 id="facts-title" className="mb-2 text-heading text-white">
        Market facts
      </h2>
      <dl className="divide-y divide-white/[0.04]">
        <Fact label={<Hint label="Liquidity" tip="The USDC the creator put into the pool that every batch trades against. More liquidity means an order moves the price less." />}>{formatUsdc(market.liquidity)}</Fact>
        <Fact label={<Hint label="Blur" tip="The size of the random order the noise fund adds to each side of every batch. Orders well below the blur are hidden in the batch totals." />}>{formatUsdc(market.blur)}</Fact>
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
    </section>
  )
}
