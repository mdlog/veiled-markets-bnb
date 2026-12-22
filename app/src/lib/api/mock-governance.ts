// The in-memory governor of the demo: what VeiledGovernor.sol is on chain, with a sample queue that shows every state
// a scheduled call can be in. It keeps the contract's rules: a call that changes the resolver list, the list of
// price feeds, a role or an owner waits 7 days; any other call, which in practice is putting the pots' seed into a
// pot, waits 72 hours; a call can be run by anyone from then on and for 14 days, and a call that was run or
// cancelled is gone from the queue. Nothing here talks to a network (and nothing imports viem:
// the selectors below were worked out once and written down).
import { ActionError } from './types'
import type { Address, Governance, Hex, ScheduledCall } from './types'

const HOUR = 3_600
const DAY = 86_400
const DELAY = 72 * HOUR
const REGISTRY_DELAY = 7 * DAY
const GRACE = 14 * DAY

/** On a test network one key holds both roles: the deployer's. */
const DEPLOYER: Address = '0x9D2b7A64c1E5f08b3A7C6d4E2F1a0B9c8D7e6F5A'
const NEW_RESOLVER: Address = '0x7E57aB1e0c4D2f6A8b0C2e4F6a8B0d2E4f6A8c0E'
const OLD_FEED: Address = '0x3fA98c1D7b25E0649aC8F1d3B5e7A9c1D3f5B7e9'

// keccak256 of each signature, first four bytes
const SELECTOR = {
  setFeed: '0xc7c73cd4', // setFeed(address,bool)
  setResolver: '0x1da6ed7c', // setResolver(address,bool)
  seedPot: '0x39177543', // seedPot(uint256,uint64)
} as const

const word = (hex: string) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0')
const flag = (on: boolean) => word(on ? '1' : '0')

/** 32 made-up bytes that are the same on every load. Not a real hash. */
function fakeBytes32(seed: string): Hex {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  let out = '0x'
  for (let round = 0; round < 8; round++) {
    for (let i = 0; i < seed.length; i++) {
      h1 = Math.imul(h1 ^ seed.charCodeAt(i), 0x01000193) >>> 0
      h2 = Math.imul(h2 + seed.charCodeAt(i) + round, 0x85ebca6b) >>> 0
    }
    out += ((h1 ^ h2) >>> 0).toString(16).padStart(8, '0')
  }
  return out as Hex
}

interface Entry {
  call: Omit<ScheduledCall, 'status'>
  closed?: 'executed' | 'cancelled'
}

export interface MockGovernanceOptions {
  /** The pretend chain's clock, in unix seconds. */
  now: () => number
  addresses: { markets: Address; chainlinkResolver: Address; pots: Address; governor: Address }
  feeds: { address: Address; name: string }[]
}

