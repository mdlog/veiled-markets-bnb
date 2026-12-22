import { ArrowRight, Droplets, Eye, Wallet as WalletIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ActionButton } from '@/components/ActionButton'
import { AmountDialog } from '@/components/AmountDialog'
import { AppShell, PageHeading } from '@/components/AppShell'
import { EmptyState } from '@/components/EmptyState'
import { CourtClaims } from '@/components/portfolio/CourtClaims'
import { MyForecasts } from '@/components/portfolio/MyForecasts'
import { SealedValue } from '@/components/SealedValue'
import { GasButton } from '@/components/WalletButton'
import { Address } from '@/components/ui/Address'
import { Button, VisibilityTag } from '@/components/ui/kit'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { Tooltip } from '@/components/ui/Tooltip'
import { api, LOW_GAS, NO_HANDLE, type Market, type Position } from '@/lib/api'
import { formatBnb, formatCents, formatUsdc } from '@/lib/format'
import { payoutPerShare, statusOf } from '@/lib/market'
import { keepReadable, revealHandles, useSealedNumber } from '@/lib/reveal'
import { useNow } from '@/lib/time'
import { usePageTitle } from '@/lib/usePageTitle'
import { connectWallet } from '@/lib/wallet-ui'

const times = (shares: bigint, price: number) => (shares * BigInt(Math.round(price * 1e6))) / 1_000_000n
const held = (p: Position) => p.yes.handle !== NO_HANDLE || p.no.handle !== NO_HANDLE

/** What a position is worth: at the last price while the market is open, at its payout once resolved. */
function Worth({ market, position }: { market: Market; position: Position }) {
  const yes = useSealedNumber(position.yes)
  const no = useSealedNumber(position.no)
  if (yes === undefined || no === undefined) return <span className="text-xs text-muted">Sealed</span>
  const pay = payoutPerShare(market)
  return <span className="font-mono text-sm tabular-nums text-white">{formatUsdc(times(yes, pay ? pay.yes : market.price) + times(no, pay ? pay.no : 1 - market.price))}</span>
}

function PositionRow({ market, position, now }: { market: Market; position: Position; now: number }) {
  const status = statusOf(market, now)
  return (
    <tr className="border-t border-white/[0.04] align-middle" data-testid="position-row">
      <td className="py-3.5 pr-4">
        <Link to={`/market/${market.id}`} className="line-clamp-2 text-sm font-medium text-white hover:text-brand-300">
          {market.question}
        </Link>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <StatusBadge label={status.label} tone={status.tone} />
          {market.outcome === 'open' && <span className="text-xs tabular-nums text-muted">Yes {formatCents(market.price)}</span>}
        </div>
      </td>
      <td className="py-3.5 pr-4">
        <SealedValue sealed={position.yes} contract="markets" label="Yes shares" size="sm" slot={`m${market.id}:yes`} showHandle={false} />
      </td>
      <td className="py-3.5 pr-4">
        <SealedValue sealed={position.no} contract="markets" label="No shares" size="sm" slot={`m${market.id}:no`} showHandle={false} />
      </td>
      <td className="py-3.5 pr-4">
        <Worth market={market} position={position} />
      </td>
      <td className="py-3.5 text-right">
        {market.outcome !== 'open' ? (
          <ActionButton variant="primary" size="sm" action={(onStep) => api.redeem(market.id, onStep)} doneLabel="Redeemed">
            Redeem
          </ActionButton>
        ) : (
          <Link to={`/market/${market.id}`} className="inline-flex items-center gap-1 text-xs font-semibold text-brand-400 hover:text-brand-300">
            Trade
            <ArrowRight className="h-3 w-3" />
          </Link>
        )}
      </td>
    </tr>
  )
}

