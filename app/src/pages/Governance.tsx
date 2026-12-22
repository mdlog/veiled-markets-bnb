// Who can change what: the governor that owns the contracts, its two keys, its delays and its queue of scheduled
// calls. Everything on this page is public on chain; nothing here needs a wallet except running a call.
import type { ReactNode } from 'react'
import { ActionButton } from '@/components/ActionButton'
import { AppShell, PageHeading } from '@/components/AppShell'
import { Address, CopyButton } from '@/components/ui/Address'
import { DemoTag, Fact, Notice, RecordPanel, Skeleton } from '@/components/ui/kit'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { api, demo, type Governance as GovernanceData, type ScheduledCall } from '@/lib/api'
import { errorMessage } from '@/lib/errors'
import { formatDateTime, formatDuration, formatSpan, shortAddress } from '@/lib/format'
import type { StatusTone } from '@/lib/market'
import { useNow } from '@/lib/time'
import { usePageTitle } from '@/lib/usePageTitle'
import { connectWallet } from '@/lib/wallet-ui'

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** "72 hours", "7 days", "14 days": whole weeks and more in days, anything shorter as the contract counts it. */
function span(seconds: number): string {
  if (seconds >= 7 * 86_400 && seconds % 86_400 === 0) return `${seconds / 86_400} days`
  return formatSpan(seconds)
}

const STATUS: Record<ScheduledCall['status'], { label: string; tone: StatusTone }> = {
  waiting: { label: 'Waiting', tone: 'muted' },
  ready: { label: 'Can run now', tone: 'gold' },
  expired: { label: 'Expired', tone: 'warn' },
  executed: { label: 'Run', tone: 'yes' },
  cancelled: { label: 'Cancelled', tone: 'no' },
}

/** The most of a call's raw data the page prints: the selector and four words. The rest is on the explorer. */
const RAW_CHARS = 2 + 8 + 4 * 64

// ---- the contracts and their owner ----------------------------------------------------------------------------------

function Owned({ g }: { g: GovernanceData }) {
  const stray = g.owned.filter((c) => !c.governed)
  return (
    <RecordPanel title="The contracts and their owner">
      <div data-testid="governance-owned">
        <p className="text-sm leading-relaxed text-text">
          An owner is the one address that may change a contract's settings. Here it should be the governor for all three. The governor is a contract, not a person: it has no function that acts on its own judgment. It only
          makes calls that waited in its queue.
        </p>
        <dl className="mt-3 divide-y divide-white/[0.06] border-y border-white/[0.06]">
          <Fact label="The governor">
            <Address value={g.governor} />
          </Fact>
        </dl>
        <ul className="mt-4 space-y-3">
          {g.owned.map((c) => (
            <li key={c.address} data-testid="owned-contract" data-governed={c.governed} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-white">{c.name}</p>
                <StatusBadge label={c.governed ? 'Owned by the governor' : 'NOT owned by the governor'} tone={c.governed ? 'yes' : 'warn'} />
              </div>
              <dl className="mt-2">
                <Fact label="Contract">
                  <Address value={c.address} />
                </Fact>
                <Fact label="Its owner, read from the contract">
                  <Address value={c.owner} />
                </Fact>
              </dl>
            </li>
          ))}
          <li className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold text-white">Sealed court</p>
              <StatusBadge label="No owner at all" tone="muted" />
            </div>
            <dl className="mt-2">
              <Fact label="Contract">
                <Address value={api.addresses.court} />
              </Fact>
            </dl>
            <p className="mt-1 text-xs leading-relaxed text-muted">The court has no owner, so the governor has nothing to call on it.</p>
          </li>
        </ul>
        {stray.length > 0 && (
          <Notice tone="warn" className="mt-4" title="Not everything is owned by the governor">
            {stray.map((c) => c.name).join(', ')}: the owner is another address. Whoever holds it can change {stray.length === 1 ? 'this contract' : 'these contracts'} without the delays below.
          </Notice>
        )}
      </div>
    </RecordPanel>
  )
}

