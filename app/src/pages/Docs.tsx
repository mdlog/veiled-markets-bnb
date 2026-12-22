// The docs: how the market works, told for the people who use it. The facts are docs/DESIGN.md's; the contract
// addresses come from the API.
import { AlertTriangle, Ban, BookOpen, ChevronRight, Clock, Coins, Eye, FileText, Gavel, Info, KeyRound, LifeBuoy, Lightbulb, ListOrdered, Lock, MapPin, Scale, Swords, Target, Waves } from 'lucide-react'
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
const Jump = ({ to, children }: { to: string; children: ReactNode }) => (
  <a href={`#${to}`} className="text-brand-400 hover:text-brand-300">
    {children}
  </a>
)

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
      { id: 'disputes', label: 'Disputing a count' },
      { id: 'times', label: 'A market’s times' },
      { id: 'invalid', label: 'What INVALID pays' },
      { id: 'evidence', label: 'Evidence pots' },
    ],
  },
  {
    group: 'Limits',
    items: [
      { id: 'governance', label: 'Who can change what' },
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
    ['Evidence pots', api.addresses.pots, 'Sealed forecasts on a market, their mean and their payment'],
    ['Governor', api.addresses.governor, 'Owns the markets, the price resolver and the pots. A public queue with a delay'],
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
                  body: 'Orders join the market’s open batch. Its clock starts with the first order, so others have time to join. Once it is old enough, or trading has ended, anyone can seal it. The contract then adds the noise fund’s own random order and marks three totals for decryption: USDC buying Yes, USDC buying No, and net Yes sold.',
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
            <P>
              No key in these contracts can change a running market, or stop anyone from cancelling, settling, redeeming or withdrawing. A pause stops new markets,
              new orders and new forecasts, nothing else. <Jump to="governance">Who can change what</Jump> lists every key and what it can do.
            </P>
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
              creator when the market is over.
            </P>
            <P>
              What the fund cannot avoid is a trend. It buys both sides whatever the price, so on a long one-way move it keeps buying the side that is losing value. A slow
              move from 50% to 97% costs it about two of its four blurs of cash. <B>Fees are what pay for that.</B> In a test where the price moved from 50% to 97% in 100
              even steps and stayed there for 100 batches, a fund with a 1% fee never ran short. A fund with no fee could not pay for its order in about a quarter of the
              batches.
            </P>
            <P>
              Nobody loses money when the fund cannot pay. The batch’s totals are replaced by zeros before anything is opened, a flag says so, and the batch is refunded.
              That goes on until somebody tops the fund up, and anyone can. Totals without noise are never decrypted. A market with no fee is allowed, and this is what it
              risks.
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
                  Voters post an equal bond and an encrypted vote: Yes, No or Invalid. Only the Yes and No counts are opened, when voting ends. Nobody can copy an earlier
                  vote, and no single ballot is ever opened. The side with the most votes splits all bonds and any reward, paid as a confidential transfer.
                </p>
              </div>
            </div>
            <P>
              <B>A price market can take up to an hour to resolve after its time.</B> That a round was the live one at T can only be proved once the feed has reported again
              after T, and Chainlink’s feeds on BNB Smart Chain testnet report every 30 seconds to 60 minutes. For the same reason the recurring price rounds (will BTC be
              above its price now, at the top of the next hour?) are hourly, not every few minutes. “Its price now” is the feed’s latest report when the round is
              created, which can itself be up to an hour old.
            </P>
            <P>
              <B>A court’s count is not the answer yet.</B> It is provisional for 24 hours, and anyone can dispute it in that time. The market takes no answer, and nobody
              is paid, until the window has passed with no dispute or a second vote has been counted. See <Jump to="disputes">Disputing a count</Jump>.
            </P>
            <P>
              <B>Ballots are secret, but not receipt-free.</B> A voter can read their own ballot back, and can let somebody else read it. So a voter can show a buyer how
              they voted. What stands against bought votes is the bond every voter posts, the dispute, and the second vote’s doubled bond.
            </P>
            <P>
              Below the court’s quorum, or on a tie, every voter is refunded and the market is <B>INVALID</B>. See <Jump to="invalid">What INVALID pays</Jump>.
            </P>
          </section>

          <section className="mb-16">
            <SectionHeader id="disputes" icon={Swords} title="Disputing a count" />
            <P>
              An honest majority of a small vote is a strong thing to ask for. So the first count of a court is only provisional, and anyone who thinks it is wrong can
              call a second vote.
            </P>
            <Steps
              steps={[
                { title: 'The count', body: 'When voting ends, the Yes and No counts are opened. The outcome they give is provisional.' },
                {
                  title: 'The dispute window',
                  body: 'For 24 hours anyone can dispute the count by posting a bond in plain USDC. The bond is twice what the voters bonded together, never less than twice the bonds of a quorum, and never more than a fixed ceiling, so a large vote cannot price a dispute out. The market page shows the amount. If nobody disputes, the count is final when the window closes.',
                },
                {
                  title: 'The second vote',
                  body: 'A dispute opens a second vote on the same question at once. Every voter posts twice the bond of the first vote. It runs at least as long as the first vote did.',
                },
                { title: 'The last word', body: 'The count of the second vote is final. A count can be disputed once: there is no third vote, which would only move the same trust one step further.' },
              ]}
            />
            <H3>Who is paid what</H3>
            <Table
              head={['How it ends', 'The first vote’s bonds and reward', 'The disputer’s bond']}
              rows={[
                ['Nobody disputes', 'Its winners split them', 'None was posted'],
                ['The second vote gives the same outcome', 'Its winners split them', 'The winners of the second vote split it'],
                [
                  'The second vote gives another outcome',
                  'The first vote’s voters who agree with the last word split them. If nobody did, the winners of the second vote do',
                  'It comes back to the disputer',
                ],
                [
                  'The second vote ties, misses the quorum, or its count never comes back',
                  'The first count stands, and its winners split them. The second vote’s bonds go back',
                  'The winners of the first vote split it. If the first vote had decided nothing either, it comes back to the disputer',
                ],
              ]}
            />
            <P>
              Every voter makes the same claim once the question is final. A voter who agrees with the last word receives a share as a confidential transfer, and everyone
              else receives an encrypted zero, so who won is not visible. After a refund the bond comes back as plain USDC.
            </P>
            <Callout tone="warn">
              A dispute does not remove the trust in voters. It asks a second, more expensive vote. If most voters of both votes are wrong or bought, the answer is wrong.
            </Callout>
          </section>

          <section className="mb-16">
            <SectionHeader id="times" icon={Clock} title="A market’s times follow its resolver" />
            <P>
              When a market is created, its resolver says two things: from when the answer can be known, and by when it will have answered. The contract refuses a market
              whose times do not fit them.
            </P>
            <Bullets
              items={[
                <>
                  <B>Trading ends before the answer can be known.</B> For a price market that is the time the price is read. For a court market it is the time voting opens.
                </>,
                <>
                  <B>“Resolve by” leaves the resolver time to answer.</B> For a price market it is at least two hours after the price time. For a court market it is no
                  sooner than a disputed count could be final: the end of voting, the 24-hour dispute window, a second vote, and a day for each of the two counts to
                  come back.
                </>,
                <>
                  <B>An order cannot be cancelled once trading has ended.</B> Until then you can cancel it while its batch is open.
                </>,
                <>
                  <B>An order sent before the end of trading always trades.</B> The last batch is sealed and cleared first: the market cannot resolve, and cannot be
                  ended as INVALID, while a batch is waiting. If that batch’s totals never come back, anyone can void it after a day. Its orders are refunded, and the
                  market can resolve. Two days after “resolve by” the market can end even if nobody has cleared the batch, and its orders are refunded.
                </>,
                <>
                  <B>After “resolve by” anyone can end the market</B>, once its last batch has cleared. It takes the resolver’s answer if there is one. Only a market
                  with no answer becomes INVALID.
                </>,
              ]}
            />
            <P>
              The <Link to="/create" className="text-brand-400 hover:text-brand-300">create form</Link> sets times that fit, and says so when a time you pick does not.
            </P>
          </section>

          <section className="mb-16">
            <SectionHeader id="invalid" icon={Ban} title="What INVALID pays" />
            <P>
              A market ends <B>INVALID</B> when its question gets no usable answer. <B>INVALID pays the last cleared price</B>: a Yes share is paid that price and a No
              share the rest. If the last batch cleared at 62%, a Yes share pays 0.62 USDC and a No share 0.38 USDC. Every position is closed at the market’s own last word.
            </P>
            <Callout tone="warn">
              <B>The last order sets that price.</B> For its sender the move is free apart from the fee: every share in a batch is bought at the batch price, and INVALID
              pays that same price back. So in a market that ends INVALID, whoever traded last decided how the money is split.
            </Callout>
            <P>
              We kept the rule because the others are worse. An average of earlier prices, or the opening price, pays somebody for causing INVALID: whoever holds the side
              that the average values above the market gains when the market is voided, and voiding a court market takes only a tie or a missed quorum. With the last price
              nobody gains from INVALID itself.
            </P>
            <P>What limits the weakness is how a market gets there:</P>
            <Bullets
              items={[
                <>
                  A creator cannot build a market that must end INVALID. See <Jump to="times">A market’s times</Jump>.
                </>,
                'A price market ends INVALID only when no round of the feed can be proved by “resolve by”, which is at least two hours after the price time: the feed stopped, it changed its aggregator at that moment, or nobody submitted the round.',
                'A court market ends INVALID only when its voters tie, miss the quorum, or most of them vote Invalid. Anyone can prevent each of these by voting, or contest it by a dispute.',
              ]}
            />
          </section>

          <section className="mb-16">
            <SectionHeader id="evidence" icon={Target} title="Evidence pots" />
            <P>
              A market’s price says what traders believe. An evidence pot pays people and agents to say what they know, and shows the result as a second public number
              next to the price: the <B>crowd forecast</B>.
            </P>
            <Bullets
              items={[
                <>
                  <B>A pot belongs to one market.</B> Anyone can open one by putting up a subsidy, and anyone can add to it. A pot fixes a stake (1 to 500 USDC), an entry
                  fee between 1% and 10% of the stake, a cutoff no later than the end of trading, an epoch (one minute to seven days) and a prior. Fees join the subsidy.
                </>,
                <>
                  <B>A pot has a prior.</B> It is a probability of Yes between 1% and 99%, fixed when the pot opens. The form that opens a pot proposes the market’s
                  price at that moment. Every forecast in the pot is scored against the pot’s prior: forecasts are paid for beating this number.
                </>,
                <>
                  <B>A forecast is your probability of Yes, encrypted in your browser.</B> You send it with the stake and the fee in plain USDC, which are public. You
                  can add a fingerprint of your written reasons.
                </>,
                <>
                  <B>Nobody can read a forecast</B>, not the pot’s funder and not us. A forecast cannot be copied, because it cannot be seen.
                </>,
                <>
                  <B>Only the mean is opened.</B> At most once per epoch, and only when at least three forecasts have joined since the last opening, the sum of all
                  forecasts is decrypted. The mean is the crowd forecast. No single forecast is ever opened, unless its sender opens their own.
                </>,
                <>
                  <B>Reasons are published after the cutoff</B>, on chain, and checked against the fingerprint. A forecast sent with reasons is paid once they are
                  public, or 30 days after the pot was scored if they never are. So a sender who loses the text is paid 30 days late. After the cutoff a sender may
                  also open their own forecast, to build a record.
                </>,
                <>
                  <B>A pot that fewer than three forecasts joined is not scored.</B> No sums are opened. Every stake and the whole subsidy go back.
                </>,
              ]}
            />
            <H3>How a forecast is paid</H3>
            <P>The outcome is the judge. A forecast p is scored by a fixed rule, and so is the pot’s prior:</P>
            <div className="mb-4 space-y-1 overflow-x-auto rounded-xl border border-white/[0.04] bg-white/[0.02] p-4">
              <code className="cipher block whitespace-nowrap text-sm text-text">score = 1 − (1 − p)² if the outcome is Yes, 1 − p² if it is No</code>
              <code className="cipher block whitespace-nowrap text-sm text-text">credit = score of the forecast − score of the prior</code>
              <code className="cipher block whitespace-nowrap text-sm text-text">payment = stake × (1 + r × credit) for a gain, stake × (1 + credit) for a loss</code>
            </div>
            <P>
              The credit is what the forecast knew beyond the prior. A forecast closer to the outcome than the pot’s prior gains, and one further away loses stake.{' '}
              <B>The rule rewards honesty</B>: your expected payment is highest when you send what you really believe, and two forecasts on both sides of the prior never
              come out ahead. The factor r is 1 when the subsidy covers every gain, and smaller when it does not, so that all gains fit inside the subsidy.
            </P>
            <P>
              When the market resolves, the contract opens two sums, the positive credits and all credits, and nothing else. Every payment is worked out on ciphertext and
              sent as a confidential transfer, so nobody sees who gained.
            </P>
            <P>
              If those two sums never come back from decryption, the pot is not stuck. A day after it took the market’s outcome, anyone can return it: every stake and the
              subsidy go back.
            </P>
            <H3>Where the money goes</H3>
            <Bullets
              items={[
                'Gains are paid from the subsidy only, never from other people’s stakes.',
                'What the forecasts did not gain goes back to the funders, in proportion to what each put in.',
                'What losing forecasts forfeit, and unspent fees, stay in the contract as the seed. The governor can put the seed into a pot, after 72 hours in its public queue, and can do nothing else with it.',
                'If the market ends INVALID, if fewer than three forecasts joined the pot, or if its scoring sums never come back, every stake and the whole subsidy go back.',
              ]}
            />
            <Callout tone="warn">
              <B>Limits.</B> Somebody who sends every other forecast in an opening can work out the one that is left. It costs them the fees, and their own forecasts are
              scored too. In a small pot the opened numbers narrow the forecasts down: with three forecasts they can pin down the three values, though not who sent
              which. When the subsidy does not cover every gain, gains are scaled down and losses are not, which pulls an honest forecast a little toward the prior. And
              a pot is only as sound as its market’s timing: if a market kept trading after its answer was known, a late forecast could be certain.
            </Callout>
          </section>

          <section className="mb-16">
            <SectionHeader id="governance" icon={KeyRound} title="Who can change what" />
            <P>
              The code of the contracts cannot be replaced: there is no proxy. What can change is a short list of settings. The markets, the price resolver and the
              evidence pots have the same owner, and it is a contract: the <B>governor</B>. Apart from a pause, it only runs calls that have waited in its public queue.
            </P>
            <Table
              head={['Who', 'Can', 'When', 'Cannot']}
              rows={[
                [
                  <B key="w">The admin</B>,
                  'Queue a call: allow or remove a resolver or a price feed, replace the admin or the guardian, move a contract’s ownership',
                  '7 days later, run by anyone',
                  'Run it earlier. Queue a call to an address that holds no contract. Touch a market, a question, a pot’s stakes or a ciphertext',
                ],
                [<B key="w">The admin</B>, 'Queue a call: put the pots’ seed into a pot', '72 hours later, run by anyone', 'The same'],
                [<B key="w">The admin</B>, 'Pause, lift a pause, cancel a queued call', 'At once', 'Change a setting without the queue'],
                [<B key="w">The guardian</B>, 'Pause new markets, orders and forecasts. Cancel a queued call', 'At once', 'Queue or run a call, lift a pause, cancel its own replacement'],
                [<B key="w">Anyone</B>, 'Run a queued call whose delay has passed', 'Within 14 days of that moment', 'Run a call that was never queued, or was cancelled'],
              ]}
            />
            <Bullets
              items={[
                <>
                  <B>A pause stops entering, never leaving.</B> It stops new markets, new orders, new pots, money added to a pot and new forecasts. Cancelling an order,
                  clearing, settling, resolving, redeeming, claiming and refunding cannot be paused: the contracts have no switch for them.
                </>,
                'A removed resolver or feed stops serving new markets only. A market keeps the resolver it was created with, and a price question keeps its feed and its strike.',
                'The sealed court has no owner at all. Nobody can change its bond, its quorum or its dispute window.',
              ]}
            />
            <Callout tone="warn">
              <B>On the testnet the admin and the guardian are the deployer’s one key.</B> The delays still hold, but there is one key behind both roles. The design calls
              for a multisig as the admin on mainnet.
            </Callout>
            <P>
              The <Link to="/governance" className="text-brand-400 hover:text-brand-300">Governance</Link> page shows the queue, the delays and who holds each role, read
              from the chain.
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
            <P>
              The app runs on a testnet with test tokens. <B>Nobody outside the team has checked this code.</B>
            </P>
            <H3>Our own review</H3>
            <P>
              On 22 December 2026 we ran a review of the markets contract, the pricing library, both resolvers and the lens, by a reader who had not written them. It worked
              on a copy, wrote its own tests and reported in writing. It is our own review, not an outside one. It found and we fixed:
            </P>
            <Bullets
              items={[
                'After the deadline, a market could be ended as INVALID even when its resolver had answered. It now takes the answer.',
                'A market’s times were not tied to its resolver’s: trading could go on after a price was known or a vote had opened, a creator could set a deadline the resolver could never meet, and an order could be taken back after trading had ended.',
                'Court bonds were locked for good if the counts never came back from decryption. Anyone can now end such a vote after a day.',
                'The reader that the app uses for price feeds failed as a whole for an address that returned nothing.',
              ]}
            />
            <P>It also found limits that are still there. Each has a test that passes while the limit holds, so this list cannot drift from the code:</P>
            <Table
              head={['Known limit', 'More']}
              rows={[
                ['In a market that ends INVALID, the last order decides how the money is split', <Jump key="j" to="invalid">What INVALID pays</Jump>],
                ['One wallet with enough tokens can keep a market from trading, at no cost to itself', <Jump key="j" to="failures">If something fails</Jump>],
                ['A voter can show their ballot to somebody else', <Jump key="j" to="resolution">How markets are decided</Jump>],
                ['The noise fund runs short on a long one-way trend when the fee is zero', <Jump key="j" to="blur">The blur, in numbers</Jump>],
                [
                  'The price check has gaps when a Chainlink feed changes its aggregator',
                  'A question whose time falls between the old aggregator’s last round and the new one’s first ends INVALID. When both hold a round that fits, either is accepted and the first to submit it chooses.',
                ],
              ]}
            />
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
