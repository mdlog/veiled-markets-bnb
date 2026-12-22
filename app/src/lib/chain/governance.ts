// Who can change what, read from the chain: the governor, the contracts it owns, its two keys, and its queue.
// The governor keeps no list of what is scheduled (only "when is this id ready"), so the queue is rebuilt from its
// events: Scheduled opens an entry, Executed or Cancelled closes it. No React in here.
import { decodeFunctionData, getAbiItem, getAddress, type Abi, type AbiFunction, type Address, type Hex, type PublicClient } from 'viem'
import type { Governance, ScheduledCall } from '@/lib/api/types'
import type { ChainConfig } from './core'
import { chainlinkResolverAbi, evidencePotsAbi, veiledGovernorAbi, veiledMarketsAbi } from './generated/abis'
import { createLogReader } from './logs'

/** A contract whose calls the app can read: its address, what the page calls it, its interface. */
export interface KnownContract {
  address: Address
  name: string
  abi: Abi
}

/** One event of the governor, as far as the queue needs it. */
export interface QueueEvent {
  eventName: string
  args: Record<string, unknown>
  blockNumber: bigint
  logIndex: number
}

/** A read of the governor. `queueError` is set when the events could not be read: the queue is then unknown, not empty. */
export type GovernanceRead = Governance & { queueError?: string }

type Decoded = Pick<ScheduledCall, 'targetName' | 'decoded'>

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** One argument as text: an address checksummed, a number in decimal, a flag as yes or no, bytes as hex. */
function render(value: unknown, type: string): string {
  if (Array.isArray(value)) return `[${value.map((v) => render(v, type.replace(/\[\d*\]$/, ''))).join(', ')}]`
  if (type === 'address' && typeof value === 'string') {
    try {
      return getAddress(value)
    } catch {
      return value
    }
  }
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  if (typeof value === 'bigint' || typeof value === 'number') return value.toString()
  if (typeof value === 'string') return value
  if (value && typeof value === 'object') {
    return JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))
  }
  return String(value)
}

/**
 * Names the target of a scheduled call and decodes its data, where the target is a contract the app has the
 * interface of. An unknown target gives nothing; a known target with data that does not fit gives the name alone.
 */
export function decodeScheduled(target: Address, data: Hex, known: KnownContract[]): Decoded {
  const hit = known.find((k) => same(k.address, target))
  if (!hit) return {}
  try {
    const { functionName, args } = decodeFunctionData({ abi: hit.abi, data })
    const item = getAbiItem({ abi: hit.abi, name: data.slice(0, 10) as Hex }) as AbiFunction | undefined
    const inputs = item?.type === 'function' ? item.inputs : []
    const values = (args ?? []) as readonly unknown[]
    return {
      targetName: hit.name,
      decoded: {
        name: functionName,
        args: values.map((value, i) => ({ name: (inputs[i]?.name || `arg ${i + 1}`).replace(/_$/, ''), value: render(value, inputs[i]?.type ?? '') })),
      },
    }
  } catch {
    return { targetName: hit.name }
  }
}

/** Where a call that is still in the queue stands at `now`: the contract's own two comparisons. */
export function openStatus(readyAt: number, expiresAt: number, now: number): 'waiting' | 'ready' | 'expired' {
  if (now < readyAt) return 'waiting'
  return now > expiresAt ? 'expired' : 'ready'
}

/**
 * The queue from the governor's events, newest first. An id can be scheduled again after it was run or cancelled, so
 * every Scheduled opens a new entry and an Executed or Cancelled closes the latest open entry of its id.
 * `timeOf` gives the time of a block, if it is known (when the call was scheduled).
 */
export function buildQueue(
  events: QueueEvent[],
  now: number,
  grace: number,
  decode: (target: Address, data: Hex) => Decoded,
  timeOf: (blockNumber: bigint) => number | undefined = () => undefined,
): ScheduledCall[] {
  const ordered = [...events].sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1))
  const queue: ScheduledCall[] = []
  const open = new Map<string, ScheduledCall>()
  for (const e of ordered) {
    const id = String(e.args.id ?? '').toLowerCase()
    if (e.eventName === 'Scheduled') {
      const target = e.args.target as Address
      const data = e.args.data as Hex
      const readyAt = Number(e.args.readyAt)
      const call: ScheduledCall = {
        id: e.args.id as Hex,
        target,
        data,
        salt: e.args.salt as Hex,
        ...decode(target, data),
        scheduledAt: timeOf(e.blockNumber),
        readyAt,
        expiresAt: readyAt + grace,
        status: 'waiting',
      }
      queue.push(call)
      open.set(id, call)
    } else if (e.eventName === 'Executed' || e.eventName === 'Cancelled') {
      const call = open.get(id)
      if (!call) continue
      call.status = e.eventName === 'Executed' ? 'executed' : 'cancelled'
      open.delete(id)
    }
  }
  for (const call of open.values()) call.status = openStatus(call.readyAt, call.expiresAt, now)
  return queue.reverse()
}