// ---- the keys, the delays, the pause --------------------------------------------------------------------------------

function Keys({ g }: { g: GovernanceData }) {
  const oneKey = sameAddress(g.admin, g.guardian)
  return (
    <RecordPanel title="The two keys and the delays">
      <div data-testid="governance-keys">
        <dl className="divide-y divide-white/[0.06] border-y border-white/[0.06]">
          <Fact label="Admin">
            <Address value={g.admin} />
          </Fact>
          <Fact label="Guardian">
            <Address value={g.guardian} />
          </Fact>
          <Fact label="Wait for a change of resolvers, price feeds, keys or owners">{span(g.registryDelaySeconds)}</Fact>
          <Fact label="Wait for any other call: the pots’ seed into a pot">{span(g.delaySeconds)}</Fact>
          <Fact label="Time to run a call once its wait is over">{span(g.graceSeconds)}</Fact>
          <Fact label="New markets, orders, pots and forecasts">
            <span data-testid="governance-paused">
              <StatusBadge label={g.paused ? 'Paused' : 'Open'} tone={g.paused ? 'warn' : 'yes'} />
            </span>
          </Fact>
        </dl>
        <Notice tone={oneKey ? 'warn' : 'info'} className="mt-4" title={oneKey ? 'One key holds both roles here' : 'Two different keys'}>
          {oneKey ? (
            <span data-testid="governance-one-key">
              On this test network the admin and the guardian are one key, the deployer's. On mainnet the admin is meant to be a multisig and the guardian a separate key.
            </span>
          ) : (
            <span data-testid="governance-two-keys">The admin and the guardian are two different keys.</span>
          )}
        </Notice>
        <p className="mt-4 text-sm leading-relaxed text-text">
          A pause stops new markets, new orders, new pots, new pot funding and new forecasts. It never stops cancelling an order, filling, resolving, redeeming, claiming or refunding: the contracts have no switch for those.
        </p>
      </div>
    </RecordPanel>
  )
}

const ROLES: { who: string; can: ReactNode[]; cannot: ReactNode[] }[] = [
  {
    who: 'The admin',
    can: [
      'Put a call in the queue: allow or remove a resolver or a price feed, replace the admin or the guardian, move the ownership of a contract. These can run 7 days later.',
      'Queue a call that puts the pots’ seed into a pot. The seed is what losing forecasts forfeited, and the unspent fees of earlier pots. It can run 72 hours later.',
      'Cancel a call that is in the queue, at once.',
      'Pause, and lift a pause, at once.',
    ],
    cannot: ['Run a call before its wait is over.', 'Queue a call to an address that holds no contract.', 'Touch a market, a question, the stakes of a pot or any encrypted value.'],
  },
  {
    who: 'The guardian',
    can: ['Pause new markets, orders, pots and forecasts, at once.', 'Cancel a call that is in the queue, at once.'],
    cannot: ['Put a call in the queue, or run one early.', 'Lift a pause.', 'Cancel a call to the governor itself. So it cannot block its own replacement.'],
  },
  {
    who: 'Anyone',
    can: ['Run a call from the queue once its wait is over, for 14 days. The decision was made in public when it was scheduled.'],
    cannot: ['Run a call that is not in the queue, was cancelled, or has expired.'],
  },
]

