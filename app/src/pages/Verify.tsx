// Sharing a position without publishing it. A wallet can let one other address decrypt the shares it holds in a
// market (a snapshot: the shares as they are now), and can read the shares others have shared with it.
import { ArrowRight, Eye, Share2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ActionProgress } from '@/components/ActionButton'
import { AppShell, PageHeading } from '@/components/AppShell'
import { Address } from '@/components/ui/Address'
import { Button, DemoTag, HandPanel, Notice, RecordPanel } from '@/components/ui/kit'
import { api, demo, NO_HANDLE, type Address as Addr, type Market } from '@/lib/api'
import { errorMessage } from '@/lib/errors'
import { formatUnits } from '@/lib/format'
import { useAction } from '@/lib/useAction'
import { usePageTitle } from '@/lib/usePageTitle'
import { connectWallet } from '@/lib/wallet-ui'

const isAddress = (v: string): v is Addr => /^0x[0-9a-fA-F]{40}$/.test(v.trim())

function MarketSelect({ id, markets, value, onChange }: { id: string; markets: Market[]; value: number | ''; onChange: (id: number) => void }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(Number(e.target.value))} className="input-field text-sm">
      <option value="" disabled>
        Pick a market
      </option>
      {markets.map((m) => (
        <option key={m.id} value={m.id}>
          #{m.id} · {m.question}
        </option>
      ))}
    </select>
  )
}

function ShareForm({ markets }: { markets: Market[] }) {
  const wallet = api.useWallet()
  const ids = useMemo(() => markets.map((m) => m.id), [markets])
  const positions = api.usePositions(ids).data ?? []
  const holding = markets.filter((m) => {
    const p = positions.find((x) => x.marketId === m.id)
    return p && (p.yes.handle !== NO_HANDLE || p.no.handle !== NO_HANDLE)
  })
  const [marketId, setMarketId] = useState<number | ''>('')
  const [viewer, setViewer] = useState('')
  const share = useAction()
  const [sharedWith, setSharedWith] = useState<string | null>(null)
  const bad = viewer.trim() !== '' && !isAddress(viewer)

  return (
    <HandPanel title="Share your shares" tagLabel="You choose who" as="section">
      <p className="mb-4 text-sm leading-relaxed text-text">
        Let one address decrypt the Yes and No shares you hold in a market. Use it to show a position to an auditor, a risk desk or a counterparty without showing it to
        everyone.
      </p>
      {!wallet.connected ? (
        <button type="button" onClick={() => connectWallet(wallet)} className="btn-primary text-sm">
          Connect wallet
        </button>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (marketId === '' || !isAddress(viewer)) return
            const to = viewer.trim() as Addr
            void share.run((onStep) => api.grantView(marketId, to, onStep)).then((out) => out.ok && setSharedWith(to))
          }}
        >
          <div>
            <label htmlFor="share-market" className="mb-1.5 block text-sm font-medium text-white">
              Market
            </label>
            <MarketSelect id="share-market" markets={holding} value={marketId} onChange={setMarketId} />
            {holding.length === 0 && <p className="mt-1.5 text-xs text-muted">You hold no shares yet, so there is nothing to share.</p>}
          </div>
          <div>
            <label htmlFor="share-viewer" className="mb-1.5 block text-sm font-medium text-white">
              Address that may read them
            </label>
            <input id="share-viewer" value={viewer} onChange={(e) => setViewer(e.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" className="input-field cipher text-sm" aria-invalid={bad || undefined} />
            {bad && (
              <p role="alert" className="mt-1.5 text-xs text-no">
                That is not a wallet address. It starts with 0x and has 40 more characters.
              </p>
            )}
          </div>
          <Notice tone="warn" title="Read this before you share">
            <ul className="list-disc space-y-1 pl-4">
              <li>It shares a snapshot: the shares you hold now. If they change, the other address does not see the new numbers until you share again.</li>
              <li>It cannot be taken back. That address can read this snapshot for good.</li>
              <li>The share itself is a public transaction: anyone can see that you shared with that address, not what the numbers are.</li>
            </ul>
          </Notice>
          <Button type="submit" variant="primary" size="md" busy={share.busy} disabled={marketId === '' || !isAddress(viewer)} data-testid="share-submit">
            <Share2 className="h-4 w-4" />
            Share with this address
          </Button>
          <ActionProgress state={share.state} />
          {share.state.status === 'done' && sharedWith && (
            <Notice tone="success" title="Shared">
              <Address value={sharedWith} /> can now read your current shares in market #{marketId}. Send them this page: they enter your address on the right.
            </Notice>
          )}
        </form>
      )}
    </HandPanel>
  )
}

