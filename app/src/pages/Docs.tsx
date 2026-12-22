// The docs: how the market works, told for the people who use it. The facts are docs/DESIGN.md's; the contract
// addresses come from the API.
import { AlertTriangle, BookOpen, ChevronRight, Coins, Eye, FileText, Gavel, Info, LifeBuoy, Lightbulb, ListOrdered, Lock, MapPin, Scale, Waves } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AppShell } from '@/components/AppShell'
import { Address } from '@/components/ui/Address'
import { api, apiKind } from '@/lib/api'
import { FAILURES, GLOSSARY, NOT_IN_THIS_VERSION, PUBLIC_BY_DESIGN, SEALED_ROWS, TRUSTED } from '@/content/protocol'
import { formatPct } from '@/lib/format'
import { BLUR_TABLE } from '@/lib/privacy'
import { usePageTitle } from '@/lib/usePageTitle'

// ---- building blocks ------------------------------------------------------------------------------------------------

function SectionHeader({ id, icon: Icon, title }: { id: string; icon: ComponentType<{ className?: string }>; title: string }) {
  return (
    <div id={id} className="mb-4 flex scroll-mt-28 items-center gap-3">
      <Icon className="h-5 w-5 shrink-0 text-brand-400" />
      <h2 className="text-xl font-semibold text-white">{title}</h2>
    </div>
  )
}

const P = ({ children }: { children: ReactNode }) => <p className="mb-4 text-sm leading-relaxed">{children}</p>
const B = ({ children }: { children: ReactNode }) => <strong className="font-semibold text-surface-100">{children}</strong>
const H3 = ({ children }: { children: ReactNode }) => <h3 className="mb-3 mt-8 text-sm font-semibold text-white">{children}</h3>