function Roles() {
  return (
    <RecordPanel title="Who can change what">
      <div className="grid gap-4 lg:grid-cols-3" data-testid="governance-roles">
        {ROLES.map((r) => (
          <div key={r.who} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-4">
            <p className="text-sm font-semibold text-white">{r.who}</p>
            <p className="label-mono mt-3 text-yes-400">Can</p>
            <ul className="mt-1.5 list-disc space-y-1.5 pl-4 text-sm leading-relaxed text-text">
              {r.can.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
            <p className="label-mono mt-3 text-no-400">Cannot</p>
            <ul className="mt-1.5 list-disc space-y-1.5 pl-4 text-sm leading-relaxed text-text">
              {r.cannot.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <p className="mt-4 text-sm leading-relaxed text-text">
        A resolver or a feed that is removed stops serving new markets only. A market keeps the resolver it was created with, and a price question keeps its feed and its strike.
      </p>
    </RecordPanel>
  )
}

// ---- the queue --------------------------------------------------------------------------------------------------------

function CallBody({ call }: { call: ScheduledCall }) {
  if (call.decoded) {
    return (
      <div className="mt-3 rounded-lg border border-white/[0.06] bg-black/20 p-3">
        <p className="cipher break-all text-sm text-white" data-testid="call-function">
          {call.decoded.name}({call.decoded.args.map((x) => x.name).join(', ')})
        </p>
        {call.decoded.args.length > 0 && (
          <dl className="mt-2 space-y-1.5">
            {call.decoded.args.map((arg, i) => (
              <div key={i} className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
                <dt className="shrink-0 text-xs text-muted sm:w-28">{arg.name}</dt>
                <dd className="cipher min-w-0 break-all text-xs text-surface-100">{arg.value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    )
  }
  const bytes = Math.max(0, (call.data.length - 2) / 2)
  const cut = call.data.length > RAW_CHARS
  return (
    <div className="mt-3 rounded-lg border border-white/[0.06] bg-black/20 p-3">
      <p className="text-xs leading-relaxed text-muted">
        {call.targetName ? 'This app cannot read this call from the interface it has.' : 'This app does not know this contract, so it cannot read the call.'} Its raw data, {bytes} bytes:
      </p>
      <p className="cipher mt-1.5 max-h-32 overflow-hidden break-all text-xs text-surface-100" data-testid="call-raw">
        {cut ? `${call.data.slice(0, RAW_CHARS)}…` : call.data}
      </p>
      <div className="mt-1 flex items-center gap-1 text-xs text-muted">
        <CopyButton value={call.data} label="Copy the raw data" />
        <span>Copy all of it</span>
      </div>
    </div>
  )
}

function Call({ call, now }: { call: ScheduledCall; now: number }) {
  const wallet = api.useWallet()
  const status = STATUS[call.status]
  const open = call.status === 'waiting' || call.status === 'ready'
  const left = call.readyAt - now
  const canSend = wallet.connected && wallet.rightChain
  return (
    <li data-testid="scheduled-call" data-status={call.status} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-white">
          <span>{call.targetName ?? 'A contract this app does not know'}</span>
          <Address value={call.target} className="font-normal" />
        </p>
        <StatusBadge label={status.label} tone={status.tone} live={call.status === 'ready'} />
      </div>
      <CallBody call={call} />
      <dl className="mt-3 divide-y divide-white/[0.06]">
        <Fact label="Scheduled">{call.scheduledAt ? formatDateTime(call.scheduledAt) : 'Time not read'}</Fact>
        <Fact label="Can run from">
          {formatDateTime(call.readyAt)}
          {call.status === 'waiting' && <span className="ml-2 text-xs font-normal text-muted">{left > 0 ? `in ${formatDuration(left)}` : 'any moment now'}</span>}
        </Fact>
        <Fact label="Until">{formatDateTime(call.expiresAt)}</Fact>
        <Fact label="Call id">
          <span className="inline-flex items-center gap-1">
            <span className="cipher" title={call.id}>
              {shortAddress(call.id, 10, 8)}
            </span>
            <CopyButton value={call.id} label="Copy the call id" />
          </span>
        </Fact>
      </dl>
      {open ? (
        <div className="mt-3 flex flex-wrap items-start gap-x-4 gap-y-2">
          <ActionButton variant="primary" size="sm" data-testid="run-call" disabled={call.status !== 'ready' || !canSend} action={(onStep) => api.runScheduled(call, onStep)}>
            Run
          </ActionButton>
          <p className="min-w-0 flex-1 pt-2 text-xs leading-relaxed text-muted">
            {call.status === 'waiting' ? (
              `Nobody can run this call before ${formatDateTime(call.readyAt)}. The admin or the guardian can still cancel it.`
            ) : !wallet.connected ? (
              <>
                Its wait is over. Anyone can run it now.{' '}
                <button type="button" onClick={() => connectWallet(wallet)} className="font-semibold text-brand-400 hover:underline">
                  Connect a wallet
                </button>{' '}
                to send the transaction.
              </>
            ) : !wallet.rightChain ? (
              `Its wait is over. Switch your wallet to ${api.chainName} to run it.`
            ) : (
              'Its wait is over. Anyone can run it now: your wallet sends the transaction and pays the gas. The call itself was decided when it was scheduled.'
            )}
          </p>
        </div>
      ) : (
        <p className="mt-3 text-xs leading-relaxed text-muted">
          {call.status === 'executed'
            ? 'This call was run. It is no longer in the queue.'
            : call.status === 'cancelled'
              ? 'This call was cancelled before it ran. It is no longer in the queue.'
              : `Nobody ran this call in the ${span(call.expiresAt - call.readyAt)} it had. It can no longer run.`}
        </p>
      )}
    </li>
  )
}

function Queue({ g, now }: { g: GovernanceData; now: number }) {
  // A chain read that got the keys and the owners but not the governor's events says so here (see lib/chain/governance).
  const queueError = g.queueError
  return (
    <RecordPanel title="Scheduled calls">
      <div data-testid="governance-queue">
        <p className="text-sm leading-relaxed text-text">
          Every change starts here, in public, and waits. This list is put together from the events of the governor: each call that was scheduled, and whether it was run or cancelled since. Newest first.
        </p>
        {queueError ? (
          <Notice tone="error" className="mt-4" title="The queue could not be read">
            The network node did not hand over the events of the governor, so this page cannot say what is scheduled. The rest of the page was read. ({queueError})
          </Notice>
        ) : g.queue.length === 0 ? (
          <p className="mt-4 rounded-xl border border-dashed border-white/[0.1] px-4 py-8 text-center text-sm text-muted" data-testid="queue-empty">
            Nothing is scheduled.
          </p>
        ) : (
          <ul className="mt-4 space-y-3">
            {g.queue.map((call, i) => (
              // an id can be scheduled again after it was run or cancelled, so the id alone is not a key
              <Call key={`${call.id}-${g.queue.length - i}`} call={call} now={now} />
            ))}
          </ul>
        )}
      </div>
    </RecordPanel>
  )
}

// ---- the page ---------------------------------------------------------------------------------------------------------

function Loading() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Reading the governor" data-testid="governance-loading">
      <Skeleton className="h-48 w-full" />
      <Skeleton className="h-48 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  )
}

export default function Governance() {
  usePageTitle('Who can change what')
  const governance = api.useGovernance()
  const now = useNow()
  const g = governance.data
  return (
    <AppShell>
      <PageHeading
        overline="Governance"
        title="Who can change what"
        lead="A few things about this protocol can be changed, such as which price feeds and resolvers new markets may use. This page shows who can change them, how long every change has to wait in public first, and what is waiting right now."
        actions={demo ? <DemoTag>Demo data</DemoTag> : undefined}
      />
      {g ? (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-2">
            <Owned g={g} />
            <Keys g={g} />
          </div>
          <Roles />
          <Queue g={g} now={now} />
        </div>
      ) : governance.error ? (
        <Notice
          tone="error"
          title="The governor could not be read"
          action={
            <button type="button" onClick={() => governance.refetch()} className="btn-secondary text-sm">
              Try again
            </button>
          }
        >
          <span data-testid="governance-error">{errorMessage(governance.error)}</span>
        </Notice>
      ) : (
        <Loading />
      )}
    </AppShell>
  )
}
