// Evidence pots: sealed forecasts next to a market. A pot takes forecasts (the probability of Yes, encrypted, with a
// stake) until its cutoff. Nobody can read a single forecast; only the mean of all of them is opened, and only once
// three new ones have joined. When the market resolves, every forecast is scored against the pot's prior: a
// probability fixed when the pot opened. A pot that fewer than three forecasts joined is not scored at all. Written
// reasons can come with a forecast: their hash goes on chain, the text stays in this browser until its sender
// publishes it after the cutoff.
import { ChevronDown, FlaskConical, Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { api, POT_LIMITS, type BoardEntry, type Market, type Pot, type PotItem } from '@/lib/api'
import { cn } from '@/lib/cn'
import { formatAgo, formatCents, formatDateTime, formatDuration, formatPct, formatSpan, formatUsdc, fromLocalInput, parseAmount, shortHandle, toLocalInput } from '@/lib/format'
import { forecastPayout, itemStep, leadPot, POT_PHASE, potPhase, proposedPrior, reasonsGraceEnds, RETURNED, type PotPhase } from '@/lib/pots'
import { isSafeLink, packReasons, parseLinks, unpackReasons } from '@/lib/reasons'
import { connectWallet } from '@/lib/wallet-ui'
import { ActionButton } from '../ActionButton'
import { AmountDialog } from '../AmountDialog'
import { SealedValue } from '../SealedValue'
import { Address, CopyButton } from '../ui/Address'
import { Fact, Notice, VisibilityTag } from '../ui/kit'
import { StatusBadge } from '../ui/StatusBadge'

const percentOf = (bps: bigint) => `${(Number(bps) / 100).toFixed(Number(bps) % 100 === 0 ? 0 : 2)}%`
const PHASE_TONE: Record<PotPhase, 'yes' | 'warn' | 'gold' | 'muted'> = { open: 'yes', closed: 'warn', scoring: 'gold', scored: 'muted', returned: 'muted' }

// ---- the crowd forecast ----------------------------------------------------------------------------------------------

/** One line for the market's header: the crowd forecast next to the market's own price. */
export function CrowdLine({ market, now }: { market: Market; now: number }) {
  const pots = api.usePots(market.id).data
  if (!pots) return null
  const pot = leadPot(pots)
  return (
    <a
      href="#evidence"
      className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-white/[0.04] bg-white/[0.02] px-3.5 py-3 transition-colors hover:border-brand-400/25"
      data-testid="crowd-line"
    >
      <span className="flex items-center gap-1.5 text-xs text-muted">
        <FlaskConical aria-hidden className="h-3 w-3" />
        Crowd forecast
      </span>
      {pot?.crowd ? (
        <>
          <span className="font-mono text-lg font-semibold tabular-nums text-white" data-testid="crowd-value">
            {formatPct(pot.crowd.mean, 1)} <span className="text-xs font-normal text-muted">Yes</span>
          </span>
          <span className="text-[11px] text-muted">
            the mean of {pot.crowd.items} sealed forecasts{pot.crowd.asOf ? ` · opened ${formatAgo(pot.crowd.asOf, now)}` : ' · a newer one is being opened'} · market price {formatCents(market.price)}
          </span>
        </>
      ) : pot ? (
        <span className="text-xs text-text" data-testid="crowd-empty">
          {pot.opening ? 'Being opened now.' : `Opens when three forecasts have joined. ${pot.items} so far.`}
        </span>
      ) : (
        <span className="text-xs text-text" data-testid="crowd-none">
          No evidence pot yet. Anyone can open one.
        </span>
      )}
    </a>
  )
}

function Crowd({ pot, market, now }: { pot: Pot; market: Market; now: number }) {
  const missing = Math.max(0, POT_LIMITS.minCrowd - pot.unopened)
  const taking = now < pot.cutoff && market.outcome === 'open'
  const waits = now < pot.nextOpeningAt
  return (
    <div className="rounded-xl border border-day/20 bg-day/[0.03] p-4" data-testid="crowd">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="label-mono text-muted">Crowd forecast</p>
        <VisibilityTag kind="public" />
      </div>
      {pot.crowd ? (
        <>
          <p className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="font-display text-3xl tabular-nums text-white" data-testid="crowd-mean">
              {formatPct(pot.crowd.mean, 1)}
            </span>
            <span className="text-sm text-text">that the answer is Yes</span>
            <span className="text-xs text-muted">· market price {formatCents(market.price)}</span>
          </p>
          <p className="mt-1.5 text-xs leading-relaxed text-text">
            The mean of {pot.crowd.items} sealed forecasts{pot.crowd.asOf ? `, opened ${formatDateTime(pot.crowd.asOf)} (${formatAgo(pot.crowd.asOf, now)})` : ''}. Only this mean was
            opened. No single forecast was.
          </p>
        </>
      ) : (
        <p className="mt-2 text-sm text-surface-100" data-testid="crowd-waiting">
          {pot.opening ? 'The first crowd forecast is being opened.' : `Opens when three forecasts have joined. ${pot.items} so far.`}
        </p>
      )}
      {pot.opening ? (
        <p className="mt-1.5 text-xs leading-relaxed text-muted">
          The sum of {pot.items} forecasts is being decrypted. The keeper then posts the new mean. If it does not, the step is under “Keeper offline?” below.
        </p>
      ) : pot.unopened > 0 && pot.crowd ? (
        <p className="mt-1.5 text-xs leading-relaxed text-muted">
          {pot.unopened} {pot.unopened === 1 ? 'forecast has' : 'forecasts have'} joined since.{' '}
          {missing > 0
            ? `The next mean needs three new ones${taking ? `: ${missing} more` : ', and the pot no longer takes forecasts, so this mean is the last'}.`
            : waits
              ? `The next mean can be opened from ${formatDateTime(pot.nextOpeningAt)}.`
              : 'The next mean can be opened now.'}
        </p>
      ) : !pot.crowd && !pot.opening && missing === 0 ? (
        <p className="mt-1.5 text-xs leading-relaxed text-muted">
          {waits ? `Three have joined. The mean can be opened from ${formatDateTime(pot.nextOpeningAt)}.` : 'Three have joined, so the mean can be opened now. The keeper does that. If it does not, the step is under “Keeper offline?” below.'}
        </p>
      ) : null}
      {!pot.scored && pot.items < POT_LIMITS.minCrowd && (
        <p className="mt-1.5 text-xs leading-relaxed text-muted" data-testid="pot-small">
          If fewer than three forecasts join, the pot is not scored: no sum is opened, and every stake and the whole subsidy go back.
        </p>
      )}
      {pot.items >= POT_LIMITS.minCrowd && (
        <p className="mt-1.5 text-[11px] leading-relaxed text-muted" data-testid="crowd-limit">
          A limit to know: in a small pot the opened numbers narrow the forecasts down. With three forecasts they can pin down the three values, though not who sent which.
        </p>
      )}
    </div>
  )
}

// ---- sending a forecast ----------------------------------------------------------------------------------------------

function SendForecast({ pot, market }: { pot: Pot; market: Market }) {
  const wallet = api.useWallet()
  const balances = api.useBalances().data
  const [percent, setPercent] = useState(Math.round(market.price * 100))
  const [withReasons, setWithReasons] = useState(false)
  const [note, setNote] = useState('')
  const [links, setLinks] = useState('')
  const pay = forecastPayout(pot.stake, percent, pot.prior)
  const cost = pot.stake + pot.fee
  const short = balances !== undefined && balances.usdc < cost
  // The size of the exact text that would be committed to (the salt changes with every packing, its length does not).
  const reasonsBytes = useMemo(() => new TextEncoder().encode(packReasons(note, parseLinks(links))).length, [note, links])
  const tooLong = reasonsBytes > POT_LIMITS.maxReasonsBytes
  const hasNote = withReasons && note.trim().length > 0

  return (
    <div className="rounded-xl border border-lamp/25 bg-lamp/[0.04] p-4" data-testid="send-forecast">
      <div className="mb-2 flex items-center justify-between gap-3">
        <p className="text-sm font-semibold text-white">Send a sealed forecast</p>
        <VisibilityTag kind="private" label="Sealed" />
      </div>
      <label htmlFor={`forecast-${pot.id}`} className="flex items-baseline justify-between gap-3 text-xs text-text">
        <span>How likely is Yes?</span>
        <span className="font-mono text-lg font-semibold tabular-nums text-white" data-testid="forecast-percent">
          {percent}%
        </span>
      </label>
      <input
        id={`forecast-${pot.id}`}
        type="range"
        min={0}
        max={100}
        step={1}
        value={percent}
        onChange={(e) => setPercent(Number(e.target.value))}
        className="mt-2 w-full accent-lamp"
        aria-valuetext={`${percent} percent`}
      />
      <div className="mt-1 flex justify-between gap-2 whitespace-nowrap text-[10px] text-muted">
        <span>
          0%<span className="hidden sm:inline"> · surely No</span>
        </span>
        <span>
          prior {formatPct(pot.prior, 1)} · market now {formatCents(market.price)}
        </span>
        <span>
          <span className="hidden sm:inline">surely Yes · </span>100%
        </span>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-2.5">
          <dt className="text-muted">If the answer is Yes, you get back</dt>
          <dd className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-white" data-testid="forecast-if-yes">
            {formatUsdc(pay.ifYes)}
          </dd>
        </div>
        <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-2.5">
          <dt className="text-muted">If the answer is No, you get back</dt>
          <dd className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-white" data-testid="forecast-if-no">
            {formatUsdc(pay.ifNo)}
          </dd>
        </div>
      </dl>
      <p className="mt-2 text-[11px] leading-relaxed text-muted">
        Your forecast is scored against the pot’s prior, {formatPct(pot.prior, 1)}: a number fixed when the pot opened. Closer to the truth than the prior gains; further loses
        part of the {formatUsdc(pot.stake)} stake. A forecast at the prior neither gains nor loses. Gains are paid from the subsidy and shrink for everybody if it runs out. If
        the market ends INVALID, or fewer than three forecasts join, every stake comes back.
      </p>

      <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs font-medium text-text">
        <input type="checkbox" checked={withReasons} onChange={(e) => setWithReasons(e.target.checked)} className="h-3.5 w-3.5 accent-lamp" data-testid="with-reasons" />
        Add written reasons (optional)
      </label>
      {withReasons && (
        <div className="mt-2 space-y-2">
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            placeholder="Why you think so, in your own words."
            className="input-field text-sm"
            aria-label="Your reasons"
            data-testid="reasons-note"
          />
          <input value={links} onChange={(e) => setLinks(e.target.value)} placeholder="Links to sources, separated by spaces (optional)" className="input-field text-sm" aria-label="Links to sources" />
          <p className="text-[11px] leading-relaxed text-text" data-testid="reasons-explained">
            Only the hash of this text goes on chain with your forecast. The text itself stays in this browser until you publish it, which you can do after the cutoff (
            {formatDateTime(pot.cutoff)}). A forecast sent with reasons is paid once they are published, with exactly this text. If you lose the text (this browser’s
            storage is cleared and you kept no copy), the payment is delayed: it can then be claimed 30 days after the pot is scored. Keep a copy, which the app offers
            once the forecast is sent.
          </p>
          <p className={cn('text-[11px] tabular-nums', tooLong ? 'text-no' : 'text-muted')} data-testid="reasons-bytes">
            {reasonsBytes.toLocaleString('en-US')} of {POT_LIMITS.maxReasonsBytes.toLocaleString('en-US')} bytes
            {tooLong ? '. This is too long: the text has to fit in the transaction that publishes it. Shorten it before you send.' : ''}
          </p>
        </div>
      )}

      {!wallet.connected ? (
        <button type="button" onClick={() => connectWallet(wallet)} className="btn-primary mt-3 w-full text-sm">
          Connect wallet to send a forecast
        </button>
      ) : (
        <ActionButton
          variant="primary"
          size="md"
          className="mt-3 w-full"
          wrapperClassName="w-full"
          disabled={short || (withReasons && tooLong)}
          action={(onStep) => api.sendForecast({ potId: pot.id, percent, reasons: hasNote ? packReasons(note, parseLinks(links)) : undefined }, onStep)}
          onDone={() => {
            setNote('')
            setLinks('')
            setWithReasons(false)
          }}
          data-testid="send-forecast-button"
        >
          Send a sealed forecast · {formatUsdc(cost)}
        </ActionButton>
      )}
      <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
        {short && wallet.connected ? `You hold less plain USDC than the stake${pot.fee > 0n ? ' and fee' : ''}. ` : ''}
        Paid in plain USDC: the stake of {formatUsdc(pot.stake)}
        {pot.fee > 0n ? ` and a fee of ${formatUsdc(pot.fee)} that joins the subsidy` : ''}. What is public: that your wallet sent a forecast to this pot, and when. Not the
        forecast.
      </p>
    </div>
  )
}

// ---- the wallet's own items ------------------------------------------------------------------------------------------

function Reasons({ text }: { text: string }) {
  const { note, links } = unpackReasons(text)
  return (
    <div className="text-xs leading-relaxed text-surface-100">
      <p className="whitespace-pre-line break-words">{note}</p>
      {links.length > 0 && (
        <ul className="mt-1 space-y-0.5">
          {links.map((l) => (
            <li key={l} className="break-all">
              {isSafeLink(l) ? (
                <a href={l} target="_blank" rel="noopener noreferrer nofollow" className="text-brand-400 underline decoration-dotted underline-offset-2 hover:text-brand-300">
                  {l}
                </a>
              ) : (
                <span className="text-muted">{l}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function MyItem({ pot, item, now }: { pot: Pot; item: PotItem; now: number }) {
  const [pasted, setPasted] = useState('')
  const step = itemStep(item, pot, now)
  const afterCutoff = now >= pot.cutoff
  const text = item.reasonsHere
  const unpublished = !!item.reasonsHash && !item.reasonsPublished
  // an item whose reasons are never published can be claimed 30 days after its pot was scored
  const grace = reasonsGraceEnds(pot)
  return (
    <li className="rounded-xl border border-lamp/25 bg-lamp/[0.04] p-4" data-testid="my-forecast" data-step={step}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-semibold text-white">
          Your forecast <span className="font-normal text-muted">· sent {formatDateTime(item.sentAt)}</span>
        </p>
        <SealedValue sealed={item.forecast} contract="pots" label="your forecast" size="sm" format={percentOf} />
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-text">
        Scored against the pot’s prior, {formatPct(pot.prior, 1)}.{' '}
        {item.forecastOpened ? 'You opened this forecast: anyone can read it now.' : 'Only you can decrypt it.'}
      </p>

      {/* written reasons */}
      {item.reasonsHash && (
        <div className="mt-3 rounded-lg border border-white/[0.06] bg-white/[0.02] p-3" data-testid="my-reasons">
          <div className="flex items-start justify-between gap-2">
            <p className="label-mono min-w-0 text-muted">Your reasons · {item.reasonsPublished ? 'published' : 'not published yet'}</p>
            {text && !item.reasonsPublished && <CopyButton value={text} label="Copy the exact text" />}
          </div>
          {item.reasonsPublished ? (
            <p className="mt-1.5 text-xs leading-relaxed text-text">They are on the public board below.</p>
          ) : text ? (
            <>
              <div className="mt-1.5">
                <Reasons text={text} />
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-muted">
                This text is kept in this browser only. On chain there is its hash: <span className="cipher">{shortHandle(item.reasonsHash)}</span>.{' '}
                {afterCutoff ? 'The cutoff has passed, so you can publish it. The chain checks it against the hash.' : `You can publish it after the cutoff, ${formatDateTime(pot.cutoff)}. Keep a copy until then.`}
              </p>
            </>
          ) : (
            <>
              <p className="mt-1.5 text-xs leading-relaxed text-warn">
                This browser does not hold the text of these reasons. It was sent from another browser, or this browser’s storage was cleared. Paste the exact text you copied to
                publish it. Without it the payment is delayed: the forecast can be claimed 30 days after the pot is scored{grace !== undefined ? `, from ${formatDateTime(grace)}` : ''}.
              </p>
              {afterCutoff && (
                <textarea value={pasted} onChange={(e) => setPasted(e.target.value)} rows={3} placeholder="Paste the exact text" className="input-field mt-2 font-mono text-xs" aria-label="The exact reasons text" />
              )}
            </>
          )}
          {afterCutoff && unpublished && (text || pasted.trim()) && (
            <ActionButton variant="primary" size="sm" className="mt-2.5" action={(onStep) => api.publishReasons(pot.id, item.index, text ?? pasted.trim(), onStep)} data-testid="publish-reasons">
              Publish my reasons
            </ActionButton>
          )}
        </div>
      )}

      {/* payment */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 flex-1 text-xs leading-relaxed text-text" data-testid="my-forecast-state">
          {step === 'claimed'
            ? 'Paid into your cUSDC.'
            : step === 'claim'
              ? pot.returned
                ? 'This pot was not scored. Claim returns your stake, as cUSDC.'
                : unpublished
                  ? 'Thirty days have passed since the pot was scored, so this forecast can be claimed without its reasons. Claim pays your stake plus your gain, or less your loss, as cUSDC.'
                  : 'The pot is scored. Claim pays your stake plus your gain, or less your loss, as cUSDC, so the amount stays sealed.'
              : step === 'publish'
                ? grace !== undefined
                  ? `The pot is settled. Publish your reasons to be paid now. If you cannot, the forecast can be claimed without them from ${formatDateTime(grace)}, 30 days after the pot was settled.`
                  : 'The cutoff has passed. Publish your reasons: the forecast is paid once they are public, or 30 days after the pot is scored if they never are.'
                : step === 'wait-cutoff'
                  ? 'Your reasons can be published after the cutoff. The forecast is paid once they are public and the pot is scored.'
                  : pot.outcome === 'open'
                    ? 'It is paid once the market has resolved and the pot is scored.'
                    : 'The pot is being scored. It is paid after that.'}
        </p>
        {step === 'claim' && (
          <ActionButton variant="primary" size="sm" action={(onStep) => api.claimForecast(pot.id, item.index, onStep)} doneLabel="Claimed" data-testid="claim-forecast">
            Claim
          </ActionButton>
        )}
        {step === 'claimed' && <SealedValue sealed={item.paid} contract="pots" label="what the claim paid" size="sm" unit="cUSDC" />}
      </div>

      {/* opening one's own forecast */}
      {afterCutoff && !item.forecastOpened && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.05] pt-3">
          <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-muted">
            You may open your own forecast to everyone, to have a public record of it. That is your choice alone, and it cannot be undone. Nobody else’s forecast is opened by
            it.
          </p>
          <ActionButton variant="lamp" size="sm" action={(onStep) => api.openMyForecast(pot.id, item.index, onStep)} doneLabel="Opened" data-testid="open-my-forecast">
            Open my forecast to everyone
          </ActionButton>
        </div>
      )}
    </li>
  )
}

// ---- the public board ------------------------------------------------------------------------------------------------

function Board({ entries }: { entries: BoardEntry[] }) {
  const wallet = api.useWallet()
  if (entries.length === 0) return null
  return (
    <div className="mt-4" data-testid="pot-board">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="label-mono text-muted">What senders have made public</p>
        <VisibilityTag kind="public" />
      </div>
      <ul className="divide-y divide-white/[0.05] rounded-xl border border-white/[0.06] bg-white/[0.02]">
        {entries.map((e) => (
          <li key={e.index} className="p-3.5" data-testid="board-entry">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
              <span>
                <Address value={e.sender} copy={false} /> · sent {formatDateTime(e.sentAt)}
              </span>
              {e.forecastOpened && (
                <span className="rounded-md border border-day/30 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-day" data-testid="board-forecast">
                  {e.forecast !== undefined ? `Forecast ${formatPct(e.forecast, 1)}` : wallet.connected ? 'Forecast opened' : 'Forecast opened · connect a wallet to read it'}
                </span>
              )}
            </div>
            {e.reasons !== undefined ? (
              <div className="mt-1.5">
                <Reasons text={e.reasons} />
              </div>
            ) : (
              <p className="mt-1.5 text-xs text-muted">{e.forecastOpened ? 'Opened by its sender. No reasons published.' : ''}</p>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
        Reasons are published by their senders after the cutoff, and the chain checks each text against the hash sent with the forecast. A forecast appears here only if its
        sender chose to open it.
      </p>
    </div>
  )
}

// ---- one pot ---------------------------------------------------------------------------------------------------------

function PotCard({ pot, market, now }: { pot: Pot; market: Market; now: number }) {
  const wallet = api.useWallet()
  const balances = api.useBalances().data
  const items = api.usePotItems(pot.id).data
  const board = api.usePotBoard(pot.id).data ?? []
  const [funding, setFunding] = useState(false)
  const phase = potPhase(pot, market, now)
  const mine = (items ?? []).filter((it) => wallet.address && it.sender.toLowerCase() === wallet.address.toLowerCase())
  const unspent = pot.scored && pot.gains !== undefined && pot.subsidy > 0n ? (pot.fundedByMe * (pot.subsidy - pot.gains)) / pot.subsidy : 0n

  return (
    <li className="rounded-2xl border border-white/[0.06] bg-white/[0.015] p-4 sm:p-5" data-testid="pot" data-pot={pot.id} data-phase={phase}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-white">Pot #{pot.id}</p>
        <StatusBadge label={POT_PHASE[phase]} tone={PHASE_TONE[phase]} live={phase === 'open'} />
      </div>

      <Crowd pot={pot} market={market} now={now} />

      <dl className="mt-3 divide-y divide-white/[0.04]">
        <Fact label="Prior">
          <span data-testid="pot-prior">{formatPct(pot.prior, 1)}</span>
          <span className="text-muted"> · forecasts are paid for beating this number</span>
        </Fact>
        <Fact label="Stake per forecast">{formatUsdc(pot.stake)}</Fact>
        <Fact label="Fee per forecast">{pot.fee > 0n ? `${formatUsdc(pot.fee)} · joins the subsidy` : 'None'}</Fact>
        <Fact label="Subsidy">
          <span className="inline-flex items-center gap-2">
            <span data-testid="pot-subsidy">{formatUsdc(pot.subsidy)}</span>
            {phase === 'open' && wallet.connected && !market.paused && (
              <button type="button" onClick={() => setFunding(true)} className="rounded-md border border-white/[0.1] px-1.5 py-0.5 text-[11px] font-semibold text-lamp transition-colors hover:bg-lamp/10" data-testid="fund-pot">
                Add
              </button>
            )}
          </span>
        </Fact>
        <Fact label="Cutoff">
          {formatDateTime(pot.cutoff)}
          {now < pot.cutoff && <span className="text-muted"> · in {formatDuration(pot.cutoff - now)}</span>}
        </Fact>
        <Fact label="Forecasts">
          <span data-testid="pot-items">{pot.items}</span>
        </Fact>
        <Fact label="Mean opened at most every">{formatSpan(pot.epochSeconds)}</Fact>
        <Fact label="Opened by">
          <Address value={pot.opener} copy={false} />
        </Fact>
        {pot.scored && (
          <Fact label="Result">
            <span data-testid="pot-result">
              {pot.returned ? 'Not scored · every stake and the whole subsidy go back' : `${pot.outcome.toUpperCase()} · ${formatUsdc(pot.gains ?? 0n)} gained from the subsidy`}
            </span>
          </Fact>
        )}
      </dl>

      {pot.returned && (
        <p className="mt-3 text-xs leading-relaxed text-text" data-testid="pot-returned" data-reason={pot.returned}>
          {RETURNED[pot.returned]} Senders claim their stakes and funders take their subsidy back, here or from the portfolio.
        </p>
      )}

      {phase === 'closed' && (
        <p className="mt-3 text-xs leading-relaxed text-muted" data-testid="pot-closed">
          {now >= pot.cutoff ? 'The cutoff has passed: this pot takes no more forecasts.' : 'The market has stopped, so this pot takes no more forecasts.'}{' '}
          {market.outcome === 'open'
            ? 'It is scored when the market resolves. Senders can publish their reasons now.'
            : 'The market has its outcome. The keeper scores the pot next. If it does not, the step is under “Keeper offline?” below.'}
        </p>
      )}
      {phase === 'scoring' && (
        <p className="mt-3 text-xs leading-relaxed text-muted" data-testid="pot-scoring">
          Two sums are being decrypted. They fix one payment rule for every forecast, without opening any of them.
          {pot.scoresAskedAt !== undefined
            ? ` If they have not come back by ${formatDateTime(pot.scoresAskedAt + POT_LIMITS.staleAfterSeconds)}, anyone can return every stake and the subsidy: the step is under “Keeper offline?” below.`
            : ''}
        </p>
      )}

      {phase === 'open' &&
        (market.paused ? (
          <Notice tone="warn" className="mt-3">
            New forecasts are paused. Publishing reasons and claiming are never paused.
          </Notice>
        ) : (
          <div className="mt-4">
            <SendForecast pot={pot} market={market} />
          </div>
        ))}

      {mine.length > 0 && (
        <ul className="mt-4 space-y-3" aria-label="Your forecasts in this pot">
          {mine.map((it) => (
            <MyItem key={it.index} pot={pot} item={it} now={now} />
          ))}
        </ul>
      )}

      {pot.fundedByMe > 0n && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3.5" data-testid="pot-funded">
          <p className="min-w-0 flex-1 text-xs leading-relaxed text-text">
            You put {formatUsdc(pot.fundedByMe)} into this pot’s subsidy.{' '}
            {pot.returned
              ? `The pot was not scored, so all of it comes back: ${formatUsdc(unspent)}, paid as cUSDC.`
              : pot.scored
                ? `The forecasts did not gain all of it: your part of the rest is ${formatUsdc(unspent)}, paid as cUSDC.`
                : 'What the forecasts do not gain comes back once the pot is scored.'}
          </p>
          {pot.scored && (
            <ActionButton variant="secondary" size="sm" action={(onStep) => api.refundPot(pot.id, onStep)} doneLabel="Taken back" data-testid="refund-pot">
              Take back {formatUsdc(unspent)}
            </ActionButton>
          )}
        </div>
      )}

      <Board entries={board} />

      <AmountDialog
        open={funding}
        onOpenChange={setFunding}
        title={`Add to the subsidy of pot #${pot.id}`}
        description="The subsidy is what forecasts can gain, all together. A larger one gives more people a reason to send a careful forecast."
        unit="USDC"
        available={balances?.usdc}
        presets={['10', '25', '100']}
        submitLabel="Add to the subsidy"
        action={(amount, onStep) => api.fundPot(pot.id, amount, onStep)}
        note={<>Paid in plain USDC, so the amount and your address are public. It can be added until the cutoff. Your part of what the forecasts do not gain comes back after the pot is scored.</>}
      />
    </li>
  )
}

// ---- opening a pot ---------------------------------------------------------------------------------------------------

const EPOCHS = [
  { seconds: 600, label: 'every 10 minutes' },
  { seconds: 3600, label: 'every hour' },
  { seconds: 6 * 3600, label: 'every 6 hours' },
  { seconds: 86_400, label: 'once a day' },
]

function OpenPot({ market, now }: { market: Market; now: number }) {
  const wallet = api.useWallet()
  const balances = api.useBalances().data
  const [open, setOpen] = useState(false)
  const [stake, setStake] = useState('5')
  const [fee, setFee] = useState('0.25')
  const [subsidy, setSubsidy] = useState('25')
  const [cutoff, setCutoff] = useState(() => toLocalInput(market.tradingEnds))
  const [epoch, setEpoch] = useState(3600)
  // The proposed prior is the market's price now. Once typed in, it is the opener's own number.
  const proposed = (proposedPrior(market.price) * 100).toFixed(1).replace(/\.0$/, '')
  const [typedPrior, setTypedPrior] = useState<string | null>(null)
  const prior = typedPrior ?? proposed

  const stakeUnits = parseAmount(stake) ?? 0n
  const feeUnits = parseAmount(fee || '0') ?? 0n
  const subsidyUnits = parseAmount(subsidy) ?? 0n
  const cutoffAt = fromLocalInput(cutoff)
  const priorBps = Math.round(Number(prior) * 100)
  const problem =
    stakeUnits < POT_LIMITS.minStake || stakeUnits > POT_LIMITS.maxStake
      ? 'The stake has to be between 1 and 500 USDC.'
      : feeUnits * POT_LIMITS.minFeeDivisor < stakeUnits || feeUnits > stakeUnits / POT_LIMITS.maxFeeDivisor
        ? `The fee has to be between 1% and 10% of the stake: ${formatUsdc(stakeUnits / POT_LIMITS.minFeeDivisor)} to ${formatUsdc(stakeUnits / POT_LIMITS.maxFeeDivisor)}.`
        : !(priorBps >= POT_LIMITS.minPriorBps && priorBps <= POT_LIMITS.maxPriorBps)
          ? 'The prior has to be between 1% and 99%.'
          : subsidyUnits < stakeUnits
            ? 'The subsidy has to be at least one stake.'
            : cutoffAt === null || cutoffAt <= now
              ? 'The cutoff has to be in the future.'
              : cutoffAt > market.tradingEnds
                ? `The cutoff cannot be later than the end of trading (${formatDateTime(market.tradingEnds)}).`
                : balances !== undefined && balances.usdc < subsidyUnits
                  ? 'You hold less plain USDC than the subsidy.'
                  : null
  const field = 'input-field font-mono text-sm tabular-nums'
  const label = 'mb-1 block text-xs font-medium text-text'

  return (
    <div className="mt-4 rounded-2xl border border-white/[0.05] bg-white/[0.015]" data-testid="open-pot">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left">
        <span className="flex items-center gap-2 text-sm font-medium text-text">
          <Plus aria-hidden className="h-3.5 w-3.5" />
          Open a pot for this market
        </span>
        <ChevronDown aria-hidden className={cn('h-4 w-4 text-muted transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="border-t border-white/[0.05] px-4 pb-4 pt-3">
          <p className="mb-3 text-xs leading-relaxed text-muted">
            Anyone can open a pot. You set the prior, the stake every forecast puts at risk, and you pay the first subsidy: the most that forecasts can gain, all together.
            Your part of what they do not gain comes back when the pot is scored. If fewer than three forecasts join, the pot is not scored and all of it comes back.
          </p>
          <div className="mb-3">
            <label htmlFor="pot-prior" className={label}>
              Prior: the probability of Yes that forecasts are scored against (%)
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <input id="pot-prior" inputMode="decimal" value={prior} onChange={(e) => setTypedPrior(e.target.value.replace(/[^0-9.]/g, ''))} className={cn(field, 'w-28')} data-testid="pot-prior-input" />
              <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-muted" data-testid="pot-prior-explained">
                Forecasts are paid for beating this number. It is fixed when the pot opens and is the same for every forecast. Proposed: the market’s price now,{' '}
                {formatCents(market.price)}.
              </p>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="pot-stake" className={label}>
                Stake per forecast (USDC)
              </label>
              <input id="pot-stake" inputMode="decimal" value={stake} onChange={(e) => setStake(e.target.value.replace(/[^0-9.]/g, ''))} className={field} />
            </div>
            <div>
              <label htmlFor="pot-fee" className={label}>
                Fee per forecast (USDC)
              </label>
              <input id="pot-fee" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value.replace(/[^0-9.]/g, ''))} className={field} />
            </div>
            <div>
              <label htmlFor="pot-subsidy" className={label}>
                Your subsidy (USDC)
              </label>
              <input id="pot-subsidy" inputMode="decimal" value={subsidy} onChange={(e) => setSubsidy(e.target.value.replace(/[^0-9.]/g, ''))} className={field} />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="pot-cutoff" className={label}>
                Cutoff: the last moment for a forecast (your local time)
              </label>
              <input id="pot-cutoff" type="datetime-local" value={cutoff} onChange={(e) => setCutoff(e.target.value)} className={field} />
            </div>
            <div>
              <label htmlFor="pot-epoch" className={label}>
                Open the mean at most
              </label>
              <select id="pot-epoch" value={epoch} onChange={(e) => setEpoch(Number(e.target.value))} className={field}>
                {EPOCHS.map((e) => (
                  <option key={e.seconds} value={e.seconds}>
                    {e.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {problem && wallet.connected && <p className="mt-2 text-xs text-no">{problem}</p>}
          {!wallet.connected ? (
            <button type="button" onClick={() => connectWallet(wallet)} className="btn-primary mt-3 text-sm">
              Connect wallet to open a pot
            </button>
          ) : (
            <ActionButton
              variant="primary"
              size="md"
              className="mt-3"
              disabled={problem !== null}
              action={(onStep) => api.openPot({ marketId: market.id, stake: stakeUnits, fee: feeUnits, cutoff: cutoffAt ?? 0, epochSeconds: epoch, prior: priorBps / 10_000, subsidy: subsidyUnits }, onStep)}
              onDone={() => setOpen(false)}
              data-testid="open-pot-button"
            >
              Open the pot · subsidy {formatUsdc(subsidyUnits)}
            </ActionButton>
          )}
          <p className="mt-1.5 text-[11px] leading-relaxed text-muted">The subsidy is paid in plain USDC, so the amount and your address are public.</p>
        </div>
      )}
    </div>
  )
}

// ---- the panel -------------------------------------------------------------------------------------------------------

export function EvidencePanel({ market, now }: { market: Market; now: number }) {
  const pots = api.usePots(market.id)
  const list = pots.data ?? []
  const canOpen = market.outcome === 'open' && now < market.tradingEnds && !market.paused
  return (
    <section className="glass-card p-5 sm:p-6" aria-labelledby="evidence-title" id="evidence" data-testid="evidence-panel">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="evidence-title" className="flex items-center gap-2 text-heading text-white">
          <FlaskConical aria-hidden className="h-4 w-4 text-lamp" />
          Evidence pots
        </h2>
        <span className="label-mono text-muted">Sealed forecasts</span>
      </div>
      <p className="mb-4 text-sm leading-relaxed text-text">
        A pot collects sealed forecasts of this market’s answer: each sender’s probability of Yes, with a stake. Nobody can read a single forecast, not the keeper and not the
        pot’s opener, unless its sender opens their own after the cutoff. Only the mean of all forecasts is opened: the crowd forecast. When the market resolves, each forecast
        is scored against the pot’s prior: a number fixed when the pot opened.
      </p>

      {pots.isLoading ? (
        <div className="space-y-3" aria-busy="true">
          <div className="skeleton h-24 w-full" />
        </div>
      ) : pots.error ? (
        <Notice tone="error" title="The pots could not be read">
          {pots.error.message}
        </Notice>
      ) : list.length === 0 ? (
        <p className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-4 text-sm text-text" data-testid="no-pots">
          This market has no evidence pot yet. {canOpen ? 'Anyone can open one below.' : 'A pot can only be opened while the market is trading.'}
        </p>
      ) : (
        <ul className="space-y-4">
          {list.map((p) => (
            <PotCard key={p.id} pot={p} market={market} now={now} />
          ))}
        </ul>
      )}

      {canOpen && <OpenPot market={market} now={now} />}
    </section>
  )
}