function Bullets({ items }: { items: ReactNode[] }) {
  return (
    <ul className="mb-4 list-disc space-y-2 pl-5 text-sm leading-relaxed text-text marker:text-faint">
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  )
}

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="mb-4 overflow-x-auto rounded-xl border border-white/[0.04]">
      <table className="w-full text-xs">
        <thead>
          <tr className="bg-white/[0.03]">
            {head.map((h) => (
              <th key={h} className="px-3 py-2 text-left font-semibold text-text">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-t border-white/[0.04]">
              {row.map((cell, j) => (
                <td key={j} className="px-3 py-2 align-top leading-relaxed text-text">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const calloutStyles = {
  info: { icon: Info, box: 'border-brand-500/20 bg-brand-500/[0.05]', iconClass: 'text-brand-400' },
  tip: { icon: Lightbulb, box: 'border-emerald-700/30 bg-emerald-500/5', iconClass: 'text-emerald-400' },
  warn: { icon: AlertTriangle, box: 'border-yellow-500/[0.15] bg-yellow-500/[0.06]', iconClass: 'text-yellow-400' },
} as const

function Callout({ tone = 'info', children }: { tone?: keyof typeof calloutStyles; children: ReactNode }) {
  const s = calloutStyles[tone]
  return (
    <div className={`mb-4 flex items-start gap-3 rounded-xl border px-4 py-3 ${s.box}`}>
      <s.icon className={`mt-0.5 h-4 w-4 shrink-0 ${s.iconClass}`} />
      <div className="text-sm leading-relaxed text-text">{children}</div>
    </div>
  )
}

function Steps({ steps }: { steps: { title: string; body: ReactNode }[] }) {
  return (
    <ol className="mb-4 space-y-3">
      {steps.map((s, i) => (
        <li key={s.title} className="flex gap-3 rounded-xl border border-white/[0.04] bg-white/[0.02] p-4">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-500/15 text-[11px] font-semibold tabular-nums text-brand-400">{i + 1}</span>
          <div className="min-w-0">
            <div className="mb-1 text-sm font-semibold text-white">{s.title}</div>
            <div className="text-[13px] leading-relaxed text-text">{s.body}</div>
          </div>
        </li>
      ))}
    </ol>
  )
}

// ---- table of contents ----------------------------------------------------------------------------------------------

const TOC = [
  {
    group: 'Start here',
    items: [
      { id: 'overview', label: 'What it is' },
      { id: 'how-it-works', label: 'How it works' },
      { id: 'price', label: 'One price per batch' },
    ],
  },
  {
    group: 'Privacy',
    items: [
      { id: 'privacy', label: 'What stays sealed' },
      { id: 'blur', label: 'The blur, in numbers' },
    ],
  },
  {
    group: 'Markets',
    items: [
      { id: 'resolution', label: 'How markets are decided' },
      { id: 'failures', label: 'If something fails' },
      { id: 'limits', label: 'Not in this version' },
    ],
  },
  {
    group: 'Reference',
    items: [
      { id: 'contracts', label: 'Contract addresses' },
      { id: 'glossary', label: 'Glossary' },
    ],
  },
]

/** The section whose header has scrolled past the page header (the last one at the bottom of the page). */
function useScrollSpy(ids: string[], offset = 130): string {
  const [active, setActive] = useState(ids[0])
  useEffect(() => {
    let frame = 0
    const update = () => {
      frame = 0
      const doc = document.documentElement
      if (window.innerHeight + window.scrollY >= doc.scrollHeight - 4) {
        setActive(ids[ids.length - 1])
        return
      }
      let current = ids[0]
      for (const id of ids) {
        const el = document.getElementById(id)
        if (el && el.getBoundingClientRect().top - offset <= 0) current = id
      }
      setActive(current)
    }
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(update)
    }
    update()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [ids, offset])
  return active
}

function TocLinks({ active, onPick }: { active: string; onPick?: () => void }) {
  return (
    <>
      {TOC.map((group) => (
        <div key={group.group} className="mb-6 last:mb-0">
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">{group.group}</div>
          <ul className="space-y-1">
            {group.items.map((item) => (
              <li key={item.id}>
                <a
                  href={`#${item.id}`}
                  onClick={onPick}
                  aria-current={active === item.id ? 'location' : undefined}
                  className={`block border-l-2 py-1 pl-3 text-sm transition-colors ${active === item.id ? 'border-brand-400 text-white' : 'border-transparent text-muted hover:border-white/[0.08] hover:text-white'}`}
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  )
}

// ---- the page -------------------------------------------------------------------------------------------------------

export default function Docs() {
  usePageTitle('Docs')
  const ids = useMemo(() => TOC.flatMap((g) => g.items.map((i) => i.id)), [])
  const active = useScrollSpy(ids)
  const mobileToc = useRef<HTMLDetailsElement>(null)

  const contracts: [string, string, string][] = [
    ['Markets', api.addresses.markets, 'Markets, batches, orders and redemption'],
    ['cUSDC', api.addresses.token, 'The confidential token orders are paid in'],
    ['USDC (test)', api.addresses.usdc, 'The plain test token behind cUSDC. Anyone can mint it'],
    ['Chainlink resolver', api.addresses.chainlinkResolver, 'Reads a price feed at a set time'],
    ['Sealed court', api.addresses.court, 'Encrypted votes on questions no feed can answer'],
  ]

  return (
    <AppShell offline>
      <div className="grid grid-cols-1 gap-10 text-text lg:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="hidden lg:block">
          <nav aria-label="Table of contents" className="sticky top-28 max-h-[calc(100vh-8rem)] overflow-y-auto pb-6 pr-2">
            <TocLinks active={active} />
          </nav>
        </aside>

        <div className="min-w-0 max-w-3xl">
          <p className="label-mono mb-3 text-brand-400">Docs · {api.chainName}</p>
          <h1 className="mb-3 font-display text-3xl text-white sm:text-4xl">How Veiled Markets works</h1>
          <p className="mb-8 leading-relaxed text-text">
            A prediction market where prices are public and orders are sealed. This page says what that means, what is hidden and what is not, and what happens when
            something goes wrong.
          </p>

          <details ref={mobileToc} className="group mb-10 rounded-xl border border-white/[0.06] bg-white/[0.02] lg:hidden">
            <summary className="flex cursor-pointer select-none list-none items-center justify-between px-4 py-3 text-sm font-medium text-white [&::-webkit-details-marker]:hidden">
              On this page
              <ChevronRight className="h-4 w-4 text-muted transition-transform group-open:rotate-90" />
            </summary>
            <nav aria-label="Table of contents" className="px-4 pb-4 pt-1">
              <TocLinks
                active={active}
                onPick={() => {
                  if (mobileToc.current) mobileToc.current.open = false
                }}
              />
            </nav>
          </details>

          <section className="mb-16">
            <SectionHeader id="overview" icon={BookOpen} title="What it is" />
            <P>
              On most on-chain markets every trade is public: which side you took, how much, and when you got out. A large order moves the price against itself, and the
              wallet behind it gets copied.
            </P>
            <P>
              Here, <B>what you trade is encrypted</B>. Your order’s side, its size, whether it buys or sells, the shares you hold and what you are paid are ciphertexts
              from your browser to the payout. The market still shows a live price, because orders are cleared in short batches and only each batch’s totals are opened,
              after random noise that nobody knows has been mixed in.
            </P>
            <Callout tone="warn">
              <B>Your wallet address is public.</B> Anyone can see which wallet sent an order, when, and to which market. The market hides what you trade, not that you
              trade.
            </Callout>
            <P>
              It is built for traders whose order is itself information: a fund building a position, someone with a view on their own industry, anyone who gets copied.
            </P>
          </section>

          <section className="mb-16">
            <SectionHeader id="how-it-works" icon={ListOrdered} title="How it works" />
            <Steps
              steps={[
                {
                  title: 'Shield',
                  body: (
                    <>
                      USDC becomes cUSDC, a token whose balances are stored encrypted. You do this in your <Link to="/portfolio" className="text-brand-400 hover:text-brand-300">portfolio</Link>.
                      The amount you shield is public.
                    </>
                  ),
                },
                {
                  title: 'Order',
                  body: 'Every order carries the same four encrypted amounts: buy Yes, buy No, sell Yes, sell No. Usually three are zero, and nobody can tell which. An order is never refused for a reason that would leak something: a buy you cannot pay for, or a sale of shares you do not hold, quietly becomes zero.',
                },
                {
                  title: 'Batch',
                  body: 'Orders join the market’s open batch. Its clock starts with the first order, so others have time to join. Once it is old enough anyone can seal it. The contract then adds the noise fund’s own random order and marks three totals for decryption: USDC buying Yes, USDC buying No, and net Yes sold.',
                },
                { title: 'Clear', body: 'The three totals are decrypted and submitted with the signatures of the decryption network. The contract works out one price for everybody and moves the pool.' },
                { title: 'Fill', body: 'Each order is filled at that price. Shares and cash are computed on ciphertext, so the amounts stay sealed. Only you can reveal yours.' },
                { title: 'Redeem', body: 'After the market is decided, winners and losers make the same call. The payout is a confidential transfer, so not even winning is visible.' },
              ]}
            />
            <Callout tone="tip">
              Reveal is how you read your own numbers. The first reveal in a session asks your wallet for one signature. It costs no gas and publishes nothing.
            </Callout>
          </section>

          <section className="mb-16">
            <SectionHeader id="price" icon={Coins} title="One price per batch" />
            <P>
              Each market has a pool of Yes and No shares. A batch brings USDC buying Yes, USDC buying No, and shares being sold. The batch clears at the one price at which
              the pool, after trading with the whole batch, would itself quote that price. With no sells in the batch that is:
            </P>
            <div className="mb-4 overflow-x-auto rounded-xl border border-white/[0.04] bg-white/[0.02] p-4">
              <code className="cipher whitespace-nowrap text-sm text-text">price of Yes = (No in pool + 2 × bought Yes) ÷ (Yes in pool + No in pool + 2 × bought Yes + 2 × bought No)</code>
            </div>
            <P>Three things follow, and each is tested:</P>
            <Bullets
              items={[
                <>
                  <B>Everyone in a batch pays the same price.</B> The order in which transactions arrive inside a batch is worth nothing, so nobody can trade ahead of you.
                </>,
                <>
                  <B>The pool does not lose value by clearing a batch.</B> It trades at a price at which its value does not change.
                </>,
                <>
                  <B>Shares are always backed.</B> Whatever the price, the Yes and No shares in existence never exceed the USDC held. Every rounding goes against the pool or
                  the fill, never against the backing.
                </>,
              ]}
            />
            <P>The price chart on a market page has one point per cleared batch. Between batches the price does not move.</P>
            <P>
              A market may charge a fee of at most 2%. <B>The fee is charged on buys only, never on sells</B>, and redeeming carries no fee either. It goes to the market’s
              noise fund, the money that pays for the blur.
            </P>
          </section>

          <section className="mb-16">
            <SectionHeader id="privacy" icon={Lock} title="What stays sealed" />
            <Table
              head={['Value', 'While the market is open', 'Afterwards', 'Who can decrypt it']}
              rows={SEALED_ROWS.map((r) => [r.value, r.whileOpen, r.after, <B key="who">{r.who}</B>])}
            />
            <H3>Public by design</H3>
            <Bullets items={[...PUBLIC_BY_DESIGN, 'When a market ends, its creator gets the noise fund’s remainder back and so learns its total, but not any single order of it.']} />
            <H3>What you trust</H3>
            <Bullets items={TRUSTED} />
            <P>The owner of the contracts can pause new orders and new markets. The owner can never stop settling, redeeming or withdrawing.</P>
            <Callout>
              You can show a position to one address without publishing it: see <Link to="/verify" className="text-brand-400 hover:text-brand-300">Verify</Link>.
            </Callout>
          </section>

          <section className="mb-16">
            <SectionHeader id="blur" icon={Waves} title="The blur, in numbers" />
            <P>
              Opening the totals of a batch with one or two traders would expose them. A minimum number of traders does not fix that, because an attacker can add wallets
              of their own. So the contract itself trades in every batch. Its order is random: for each side an amount of USDC below the market’s <B>blur</B>, and a
              random part of the shares it holds. Nobody can decrypt its order, its shares or its cash.
            </P>
            <P>
              The money behind it is the <B>noise fund</B>. The market’s creator pays for it (six times the blur), the fees on buys are added to it, and it goes back to the
              creator when the market is over. In a simulation of 1,500 batches under four price paths, 25 runs each, a fund of six times the blur never failed to pay for
              its order. If it ever cannot pay, the batch’s totals are replaced by zeros before anything is opened, and the batch is refunded. Totals without noise are
              never decrypted.
            </P>
            <Callout tone="warn">It is a blur, not a guarantee. How well it hides you depends on the size of your order next to the blur.</Callout>
            <P>For one order alone in a batch, measured by simulation:</P>
            <Table
              head={['Order size, as a share of the blur', 'An observer’s best guess of the side is right', 'The totals prove the side']}
              rows={BLUR_TABLE.map((r) => [formatPct(r.ratio), formatPct(r.guess), formatPct(r.proof)])}
            />
            <P>
              A coin flip is right 50% of the time. The order form shows these two figures for your order before you send it, and suggests splitting a large order across
              batches. A creator who wants large orders hidden picks a larger blur.
            </P>
          </section>

          <section className="mb-16">
            <SectionHeader id="resolution" icon={Gavel} title="How markets are decided" />
            <P>A market names how it is decided when it is created. It cannot be changed afterwards.</P>
            <div className="mb-4 grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-day/20 bg-day/[0.04] p-4">
                <p className="mb-1.5 flex items-center gap-2 text-sm font-semibold text-white">
                  <Eye className="h-4 w-4 text-day" />
                  Chainlink price
                </p>
                <p className="text-[13px] leading-relaxed text-text">
                  For questions like “BTC above X at time T”. Anyone submits the Chainlink feed’s round that was live at T, and the contract checks that it is the right one.
                  No votes, no operator.
                </p>
              </div>
              <div className="rounded-xl border border-lamp/25 bg-lamp/[0.04] p-4">
                <p className="mb-1.5 flex items-center gap-2 text-sm font-semibold text-white">
                  <Scale className="h-4 w-4 text-lamp" />
                  Sealed court
                </p>
                <p className="text-[13px] leading-relaxed text-text">
                  Voters post an equal bond and an encrypted vote: Yes, No or Invalid. Only the counts are opened, when voting ends. Nobody can copy an earlier vote, and no
                  single ballot is ever opened. The winning side splits all bonds and any reward, paid as a confidential transfer.
                </p>
              </div>
            </div>
            <P>
              <B>A price market can take up to an hour to resolve after its time.</B> That a round was the live one at T can only be proved once the feed has reported again
              after T, and Chainlink’s feeds on BNB Smart Chain testnet report every 30 seconds to 60 minutes. For the same reason the recurring price rounds (will BTC be
              above its price now, at the top of the next hour?) are hourly, not every few minutes.
            </P>
            <P>
              Below the court’s quorum, or on a tie, every voter is refunded and the market is <B>INVALID</B>. INVALID pays Yes holders the last price and No holders the
              rest, so nobody loses everything to a question that could not be answered.
            </P>
          </section>

          <section className="mb-16">
            <SectionHeader id="failures" icon={LifeBuoy} title="If something fails" />
            <P>No step depends on one party staying online. For each thing that can stop, there is a way out that any wallet can take.</P>
            <Table head={['What goes wrong', 'The way out']} rows={FAILURES.map((f) => [f.failure, f.wayOut])} />
          </section>

          <section className="mb-16">
            <SectionHeader id="limits" icon={FileText} title="Not in this version" />
            <Bullets items={NOT_IN_THIS_VERSION} />
            <P>The app runs on a testnet with test tokens. The contracts are not audited.</P>
          </section>

          <section className="mb-16">
            <SectionHeader id="contracts" icon={MapPin} title="Contract addresses" />
            <P>
              On {api.chainName}. The app reads the chain directly: there is no server in between that you would have to trust for a balance or a price.
            </P>
            {apiKind === 'mock' && (
              <Callout tone="warn">You are looking at the demo: the data is kept in this browser and these addresses are placeholders. On the testnet build they are the deployed contracts.</Callout>
            )}
            {api.unavailable ? (
              <Callout tone="warn">{api.unavailable} The addresses will be listed here once the contracts are on chain.</Callout>
            ) : (
              <Table
                head={['Contract', 'Address', 'What it does']}
                rows={contracts.map(([name, address, what]) => [<B key="n">{name}</B>, <Address key="a" value={address} />, what])}
              />
            )}
            <P>Built with Zama FHEVM, Chainlink price feeds and OpenZeppelin Confidential Contracts.</P>
          </section>

          <section className="mb-8">
            <SectionHeader id="glossary" icon={BookOpen} title="Glossary" />
            <dl className="space-y-3">
              {GLOSSARY.map((g) => (
                <div key={g.term} className="rounded-xl border border-white/[0.04] bg-white/[0.02] p-4">
                  <dt className="text-sm font-semibold text-white">{g.term}</dt>
                  <dd className="mt-1 text-[13px] leading-relaxed text-text">{g.meaning}</dd>
                </div>
              ))}
            </dl>
          </section>
        </div>
      </div>
    </AppShell>
  )
}
