// "What the chain sees": the wallet's own order and shares, twice. On the left the way the chain stores them, for
// anyone to read: ciphertext handles, next to the facts that are public by design. On the right the way only the
// wallet can read them, after a reveal. The two halves are the same rows, so each handle sits beside its number.
import { Eye } from 'lucide-react'
import type { ReactNode } from 'react'
import { api, NO_HANDLE, type Handle, type Market, type Position, type Sealed } from '@/lib/api'
import { formatDateTime, formatUnits, formatUsdc, shortAddress, shortHandle } from '@/lib/format'
import type { Receipt } from '@/lib/receipts'
import { revealHandles, useSealedNumber } from '@/lib/reveal'
import { connectWallet } from '@/lib/wallet-ui'
import { SealedValue } from '../SealedValue'
import { Address, CopyButton } from '../ui/Address'
import { Button, HandPanel, RecordPanel, Seam } from '../ui/kit'
import { Tooltip } from '../ui/Tooltip'

interface Line {
  key: string
  name: string
  sealed: Sealed
  unit: string
  slot?: string
}

function HandleChip({ handle }: { handle: Handle }) {
  if (handle === NO_HANDLE) return <span className="cipher text-xs text-muted">nothing stored</span>
  return (
    <span className="inline-flex items-center gap-1">
      <Tooltip content={<span className="cipher break-all">{handle}</span>}>
        <span className="cipher cursor-help rounded bg-day/[0.08] px-1.5 py-0.5 text-xs text-day" tabIndex={0}>
          {shortHandle(handle)}
        </span>
      </Tooltip>
      <CopyButton value={handle} label="Copy handle" className="h-5 w-5" />
    </span>
  )
}

