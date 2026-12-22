import { Activity, Info, Scale, Wallet as WalletIcon } from 'lucide-react'
import { useMemo, useState, type ReactNode, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { ActionProgress } from '@/components/ActionButton'
import { AppShell, PageHeading } from '@/components/AppShell'
import { Button, Notice } from '@/components/ui/kit'
import { api, type Address, type NewMarketInput } from '@/lib/api'
import { cn } from '@/lib/cn'
import { BATCH_CHOICES, BLUR_CHOICES, blurOf, courtAnswersBy, fundingCost, LIMITS, validateMarket, type FieldErrors } from '@/lib/create-form'
import { formatPct, formatSpan, formatUsd, formatUsdc, fromLocalInput, parseAmount, toLocalInput } from '@/lib/format'
import { BLUR_TABLE } from '@/lib/privacy'
import { nowSeconds } from '@/lib/time'
import { useAction } from '@/lib/useAction'
import { usePageTitle } from '@/lib/usePageTitle'
import { connectWallet } from '@/lib/wallet-ui'

const HOUR = 3600
const DAY = 86400

function Field({ label, hint, error, children, htmlFor }: { label: string; hint?: ReactNode; error?: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1.5 block text-sm font-medium text-white">
        {label}
      </label>
      {children}
      {error ? (
        <p role="alert" className="mt-1.5 text-xs text-no">
          {error}
        </p>
      ) : (
        hint && <p className="mt-1.5 text-xs leading-relaxed text-muted">{hint}</p>
      )}
    </div>
  )
}

function Chips<T extends string | number>({ value, options, onChange, label }: { value: T; options: { value: T; label: string; sub?: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'rounded-xl border px-3.5 py-2 text-left transition-all duration-200',
            value === o.value ? 'border-brand-400/50 bg-brand-400/[0.1] text-white' : 'border-white/[0.06] bg-white/[0.02] text-text hover:border-brand-400/25 hover:text-white',
          )}
        >
          <span className="block text-sm font-semibold">{o.label}</span>
          {o.sub && <span className="mt-0.5 block text-[11px] text-muted">{o.sub}</span>}
        </button>
      ))}
    </div>
  )
}

function Section({ step, title, children }: { step: string; title: string; children: ReactNode }) {
  return (
    <section className="glass-card space-y-6 p-5 sm:p-6">
      <h2 className="flex items-center gap-3 text-heading text-white">
        <span className="label-mono rounded-md bg-brand-400/[0.12] px-2 py-1.5 text-brand-400">{step}</span>
        {title}
      </h2>
      {children}
    </section>
  )
}