export function createMockGovernance(opts: MockGovernanceOptions) {
  const a = opts.addresses
  const t0 = opts.now()
  const feed = (i: number) => opts.feeds[i] ?? opts.feeds[opts.feeds.length - 1] ?? { address: OLD_FEED, name: 'A price feed' }
  const entries: Entry[] = []

  function schedule(
    target: Address,
    targetName: string,
    name: string,
    data: Hex,
    args: { name: string; value: string }[],
    scheduledAt: number,
    delay: number,
    closed?: Entry['closed'],
  ) {
    const salt = fakeBytes32(`salt ${entries.length}`)
    entries.push({
      call: {
        id: fakeBytes32(`${target}${data}${salt}`),
        target,
        targetName,
        data,
        salt,
        decoded: { name, args },
        scheduledAt,
        readyAt: scheduledAt + delay,
        expiresAt: scheduledAt + delay + GRACE,
      },
      closed,
    })
  }

  const setFeed = (address: Address, allowed: boolean) => `${SELECTOR.setFeed}${word(address)}${flag(allowed)}` as Hex
  const feedArgs = (f: { address: Address; name: string }, allowed: boolean) => [
    { name: 'feed', value: `${f.address} (${f.name})` },
    { name: 'allowed', value: allowed ? 'yes' : 'no' },
  ]

  // Oldest first, as they were scheduled. A change to the list of price feeds waits seven days, like a change of
  // resolvers, keys or owners.
  // A feed's removal that nobody ran in its 14 days: it can no longer be run.
  schedule(a.chainlinkResolver, 'Price resolver', 'setFeed', setFeed(OLD_FEED, false), [{ name: 'feed', value: OLD_FEED }, { name: 'allowed', value: 'no' }], t0 - 22 * DAY, REGISTRY_DELAY)
  // A new feed that was run when its seven days had passed.
  schedule(a.chainlinkResolver, 'Price resolver', 'setFeed', setFeed(feed(2).address, true), feedArgs(feed(2), true), t0 - 10 * DAY, REGISTRY_DELAY, 'executed')
  // Another new feed. Its seven days are over: anyone can run it now.
  schedule(a.chainlinkResolver, 'Price resolver', 'setFeed', setFeed(feed(3).address, true), feedArgs(feed(3), true), t0 - 7 * DAY - 5 * HOUR, REGISTRY_DELAY)
  // The pots' seed into a pot: the one call with the 72-hour wait. This one was cancelled while it waited.
  schedule(
    a.pots,
    'Evidence pots',
    'seedPot',
    `${SELECTOR.seedPot}${word('1')}${word((25_000_000).toString(16))}` as Hex,
    [{ name: 'potId', value: '1' }, { name: 'amount', value: '25000000 (25.00 USDC)' }],
    t0 - 2 * DAY,
    DELAY,
    'cancelled',
  )
  // A new resolver: seven days, six of them still to go.
  schedule(
    a.markets,
    'Markets',
    'setResolver',
    `${SELECTOR.setResolver}${word(NEW_RESOLVER)}${flag(true)}` as Hex,
    [{ name: 'resolver', value: NEW_RESOLVER }, { name: 'allowed', value: 'yes' }],
    t0 - DAY,
    REGISTRY_DELAY,
  )

  const statusOf = (e: Entry, now: number): ScheduledCall['status'] => {
    if (e.closed) return e.closed
    if (now < e.call.readyAt) return 'waiting'
    return now > e.call.expiresAt ? 'expired' : 'ready'
  }

  function read(): Governance {
    const now = opts.now()
    return {
      governor: a.governor,
      admin: DEPLOYER,
      guardian: DEPLOYER,
      delaySeconds: DELAY,
      registryDelaySeconds: REGISTRY_DELAY,
      graceSeconds: GRACE,
      paused: false,
      owned: [
        { name: 'Markets', address: a.markets, owner: a.governor, governed: true },
        { name: 'Price resolver', address: a.chainlinkResolver, owner: a.governor, governed: true },
        { name: 'Evidence pots', address: a.pots, owner: a.governor, governed: true },
      ],
      queue: entries.map((e) => ({ ...e.call, decoded: e.call.decoded && { ...e.call.decoded, args: e.call.decoded.args.map((x) => ({ ...x })) }, status: statusOf(e, now) })).reverse(),
    }
  }

  /** What `execute` does: refuses a call that is not in the queue, too early or too late; otherwise runs it, once. */
  function run(id: Hex) {
    const now = opts.now()
    // the latest entry of this id: an id that was run or cancelled can have been scheduled again
    const entry = [...entries].reverse().find((e) => e.call.id.toLowerCase() === id.toLowerCase())
    if (!entry) throw new ActionError('This call is not in the queue.')
    const status = statusOf(entry, now)
    if (status === 'executed') throw new ActionError('This call has already been run.')
    if (status === 'cancelled') throw new ActionError('This call was cancelled. It can no longer be run.')
    if (status === 'waiting') throw new ActionError('It is too early: the delay of this call has not passed yet.')
    if (status === 'expired') throw new ActionError('This call has expired: nobody ran it within 14 days of its delay.')
    entry.closed = 'executed'
  }

  return { read, run }
}