export function createGovernance(cfg: ChainConfig, client: PublicClient) {
  const a = cfg.addresses
  const governor = { address: a.governor, abi: veiledGovernorAbi } as const
  const known: KnownContract[] = [
    { address: a.markets, name: 'Markets', abi: veiledMarketsAbi as Abi },
    { address: a.chainlinkResolver, name: 'Price resolver', abi: chainlinkResolverAbi as Abi },
    { address: a.pots, name: 'Evidence pots', abi: evidencePotsAbi as Abi },
    { address: a.governor, name: 'Governor', abi: veiledGovernorAbi as Abi },
  ]
  // one reader for the life of the page: after the first read only new blocks are asked for
  const events = createLogReader(client, { address: a.governor, abi: veiledGovernorAbi as Abi, fromBlock: BigInt(a.block) })
  const blockTimes = new Map<bigint, number>()
  // what never changes after deployment is read once
  let fixed: Promise<{ delaySeconds: number; registryDelaySeconds: number; graceSeconds: number }> | undefined

  const readFixed = () =>
    (fixed ??= Promise.all([
      client.readContract({ ...governor, functionName: 'delay' }),
      client.readContract({ ...governor, functionName: 'registryDelay' }),
      client.readContract({ ...governor, functionName: 'GRACE' }),
    ]).then(
      ([delay, registryDelay, grace]) => ({ delaySeconds: Number(delay), registryDelaySeconds: Number(registryDelay), graceSeconds: Number(grace) }),
      (e) => {
        fixed = undefined
        throw e
      },
    ))

  const ownerOf = (address: Address) => client.readContract({ address, abi: veiledMarketsAbi, functionName: 'owner' })

  async function timeOfBlocks(numbers: bigint[]) {
    const missing = [...new Set(numbers)].filter((n) => !blockTimes.has(n))
    await Promise.all(
      missing.map(async (blockNumber) => {
        const block = await client.getBlock({ blockNumber }).catch(() => undefined)
        if (block) blockTimes.set(blockNumber, Number(block.timestamp))
      }),
    )
  }

  async function read(): Promise<GovernanceRead> {
    const [times, admin, guardian, paused, marketsOwner, resolverOwner, potsOwner, head, logs] = await Promise.all([
      readFixed(),
      client.readContract({ ...governor, functionName: 'admin' }),
      client.readContract({ ...governor, functionName: 'guardian' }),
      client.readContract({ address: a.markets, abi: veiledMarketsAbi, functionName: 'paused' }),
      ownerOf(a.markets),
      ownerOf(a.chainlinkResolver),
      ownerOf(a.pots),
      client.getBlock(),
      // the keys and the owners are worth showing even when a node refuses to hand out old events
      events.read().then(
        (list) => ({ list, error: undefined as string | undefined }),
        (e: unknown) => ({ list: [], error: e instanceof Error ? e.message.split('\n')[0] : String(e) }),
      ),
    ])
    const queueEvents = logs.list.filter((l) => l.eventName === 'Scheduled' || l.eventName === 'Executed' || l.eventName === 'Cancelled')
    await timeOfBlocks(queueEvents.filter((l) => l.eventName === 'Scheduled').map((l) => l.blockNumber))
    const owned = [
      { name: 'Markets', address: a.markets, owner: marketsOwner },
      { name: 'Price resolver', address: a.chainlinkResolver, owner: resolverOwner },
      { name: 'Evidence pots', address: a.pots, owner: potsOwner },
    ].map((c) => ({ ...c, governed: same(c.owner, a.governor) }))
    return {
      governor: a.governor,
      admin,
      guardian,
      ...times,
      paused,
      owned,
      queue: buildQueue(queueEvents, Number(head.timestamp), times.graceSeconds, (target, data) => decodeScheduled(target, data, known), (n) => blockTimes.get(n)),
      ...(logs.error ? { queueError: logs.error } : {}),
    }
  }

  /** The transaction that runs a scheduled call: `execute` on the governor with the call's own target, data and salt. */
  function executeCall(call: ScheduledCall) {
    return { address: a.governor, abi: veiledGovernorAbi as Abi, functionName: 'execute', args: [call.target, call.data, call.salt] as readonly unknown[] }
  }

  return { read, executeCall, known }
}