function PublicRows({ title, lines }: { title: string; lines: Line[] }) {
  return (
    <div>
      <p className="label-mono mb-2 text-muted">{title}</p>
      <dl className="divide-y divide-white/[0.04]">
        {lines.map((l) => (
          <div key={l.key} className="flex h-9 items-center justify-between gap-3">
            <dt className="text-xs text-text">{l.name}</dt>
            <dd>
              <HandleChip handle={l.sealed.handle} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function PrivateRows({ title, lines }: { title: string; lines: Line[] }) {
  return (
    <div>
      <p className="label-mono mb-2 text-muted">{title}</p>
      <dl className="divide-y divide-lamp/[0.08]">
        {lines.map((l) => (
          <div key={l.key} className="flex h-9 items-center justify-between gap-3">
            <dt className="text-xs text-text">{l.name}</dt>
            <dd>
              <SealedValue sealed={l.sealed} contract="markets" label={l.name} unit={l.unit} size="sm" slot={l.slot} showHandle={false} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

const PRIVATE_FACTS: [string, ReactNode][] = [
  ['Readable by', 'your wallet only'],
  ['Revealing costs', 'one signature, no gas'],
  ['Shared with', 'nobody'],
  ['After the batch clears', 'your fill is sealed too'],
  ['Shown', 'in this browser only'],
]

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="text-xs">
      {rows.map(([label, value]) => (
        <div key={label} className="flex h-7 items-center justify-between gap-3">
          <dt className="text-text">{label}</dt>
          <dd className="truncate text-surface-100">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** The order in words, once all four amounts are known. */
function OrderInWords({ position }: { position: Position }) {
  const o = position.order
  const buyYes = useSealedNumber(o?.buyYes)
  const buyNo = useSealedNumber(o?.buyNo)
  const sellYes = useSealedNumber(o?.sellYes)
  const sellNo = useSealedNumber(o?.sellNo)
  if (!o || buyYes === undefined || buyNo === undefined || sellYes === undefined || sellNo === undefined) return null
  const parts = [
    buyYes > 0n && `buying Yes with ${formatUsdc(buyYes)}`,
    buyNo > 0n && `buying No with ${formatUsdc(buyNo)}`,
    sellYes > 0n && `selling ${formatUnits(sellYes)} Yes shares`,
    sellNo > 0n && `selling ${formatUnits(sellNo)} No shares`,
  ].filter(Boolean)
  return (
    <p className="rounded-lg border border-lamp/20 bg-lamp/[0.05] px-3 py-2 text-xs leading-relaxed text-surface-100" data-testid="order-in-words">
      {parts.length > 0 ? <>In words: you are {parts.join(' and ')}.</> : <>All four amounts are zero. This happens when an order asked for more than the wallet held: nothing was taken.</>}
    </p>
  )
}

export function ChainSees({ market, position, receipt }: { market: Market; position: Position | undefined; receipt: Receipt | undefined }) {
  const wallet = api.useWallet()
  const order = position?.order
  const orderBatch = order ? (market.openBatch.id === order.batch ? market.openBatch : market.sealedBatch?.id === order.batch ? market.sealedBatch : undefined) : undefined
  const sentAt = receipt && order && receipt.batch === order.batch ? receipt.placedAt : undefined

  const orderLines: Line[] = order
    ? [
        { key: 'buyYes', name: 'Buy Yes', sealed: order.buyYes, unit: 'USDC' },
        { key: 'buyNo', name: 'Buy No', sealed: order.buyNo, unit: 'USDC' },
        { key: 'sellYes', name: 'Sell Yes', sealed: order.sellYes, unit: 'shares' },
        { key: 'sellNo', name: 'Sell No', sealed: order.sellNo, unit: 'shares' },
      ]
    : []
  const shareLines: Line[] = position
    ? [
        { key: 'yes', name: 'Yes shares', sealed: position.yes, unit: 'shares', slot: `m${market.id}:yes` },
        { key: 'no', name: 'No shares', sealed: position.no, unit: 'shares', slot: `m${market.id}:no` },
      ]
    : []
  const hasShares = shareLines.some((l) => l.sealed.handle !== NO_HANDLE)
  const all = [...orderLines, ...shareLines].map((l) => l.sealed.handle).filter((h) => h !== NO_HANDLE)
  const nothing = !order && !hasShares

  // The public facts about the order. The private half lists as many of its own, so the rows below line up.
  const publicFacts: [string, ReactNode][] = [
    ['Wallet', wallet.address ? <Address value={wallet.address} /> : '—'],
    ['Market', <span className="font-mono">#{market.id}</span>],
  ]
  if (order) {
    publicFacts.push(['Batch', <span className="font-mono">#{order.batch} · {order.batchState}</span>])
    publicFacts.push([sentAt ? 'Sent' : 'Batch opened', <span className="font-mono">{formatDateTime(sentAt ?? orderBatch?.openedAt ?? 0)}</span>])
    if (receipt && sentAt) publicFacts.push(['Transaction', <Address value={receipt.txHash} kind="tx" />])
  }

  return (
    <section aria-labelledby="chain-sees-title" data-testid="chain-sees">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="chain-sees-title" className="font-display text-2xl text-white">
            What the chain sees
          </h2>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-text">
            Your order and your shares in this market, as anyone can read them on chain, and as only your wallet can.
          </p>
        </div>
      </div>

      {!wallet.connected || !wallet.address ? (
        <div className="glass-card p-6 text-center">
          <p className="mx-auto max-w-md text-sm leading-relaxed text-text">
            Connect a wallet and this panel shows your own order twice: the four encrypted amounts the chain stores, and the numbers only you can decrypt.
          </p>
          <button type="button" onClick={() => connectWallet(wallet)} className="btn-primary mt-4 text-sm">
            Connect wallet
          </button>
        </div>
      ) : (
        <div className="grid gap-0 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
          <RecordPanel title="On chain" tagLabel="Anyone can see" className="md:rounded-r-none" bodyClassName="space-y-5">
            <Facts rows={publicFacts} />

            {order && <PublicRows title="Your order: four encrypted amounts" lines={orderLines} />}
            {(hasShares || !order) && <PublicRows title="Your shares" lines={shareLines} />}

            <p className="text-[11px] leading-relaxed text-muted">
              Ciphertext handle: the public name of an encrypted value. An order always carries all four amounts, so an observer cannot tell a buy from a sell, or Yes from No.
              {order ? ` What they can tell: ${shortAddress(wallet.address)} sent an order to this market, in batch #${order.batch}.` : ''}
            </p>
          </RecordPanel>

          <Seam className="hidden md:block" />
          <Seam orientation="horizontal" className="md:hidden" />

          <HandPanel
            title="In your wallet"
            tagLabel="Only you"
            className="md:rounded-l-none"
            bodyClassName="space-y-5"
            actions={
              all.length > 1 ? (
                <Button variant="lamp" size="xs" onClick={() => void revealHandles(all, 'markets').catch(() => undefined)} data-testid="reveal-all-here">
                  <Eye className="h-3 w-3" />
                  Reveal all
                </Button>
              ) : undefined
            }
          >
            <Facts rows={PRIVATE_FACTS.slice(0, publicFacts.length)} />

            {order && <PrivateRows title="Your order: the amounts" lines={orderLines} />}
            {(hasShares || !order) && <PrivateRows title="Your shares" lines={shareLines} />}

            {order && position && <OrderInWords position={position} />}
            {nothing && <p className="text-[11px] leading-relaxed text-muted">You have no order and no shares in this market yet. Place an order and it appears here: its four handles on the left, its numbers on the right.</p>}
            {!nothing && (
              <p className="text-[11px] leading-relaxed text-muted">
                Revealing does not publish anything. The number is decrypted for your wallet and shown in this browser only.
              </p>
            )}
          </HandPanel>
        </div>
      )}
    </section>
  )
}