function WalletCard() {
  const wallet = api.useWallet()
  const balances = api.useBalances().data
  const [dialog, setDialog] = useState<'mint' | 'shield' | 'unshield' | null>(null)
  const cusdc = useSealedNumber(balances?.cusdc)

  return (
    <section className="glass-card overflow-hidden" aria-labelledby="wallet-title">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.04] px-5 py-4 sm:px-6">
        <div>
          <h2 id="wallet-title" className="text-heading text-white">
            Your wallet
          </h2>
          {wallet.address && (
            <p className="mt-0.5 text-xs text-muted">
              <Address value={wallet.address} /> <span className="ml-1">· public on chain</span>
            </p>
          )}
        </div>
        <ActionLink onClick={() => setDialog('mint')} icon={<Droplets className="h-3.5 w-3.5" />}>
          Get test USDC
        </ActionLink>
      </div>

      <div className="grid divide-y divide-white/[0.04] md:grid-cols-3 md:divide-x md:divide-y-0">
        <div className="p-5 sm:p-6">
          <div className="flex items-center justify-between">
            <p className="label-mono text-muted">BNB · for gas</p>
            <VisibilityTag kind="public" label="Public" />
          </div>
          <p className="mt-3 font-display text-3xl tabular-nums text-white">{balances ? formatBnb(balances.bnb) : '—'}</p>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            Pays for transactions. {!api.explorer ? 'On a local node this is the node’s own coin, and the node tops the wallet up.' : wallet.requestGas ? 'Test BNB comes from this app’s faucet, or from the BNB Chain faucet.' : 'Test BNB comes from the BNB Chain faucet.'}
          </p>
          {balances && balances.bnb < LOW_GAS && wallet.rightChain && <GasButton wallet={wallet} className="mt-3" />}
        </div>

        <div className="p-5 sm:p-6">
          <div className="flex items-center justify-between">
            <p className="label-mono flex items-center gap-1.5 text-muted">
              <img src="/usdc-logo.svg" alt="" className="h-3.5 w-3.5 rounded-full" />
              USDC · plain
            </p>
            <VisibilityTag kind="public" label="Public" />
          </div>
          <p className="mt-3 font-display text-3xl tabular-nums text-white" data-testid="usdc-balance">
            {balances ? formatUsdc(balances.usdc, { unit: false }) : '—'}
          </p>
          <p className="mt-2 text-xs leading-relaxed text-muted">An ordinary token balance. Shield it to trade.</p>
          <Button variant="primary" size="sm" className="mt-3" onClick={() => setDialog('shield')} disabled={!balances}>
            Shield
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </div>

        <div className="hatch-lamp p-5 sm:p-6">
          <div className="flex items-center justify-between">
            <p className="label-mono flex items-center gap-1.5 text-muted">
              <img src="/usdc-logo.svg" alt="" className="h-3.5 w-3.5 rounded-full" />
              cUSDC · sealed
            </p>
            <VisibilityTag kind="private" />
          </div>
          <div className="mt-3 min-h-[2.25rem]">{balances ? <SealedValue sealed={balances.cusdc} contract="token" label="cUSDC balance" size="lg" slot="cusdc" caption /> : <span className="font-display text-3xl text-white">—</span>}</div>
          <p className="mt-2 text-xs leading-relaxed text-muted">Confidential USDC: the same money, stored encrypted. Orders are paid from it and fills are paid into it.</p>
          <Button variant="secondary" size="sm" className="mt-3" onClick={() => setDialog('unshield')} disabled={!balances}>
            Unshield
          </Button>
        </div>
      </div>

      {/* A payout the token did not move when it was due stays owed by the markets contract. Usually that is zero. */}
      {balances && balances.owed.handle !== NO_HANDLE && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.04] px-5 py-3.5 sm:px-6" data-testid="owed-row">
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 text-xs font-semibold text-surface-100">
              Held back by the markets contract
              <SealedValue sealed={balances.owed} contract="markets" label="what the markets contract still owes you" size="sm" unit="cUSDC" showHandle={false} />
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-muted">
              If the token could not move a payout to you when it was due, the rest is kept here and added to your next payout. It is usually zero. Collect sends it now.
            </p>
          </div>
          <ActionButton variant="secondary" size="sm" action={(onStep) => api.claimOwed(onStep)} data-testid="claim-owed">
            Collect
          </ActionButton>
        </div>
      )}

      <AmountDialog
        open={dialog === 'mint'}
        onOpenChange={(o) => !o && setDialog(null)}
        title="Get test USDC"
        description="The test token has a public mint. It has no value and exists so you can try the market."
        unit="USDC"
        presets={['100', '500', '1000']}
        submitLabel="Mint test USDC"
        action={(amount, onStep) => api.mintTestUsdc(amount, onStep)}
      />
      <AmountDialog
        open={dialog === 'shield'}
        onOpenChange={(o) => !o && setDialog(null)}
        title="Shield USDC"
        description="Turns plain USDC into cUSDC, a balance stored encrypted on chain."
        unit="USDC"
        available={balances?.usdc}
        presets={['25', '100']}
        submitLabel="Shield"
        action={(amount, onStep) => api.shield(amount, onStep)}
        note={
          <>
            Two confirmations: one lets the cUSDC contract take the USDC, one shields it. <strong className="font-semibold text-text">The amount you shield is public</strong>, because
            the deposit is a plain transfer. What you do with the cUSDC afterwards is not.
          </>
        }
      />
      <AmountDialog
        open={dialog === 'unshield'}
        onOpenChange={(o) => !o && setDialog(null)}
        title="Unshield cUSDC"
        description="Turns cUSDC back into plain USDC in your wallet."
        unit="cUSDC"
        available={cusdc}
        presets={['25', '100']}
        submitLabel="Unshield"
        action={(amount, onStep) => api.unshield(amount, onStep)}
        note={
          <>
            Two transactions with a short wait between them: the amount is decrypted before plain USDC can be paid out. <strong className="font-semibold text-text">The amount you
            unshield becomes public.</strong>
            {cusdc === undefined && ' Your balance is sealed, so this form cannot check it: reveal it first to be sure.'}
          </>
        }
      />
    </section>
  )
}