export default function CreateMarket() {
  usePageTitle('Create a market')
  const navigate = useNavigate()
  const wallet = api.useWallet()
  const balances = api.useBalances().data
  const feeds = api.useFeeds().data ?? []
  const create = useAction()

  const start = useMemo(() => Math.ceil((nowSeconds() + DAY) / HOUR) * HOUR, [])
  const [question, setQuestion] = useState('')
  const [rules, setRules] = useState('')
  const [kind, setKind] = useState<'chainlink' | 'court'>('chainlink')
  const [feed, setFeed] = useState<Address | ''>('')
  const [strikeNow, setStrikeNow] = useState(false)
  const [strike, setStrike] = useState('')
  const [tradingEnds, setTradingEnds] = useState(start)
  const [resolveTime, setResolveTime] = useState(start)
  const [votingCloses, setVotingCloses] = useState(start + DAY)
  const [resolveBy, setResolveBy] = useState(start + 2 * DAY)
  const [openingPct, setOpeningPct] = useState(50)
  const [liquidity, setLiquidity] = useState('100')
  const [blurBits, setBlurBits] = useState(26)
  const [batchSeconds, setBatchSeconds] = useState(30)
  const [feeBps, setFeeBps] = useState(100)
  const [touched, setTouched] = useState(false)

  const feedAddress = (feed || feeds[0]?.address || '0x') as Address
  const picked = feeds.find((f) => f.address === feedAddress)
  const liquidityUnits = parseAmount(liquidity) ?? 0n

  const input: NewMarketInput = {
    question,
    rules,
    tradingEnds,
    resolveBy,
    batchSeconds,
    feeBps,
    liquidity: liquidityUnits,
    blurBits,
    openingPrice: openingPct / 100,
    resolver:
      kind === 'chainlink'
        ? { kind: 'chainlink', feedAddress, strike: strikeNow ? 'now' : Number(strike), resolveTime }
        : { kind: 'court', votingOpens: tradingEnds, votingCloses },
  }
  // The deadline follows the other times up: the contract refuses a market that would not wait for its resolver.
  const minResolveBy = kind === 'court' ? courtAnswersBy(tradingEnds, votingCloses) : resolveTime + LIMITS.feedWaitSeconds
  useEffect(() => {
    setResolveBy((v) => (v < minResolveBy ? Math.ceil(minResolveBy / HOUR) * HOUR : v))
  }, [minResolveBy])
  const errors: FieldErrors = validateMarket(input, nowSeconds())
  const show = (key: keyof FieldErrors) => (touched ? errors[key] : undefined)
  const cost = fundingCost(liquidityUnits, blurBits)
  const blur = blurOf(blurBits)
  const short = balances !== undefined && cost.total > balances.usdc
  const ok = Object.keys(errors).length === 0

  const time = (value: number, set: (v: number) => void, id: string, invalid?: boolean) => (
    <input
      id={id}
      type="datetime-local"
      value={toLocalInput(value)}
      onChange={(e) => {
        const v = fromLocalInput(e.target.value)
        if (v !== null) set(v)
      }}
      aria-invalid={invalid || undefined}
      className="input-field text-sm"
    />
  )

  const submit = async () => {
    setTouched(true)
    if (!ok || short) return
    const out = await create.run((onStep) => api.createMarket(input, onStep))
    if (out.ok) navigate(`/market/${out.value.id}`)
  }

  return (
    <AppShell>
      <PageHeading
        overline="Create"
        title="Open a market"
        lead="You write the question, choose how it is decided, and fund the pool and the noise that hides orders. The deposit comes back when the market ends, changed by what the pool and the noise fund made or lost."
      />

      <div className="grid gap-6 lg:grid-cols-3 lg:gap-8">
        <form
          className="min-w-0 space-y-6 lg:col-span-2"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <Section step="1" title="The question">
            <Field label="Question" htmlFor="q" error={show('question')} hint="A question with a Yes or No answer, with the date in it. Example: Will BNB be above $700 on 31 December 2026?">
              <input id="q" value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={200} placeholder="Will … ?" className="input-field" aria-invalid={!!show('question') || undefined} />
            </Field>
            <Field
              label="Rules"
              htmlFor="rules"
              error={show('rules')}
              hint="Say exactly when the answer is YES, and name the source anyone can check. The rules are locked when the market opens: their hash goes on chain and every order names it."
            >
              <textarea id="rules" value={rules} onChange={(e) => setRules(e.target.value)} rows={4} placeholder="Resolves YES if … Source: …" className="input-field resize-y" aria-invalid={!!show('rules') || undefined} />
            </Field>
          </Section>

          <Section step="2" title="How it is decided">
            <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Resolver">
              <button type="button" role="radio" aria-checked={kind === 'chainlink'} onClick={() => setKind('chainlink')} className={cn('rounded-xl border p-4 text-left transition-all duration-200', kind === 'chainlink' ? 'border-day/50 bg-day/[0.06]' : 'border-white/[0.06] bg-white/[0.02] hover:border-day/25')}>
                <span className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Activity className="h-4 w-4 text-day" />
                  Chainlink price
                </span>
                <span className="mt-1.5 block text-xs leading-relaxed text-text">For questions about a price. The market resolves from a Chainlink feed: the price it showed at a set time. Nobody votes. The answer can take up to an hour after that time.</span>
              </button>
              <button type="button" role="radio" aria-checked={kind === 'court'} onClick={() => setKind('court')} className={cn('rounded-xl border p-4 text-left transition-all duration-200', kind === 'court' ? 'border-lamp/50 bg-lamp/[0.06]' : 'border-white/[0.06] bg-white/[0.02] hover:border-lamp/25')}>
                <span className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Scale className="h-4 w-4 text-lamp" />
                  Sealed court
                </span>
                <span className="mt-1.5 block text-xs leading-relaxed text-text">For everything else. Bonded voters decide after trading ends. Ballots are encrypted, and only the Yes and No counts are opened. A count is provisional for a day: anyone can dispute it.</span>
              </button>
            </div>

            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Trading ends" htmlFor="ends" error={show('tradingEnds')} hint="No orders after this time, and no order can be cancelled after it. Trading has to end before the answer can be known: when the price is read, or when voting opens. Times here are in your own time zone. The market page shows them in UTC.">
                {time(tradingEnds, (v) => {
                  setTradingEnds(v)
                  if (resolveTime < v) setResolveTime(v)
                }, 'ends', !!show('tradingEnds'))}
              </Field>

              {kind === 'chainlink' ? (
                <Field label="Price is read at" htmlFor="read" error={show('resolveTime')} hint="When trading ends, or later. The answer can take up to an hour after this time, because the feed must report once more first: leave at least two hours before the deadline.">
                  {time(resolveTime, setResolveTime, 'read', !!show('resolveTime'))}
                </Field>
              ) : (
                <Field label="Voting closes" htmlFor="vclose" error={show('votingCloses') ?? show('votingOpens')} hint="Voting opens when trading ends. The count is provisional: anyone has a day to dispute it, and a second vote then has the last word. Nobody is paid before that.">
                  {time(votingCloses, setVotingCloses, 'vclose', !!show('votingCloses'))}
                </Field>
              )}

              {kind === 'chainlink' && (
                <>
                  <Field label="Price feed" htmlFor="feed" error={show('feed')} hint={picked ? `Now: ${formatUsd(picked.price)}` : undefined}>
                    <select id="feed" value={feedAddress} onChange={(e) => setFeed(e.target.value as Address)} className="input-field text-sm">
                      {feeds.length === 0 && <option value="0x">Loading feeds…</option>}
                      {feeds.map((f) => (
                        <option key={f.address} value={f.address}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="YES if the price is above" htmlFor="strike" error={show('strike')} hint="In US dollars.">
                    <div className="space-y-2">
                      <input id="strike" inputMode="decimal" value={strikeNow ? '' : strike} disabled={strikeNow} onChange={(e) => setStrike(e.target.value.replace(/[^0-9.]/g, ''))} placeholder={strikeNow ? 'The price when the market is created' : picked ? String(Math.round(picked.price)) : '0.00'} className="input-field font-mono text-sm tabular-nums disabled:opacity-60" aria-invalid={!!show('strike') || undefined} />
                      <label className="flex items-center gap-2 text-xs text-text">
                        <input type="checkbox" checked={strikeNow} onChange={(e) => setStrikeNow(e.target.checked)} className="h-3.5 w-3.5 accent-[#c9a84c]" />
                        Use the feed's price at the moment the market is created
                      </label>
                    </div>
                  </Field>
                </>
              )}

              <Field label="Resolve by" htmlFor="by" error={show('resolveBy')} hint={kind === 'court' ? 'The last moment for an answer. It has to leave room for a dispute, a second vote, and a day for each of the two counts to come back, so the form keeps it at least that late. After it, a market with no answer ends INVALID: Yes shares are paid the last cleared price and No shares the rest.' : 'The last moment for an answer, at least two hours after the price is read. After it, a market with no answer ends INVALID: Yes shares are paid the last cleared price and No shares the rest.'}>
                {time(resolveBy, setResolveBy, 'by', !!show('resolveBy'))}
              </Field>
            </div>
          </Section>

          <Section step="3" title="The pool, the blur and the pace">
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Liquidity" htmlFor="liq" error={show('liquidity')} hint="USDC for the pool every batch trades against. More liquidity: orders move the price less. At least 10 USDC.">
                <div className="relative">
                  <input id="liq" inputMode="decimal" value={liquidity} onChange={(e) => setLiquidity(e.target.value.replace(/[^0-9.]/g, ''))} className="input-field pr-16 font-mono tabular-nums" aria-invalid={!!show('liquidity') || undefined} />
                  <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-xs text-muted">USDC</span>
                </div>
              </Field>
              <Field label={`Opening price of Yes: ${openingPct}%`} htmlFor="open" error={show('openingPrice')} hint="Your own estimate of the chance. Between 5% and 95%.">
                <input id="open" type="range" min={5} max={95} step={1} value={openingPct} onChange={(e) => setOpeningPct(Number(e.target.value))} className="w-full accent-[#c9a84c]" />
              </Field>
            </div>

            <Field
              label="Blur"
              error={show('blurBits')}
              hint="The blur is the size of the random order the noise fund adds to each side of every batch. An order well below the blur cannot be read off the batch totals. A bigger blur hides bigger orders and costs more to fund."
            >
              <Chips label="Blur" value={blurBits} onChange={setBlurBits} options={BLUR_CHOICES.map((c) => ({ value: c.bits, label: formatUsdc(blurOf(c.bits)), sub: c.hint }))} />
            </Field>

            <Field label="Batch length" error={show('batchSeconds')} hint="How long a batch takes orders, counted from its first order. Short batches fill faster. Longer batches give other traders more time to join.">
              <Chips label="Batch length" value={batchSeconds} onChange={setBatchSeconds} options={BATCH_CHOICES.map((c) => ({ value: c.seconds, label: c.label }))} />
            </Field>

            <Field label={`Fee on buys: ${formatPct(feeBps / 10_000, 1)}`} htmlFor="fee" error={show('feeBps')} hint={feeBps === 0 ? 'With no fee nothing refills the noise fund. On a long one-way move of the price it can run short; batches are then refunded until somebody tops it up. Nobody loses money, but the market stops trading.' : 'At most 2%. The fee is charged on buys only, never on sells. It goes to the noise fund, so it comes back to you with the fund when the market ends.'}>
              <input id="fee" type="range" min={0} max={LIMITS.maxFeeBps} step={10} value={feeBps} onChange={(e) => setFeeBps(Number(e.target.value))} className="w-full accent-[#c9a84c]" />
            </Field>
          </Section>

          {touched && !ok && (
            <Notice tone="error" title="A few things need fixing">
              Look for the red notes above. Nothing has been sent.
            </Notice>
          )}
        </form>

        {/* Summary */}
        <aside className="min-w-0">
          <div className="space-y-6 lg:sticky lg:top-24">
            <section className="glass-card p-5 sm:p-6" aria-labelledby="cost-title">
              <h2 id="cost-title" className="mb-3 text-heading text-white">
                What you deposit
              </h2>
              <dl className="space-y-2 text-sm">
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-text">Liquidity</dt>
                  <dd className="font-mono tabular-nums text-white">{formatUsdc(cost.liquidity)}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-text">Noise fund · 6 × blur</dt>
                  <dd className="font-mono tabular-nums text-white">{formatUsdc(cost.noiseFund)}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 border-t border-white/[0.06] pt-2">
                  <dt className="font-semibold text-white">Total</dt>
                  <dd className="font-mono text-lg font-semibold tabular-nums text-white" data-testid="create-total">
                    {formatUsdc(cost.total)}
                  </dd>
                </div>
              </dl>
              <p className="mt-3 flex gap-2 text-xs leading-relaxed text-muted">
                <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Paid in plain USDC. Both parts are returned to you when the market ends: the pool with what it made or lost against traders, the noise fund with the fees it collected.
                  Neither is a fee.
                </span>
              </p>
              {balances && (
                <p className={cn('mt-3 text-xs tabular-nums', short ? 'text-no' : 'text-muted')}>
                  You have {formatUsdc(balances.usdc)}.{short ? ' That is not enough. Get test USDC in your portfolio.' : ''}
                </p>
              )}

              {!wallet.connected ? (
                <button type="button" onClick={() => connectWallet(wallet)} className="btn-primary mt-4 flex w-full items-center justify-center gap-2 text-sm">
                  <WalletIcon className="h-4 w-4" />
                  Connect wallet
                </button>
              ) : (
                <Button variant="primary" size="lg" className="mt-4 w-full" busy={create.busy} disabled={short || (touched && !ok)} onClick={() => void submit()} data-testid="create-submit">
                  Create market
                </Button>
              )}
              <ActionProgress state={create.state} className="mt-3" />
            </section>

            <section className="glass-card p-5 sm:p-6" aria-labelledby="hide-title">
              <h2 id="hide-title" className="mb-1 text-heading text-white">
                What this blur hides
              </h2>
              <p className="mb-3 text-xs leading-relaxed text-muted">
                For one order alone in a batch, with a blur of {formatUsdc(blur)}. A coin flip is right 50% of the time.
              </p>
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="label-mono text-muted">
                    <th className="pb-2 font-semibold">Order size</th>
                    <th className="pb-2 text-right font-semibold">Side guessed</th>
                    <th className="pb-2 text-right font-semibold">Side proven</th>
                  </tr>
                </thead>
                <tbody className="font-mono tabular-nums">
                  {BLUR_TABLE.map((row) => (
                    <tr key={row.ratio} className="border-t border-white/[0.04]">
                      <td className="py-1.5 text-surface-100">{formatUsdc((blur * BigInt(Math.round(row.ratio * 100))) / 100n, { decimals: 2 })}</td>
                      <td className="py-1.5 text-right text-text">{formatPct(row.guess)}</td>
                      <td className="py-1.5 text-right text-text">{formatPct(row.proof)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-3 text-xs leading-relaxed text-muted">A batch lasts {formatSpan(batchSeconds)}. Its clock starts with the first order, so others have time to join.</p>
            </section>
          </div>
        </aside>
      </div>
    </AppShell>
  )
}