function ReadForm({ markets }: { markets: Market[] }) {
  const wallet = api.useWallet()
  const hint = demo
  const [marketId, setMarketId] = useState<number | ''>(hint ? hint.sharedMarket : '')
  const [owner, setOwner] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{ owner: Addr; marketId: number; yes: bigint; no: bigint } | null>(null)
  const bad = owner.trim() !== '' && !isAddress(owner)
  const market = result ? markets.find((m) => m.id === result.marketId) : undefined

  const read = async () => {
    if (marketId === '' || !isAddress(owner)) return
    const from = owner.trim() as Addr
    setBusy(true)
    setError(null)
    setResult(null)
    try {
      const shares = await api.readShared(marketId, from)
      setResult({ owner: from, marketId, ...shares })
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <RecordPanel title="Read shares shared with you" tagLabel="Shown to you only" as="section">
      <p className="mb-4 text-sm leading-relaxed text-text">
        If someone shared their shares in a market with your wallet, enter their address. Your wallet decrypts the numbers. They are shown here and nowhere else.
      </p>
      {!wallet.connected ? (
        <button type="button" onClick={() => connectWallet(wallet)} className="btn-primary text-sm">
          Connect wallet
        </button>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            void read()
          }}
        >
          <div>
            <label htmlFor="read-market" className="mb-1.5 block text-sm font-medium text-white">
              Market
            </label>
            <MarketSelect id="read-market" markets={markets} value={marketId} onChange={setMarketId} />
          </div>
          <div>
            <label htmlFor="read-owner" className="mb-1.5 block text-sm font-medium text-white">
              Address that shared with you
            </label>
            <input id="read-owner" value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" className="input-field cipher text-sm" aria-invalid={bad || undefined} />
            {bad && (
              <p role="alert" className="mt-1.5 text-xs text-no">
                That is not a wallet address. It starts with 0x and has 40 more characters.
              </p>
            )}
            {hint && (
              <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
                <DemoTag>Demo</DemoTag>
                <span>In the demo data, one wallet has shared its shares in market #{hint.sharedMarket} with you:</span>
                <button
                  type="button"
                  onClick={() => {
                    setOwner(hint.sharer)
                    setMarketId(hint.sharedMarket)
                  }}
                  className="cipher text-day underline underline-offset-2"
                  data-testid="demo-sharer"
                >
                  use {hint.sharer.slice(0, 8)}…{hint.sharer.slice(-4)}
                </button>
              </p>
            )}
          </div>
          <Button type="submit" variant="day" size="md" busy={busy} disabled={marketId === '' || !isAddress(owner)} data-testid="read-submit">
            <Eye className="h-4 w-4" />
            Read their shares
          </Button>
          <p className="text-xs text-muted">The first read in a session asks your wallet for one signature. No gas, no transaction.</p>

          {error && (
            <Notice tone="error" title="Nothing could be read">
              {error}
            </Notice>
          )}
          {result && (
            <div className="rounded-xl border border-day/25 bg-day/[0.04] p-4" data-testid="shared-result">
              <p className="label-mono text-day">Decrypted for your wallet</p>
              <p className="mt-2 text-sm text-text">
                <Address value={result.owner} /> in market #{result.marketId}
                {market ? `: ${market.question}` : ''}
              </p>
              <dl className="mt-3 grid grid-cols-2 gap-3">
                <div className="rounded-lg bg-yes-500/[0.07] p-3">
                  <dt className="text-xs font-medium text-yes-400">Yes shares</dt>
                  <dd className="mt-1 font-mono text-xl tabular-nums text-white">{formatUnits(result.yes)}</dd>
                </div>
                <div className="rounded-lg bg-no-500/[0.07] p-3">
                  <dt className="text-xs font-medium text-no-400">No shares</dt>
                  <dd className="mt-1 font-mono text-xl tabular-nums text-white">{formatUnits(result.no)}</dd>
                </div>
              </dl>
              <p className="mt-3 text-xs leading-relaxed text-muted">
                This is the snapshot they shared. If they traded afterwards, their holdings now may differ. The numbers come from the chain, so they cannot be made up.
              </p>
            </div>
          )}
        </form>
      )}
    </RecordPanel>
  )
}

export default function Verify() {
  usePageTitle('Verify shared shares')
  const markets = api.useMarkets().data ?? []
  return (
    <AppShell>
      <PageHeading
        overline="Verify"
        title="Show a position to one address, not to everyone"
        lead="Your shares are sealed. You can still prove what you hold: share your shares in a market with a single address, and only that address can decrypt them."
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <ShareForm markets={markets} />
        <ReadForm markets={markets} />
      </div>
      <Link
        to="/governance"
        data-testid="governance-link"
        className="glass-card group mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5 transition-colors hover:border-brand-400/40"
      >
        <span className="block min-w-0 max-w-2xl">
          <span className="label-mono block text-brand-400">Governance</span>
          <span className="mt-1 block text-heading text-ivory">Who can change what</span>
          <span className="mt-1 block text-sm leading-relaxed text-text">
            The markets, the price resolver and the evidence pots have one owner: a governor contract with a public queue. See its two keys, how long a change has to wait, and every call that is waiting now.
          </span>
        </span>
        <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-400 group-hover:underline">
          Open the page
          <ArrowRight aria-hidden className="h-4 w-4" />
        </span>
      </Link>
    </AppShell>
  )
}