function ActionLink({ onClick, icon, children }: { onClick: () => void; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-1.5 text-xs font-semibold text-text transition-colors hover:border-brand-400/30 hover:text-white" data-testid="mint-button">
      {icon}
      {children}
    </button>
  )
}

export default function Portfolio() {
  usePageTitle('Portfolio')
  const wallet = api.useWallet()
  const markets = api.useMarkets()
  const now = useNow()
  const ids = useMemo(() => (markets.data ?? []).map((m) => m.id), [markets.data])
  const positions = api.usePositions(ids)

  const byId = useMemo(() => new Map((markets.data ?? []).map((m) => [m.id, m])), [markets.data])
  const mine = (positions.data ?? []).filter((p) => (held(p) || p.order) && byId.has(p.marketId))
  const holding = mine.filter(held)
  const pending = mine.filter((p) => p.order)
  const redeemable = holding.filter((p) => byId.get(p.marketId)?.outcome !== 'open')
  const active = holding.filter((p) => byId.get(p.marketId)?.outcome === 'open')
  const sealedHandles = holding.flatMap((p) => [p.yes.handle, p.no.handle]).filter((h) => h !== NO_HANDLE)

  const revealAll = () => {
    holding.forEach((p) => {
      keepReadable(`m${p.marketId}:yes`)
      keepReadable(`m${p.marketId}:no`)
    })
    void revealHandles(sealedHandles, 'markets').catch(() => undefined)
  }

  return (
    <AppShell>
      <PageHeading overline="Portfolio" title="What you hold" lead="Your balances, your shares, your waiting orders, your court votes and your sealed forecasts. Everything marked Only you is stored encrypted and shown after you reveal it." />

      {!wallet.connected ? (
        <EmptyState
          icon={<WalletIcon className="h-7 w-7 text-brand-400" />}
          title="Connect a wallet"
          subtitle="Your shares and balances are read from the chain for the wallet you connect. Nothing is stored about you on a server."
          action={
            <button type="button" onClick={() => connectWallet(wallet)} className="btn-primary text-sm">
              Connect wallet
            </button>
          }
        />
      ) : (
        <div className="space-y-8">
          <WalletCard />

          {pending.length > 0 && (
            <section aria-labelledby="pending-title">
              <h2 id="pending-title" className="mb-3 font-display text-2xl text-white">
                Waiting orders
              </h2>
              <ul className="grid gap-3 md:grid-cols-2">
                {pending.map((p) => {
                  const m = byId.get(p.marketId)
                  if (!m || !p.order) return null
                  return (
                    <li key={p.marketId} className="glass-card flex flex-wrap items-center justify-between gap-3 p-4" data-testid="pending-row">
                      <div className="min-w-0 flex-1">
                        <Link to={`/market/${m.id}`} className="line-clamp-1 text-sm font-medium text-white hover:text-brand-300">
                          {m.question}
                        </Link>
                        <p className="mt-1 text-xs text-muted">
                          Batch #{p.order.batch} · {p.order.batchState === 'open' ? 'open, can be cancelled' : p.order.batchState === 'sealed' ? 'sealed, clearing' : p.order.batchState === 'cleared' ? 'cleared, being credited' : 'refunded, being returned'} ·
                          amounts sealed
                        </p>
                      </div>
                      {p.order.batchState === 'open' ? (
                        <ActionButton variant="secondary" size="sm" action={(onStep) => api.cancelOrder(m.id, onStep)}>
                          Cancel
                        </ActionButton>
                      ) : (
                        <Link to={`/market/${m.id}`} className="inline-flex items-center gap-1 text-xs font-semibold text-brand-400 hover:text-brand-300">
                          View
                          <ArrowRight className="h-3 w-3" />
                        </Link>
                      )}
                    </li>
                  )
                })}
              </ul>
            </section>
          )}

          {redeemable.length > 0 && (
            <section aria-labelledby="redeem-title">
              <h2 id="redeem-title" className="mb-1 font-display text-2xl text-white">
                Ready to redeem
              </h2>
              <p className="mb-3 text-sm text-text">These markets have their answer. Redeeming pays what your shares are worth into your cUSDC, and clears the position.</p>
              <div className="glass-card overflow-x-auto px-5 py-1 sm:px-6">
                <PositionsTable rows={redeemable} byId={byId} now={now} />
              </div>
            </section>
          )}

          <CourtClaims markets={markets.data ?? []} now={now} />
          <MyForecasts byId={byId} now={now} />

          <section aria-labelledby="positions-title">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 id="positions-title" className="font-display text-2xl text-white">
                  Positions in open markets
                </h2>
                <p className="mt-1 text-sm text-text">Shares are sealed until you reveal them. One signature reveals every position on this page.</p>
              </div>
              {sealedHandles.length > 0 && (
                <Tooltip content="Asks your wallet for one signature, then decrypts your shares in every market. No gas, no transaction.">
                  <Button variant="lamp" size="sm" onClick={revealAll} data-testid="reveal-all">
                    <Eye className="h-3.5 w-3.5" />
                    Reveal all
                  </Button>
                </Tooltip>
              )}
            </div>
            {positions.isLoading || markets.isLoading ? (
              <div className="glass-card space-y-3 p-6" aria-busy="true">
                <div className="skeleton h-10 w-full" />
                <div className="skeleton h-10 w-full" />
                <div className="skeleton h-10 w-full" />
              </div>
            ) : active.length === 0 ? (
              <EmptyState
                icon={<WalletIcon className="h-7 w-7 text-muted" />}
                title="No open positions"
                subtitle="When an order of yours is filled, the shares show up here."
                action={
                  <Link to="/markets" className="btn-primary text-sm">
                    Browse markets
                  </Link>
                }
              />
            ) : (
              <div className="glass-card overflow-x-auto px-5 py-1 sm:px-6">
                <PositionsTable rows={active} byId={byId} now={now} />
              </div>
            )}
          </section>
        </div>
      )}
    </AppShell>
  )
}

function PositionsTable({ rows, byId, now }: { rows: Position[]; byId: Map<number, Market>; now: number }) {
  return (
    <table className="w-full min-w-[640px] text-left">
      <thead>
        <tr className="label-mono text-muted">
          <th className="py-3 pr-4 font-semibold">Market</th>
          <th className="py-3 pr-4 font-semibold">Yes shares</th>
          <th className="py-3 pr-4 font-semibold">No shares</th>
          <th className="py-3 pr-4 font-semibold">Worth</th>
          <th className="py-3 font-semibold" />
        </tr>
      </thead>
      <tbody>
        {rows.map((p) => {
          const m = byId.get(p.marketId)
          return m ? <PositionRow key={p.marketId} market={m} position={p} now={now} /> : null
        })}
      </tbody>
    </table>
  )
}
