// The two pure pieces of the governance reader: naming and decoding a scheduled call, and rebuilding the queue from
// the governor's events.
import { encodeFunctionData, parseAbi, type Abi, type Address, type Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { chainlinkResolverAbi, evidencePotsAbi, veiledGovernorAbi, veiledMarketsAbi } from './generated/abis'
import { buildQueue, decodeScheduled, openStatus, type KnownContract, type QueueEvent } from './governance'

const MARKETS: Address = '0x2279B7A0a67DB372996a5FaB50D91eAA73d2eBe6'
const RESOLVER: Address = '0x8A791620dd6260079BF849Dc5567aDC3F2FdC318'
const POTS: Address = '0xA51c1fc2f0D1a1b8494Ed1FE312d7C3a78Ed91C0'
const GOVERNOR: Address = '0x0B306BF915C4d645ff596e518fAf3F9669b97016'
const SOMEONE: Address = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'

const known: KnownContract[] = [
  { address: MARKETS, name: 'Markets', abi: veiledMarketsAbi as Abi },
  { address: RESOLVER, name: 'Price resolver', abi: chainlinkResolverAbi as Abi },
  { address: POTS, name: 'Evidence pots', abi: evidencePotsAbi as Abi },
  { address: GOVERNOR, name: 'Governor', abi: veiledGovernorAbi as Abi },
]

describe('decodeScheduled', () => {
  it('names the price resolver and reads setFeed, the address checksummed and the flag as yes or no', () => {
    const data = encodeFunctionData({ abi: chainlinkResolverAbi, functionName: 'setFeed', args: [SOMEONE.toLowerCase() as Address, true] })
    expect(decodeScheduled(RESOLVER, data, known)).toEqual({
      targetName: 'Price resolver',
      decoded: { name: 'setFeed', args: [{ name: 'feed', value: SOMEONE }, { name: 'allowed', value: 'yes' }] },
    })
    const off = encodeFunctionData({ abi: chainlinkResolverAbi, functionName: 'setFeed', args: [SOMEONE, false] })
    expect(decodeScheduled(RESOLVER, off, known).decoded?.args[1]).toEqual({ name: 'allowed', value: 'no' })
  })

  it('finds the target whatever the case of its address', () => {
    const data = encodeFunctionData({ abi: veiledMarketsAbi, functionName: 'setResolver', args: [SOMEONE, true] })
    const out = decodeScheduled(MARKETS.toLowerCase() as Address, data, known)
    expect(out.targetName).toBe('Markets')
    expect(out.decoded?.name).toBe('setResolver')
    expect(out.decoded?.args.map((x) => x.value)).toEqual([SOMEONE, 'yes'])
  })

  it('writes numbers in decimal', () => {
    const data = encodeFunctionData({ abi: evidencePotsAbi, functionName: 'seedPot', args: [7n, 25_000_000n] })
    expect(decodeScheduled(POTS, data, known)).toEqual({
      targetName: 'Evidence pots',
      decoded: { name: 'seedPot', args: [{ name: 'potId', value: '7' }, { name: 'amount', value: '25000000' }] },
    })
  })

  it('reads a call to the governor itself with the governor interface', () => {
    const data = encodeFunctionData({ abi: veiledGovernorAbi, functionName: 'setGuardian', args: [SOMEONE] })
    expect(decodeScheduled(GOVERNOR, data, known)).toEqual({
      targetName: 'Governor',
      decoded: { name: 'setGuardian', args: [{ name: 'guardian', value: SOMEONE }] },
    })
    const admin = encodeFunctionData({ abi: veiledGovernorAbi, functionName: 'setAdmin', args: [SOMEONE] })
    expect(decodeScheduled(GOVERNOR, admin, known).decoded?.name).toBe('setAdmin')
  })

  it('leaves bytes as hex and numbers arguments that have no name', () => {
    const abi = parseAbi(['function poke(bytes32 key, bytes blob, bool)'])
    const key = `0x${'ab'.repeat(32)}` as Hex
    const data = encodeFunctionData({ abi, functionName: 'poke', args: [key, '0xdeadbeef', false] })
    expect(decodeScheduled(SOMEONE, data, [{ address: SOMEONE, name: 'Test', abi: abi as Abi }]).decoded).toEqual({
      name: 'poke',
      args: [{ name: 'key', value: key }, { name: 'blob', value: '0xdeadbeef' }, { name: 'arg 3', value: 'no' }],
    })
  })

  it('says nothing about a contract it does not know, and only the name when the data does not fit', () => {
    const data = encodeFunctionData({ abi: chainlinkResolverAbi, functionName: 'setFeed', args: [SOMEONE, true] })
    expect(decodeScheduled(SOMEONE, data, known)).toEqual({})
    expect(decodeScheduled(RESOLVER, '0xdeadbeef', known)).toEqual({ targetName: 'Price resolver' })
    // setFeed is not a function of the markets contract
    expect(decodeScheduled(MARKETS, data, known)).toEqual({ targetName: 'Markets' })
  })
})

const GRACE = 14 * 86_400
const ID_A = `0x${'a1'.repeat(32)}` as Hex
const ID_B = `0x${'b2'.repeat(32)}` as Hex
const SALT = `0x${'00'.repeat(32)}` as Hex
const DATA = encodeFunctionData({ abi: chainlinkResolverAbi, functionName: 'setFeed', args: [SOMEONE, true] })

const scheduled = (id: Hex, readyAt: number, block: number, logIndex = 0): QueueEvent => ({
  eventName: 'Scheduled',
  args: { id, target: RESOLVER, data: DATA, salt: SALT, readyAt: BigInt(readyAt) },
  blockNumber: BigInt(block),
  logIndex,
})
const executed = (id: Hex, block: number, logIndex = 0): QueueEvent => ({ eventName: 'Executed', args: { id, target: RESOLVER, data: DATA }, blockNumber: BigInt(block), logIndex })
const cancelled = (id: Hex, block: number, logIndex = 0): QueueEvent => ({ eventName: 'Cancelled', args: { id }, blockNumber: BigInt(block), logIndex })
const decode = (target: Address, data: Hex) => decodeScheduled(target, data, known)

describe('buildQueue', () => {
  it('gives an open call its state from the clock: waiting, ready, expired', () => {
    const at = (now: number) => buildQueue([scheduled(ID_A, 1_000, 5)], now, GRACE, decode)[0].status
    expect(at(999)).toBe('waiting')
    expect(at(1_000)).toBe('ready')
    // the contract refuses only after readyAt + GRACE
    expect(at(1_000 + GRACE)).toBe('ready')
    expect(at(1_000 + GRACE + 1)).toBe('expired')
    expect(openStatus(1_000, 1_000 + GRACE, 1_000 + GRACE + 1)).toBe('expired')
  })

  it('carries the call, its decoded form, its times and the block time it was scheduled at', () => {
    const [call] = buildQueue([scheduled(ID_A, 1_000, 5)], 0, GRACE, decode, (n) => (n === 5n ? 700 : undefined))
    expect(call).toMatchObject({ id: ID_A, target: RESOLVER, data: DATA, salt: SALT, targetName: 'Price resolver', scheduledAt: 700, readyAt: 1_000, expiresAt: 1_000 + GRACE, status: 'waiting' })
    expect(call.decoded?.name).toBe('setFeed')
    expect(buildQueue([scheduled(ID_A, 1_000, 6)], 0, GRACE, decode)[0].scheduledAt).toBeUndefined()
  })

  it('closes a call that was run or cancelled, whatever the clock says', () => {
    const queue = buildQueue([scheduled(ID_A, 1_000, 1), scheduled(ID_B, 2_000, 2), executed(ID_A, 3), cancelled(ID_B, 4)], 10 ** 9, GRACE, decode)
    expect(queue.map((c) => [c.id, c.status])).toEqual([
      [ID_B, 'cancelled'],
      [ID_A, 'executed'],
    ])
  })

  it('opens a new entry when an id is scheduled again after it was run', () => {
    const events = [scheduled(ID_A, 1_000, 1), executed(ID_A, 2), scheduled(ID_A, 5_000, 3)]
    const queue = buildQueue(events, 4_000, GRACE, decode)
    expect(queue.map((c) => [c.readyAt, c.status])).toEqual([
      [5_000, 'waiting'],
      [1_000, 'executed'],
    ])
    // the second round is cancelled: the first stays executed
    const later = buildQueue([...events, cancelled(ID_A, 4)], 6_000, GRACE, decode)
    expect(later.map((c) => c.status)).toEqual(['cancelled', 'executed'])
    // and a third round is its own entry again
    const third = buildQueue([...events, cancelled(ID_A, 4), scheduled(ID_A, 9_000, 5)], 9_500, GRACE, decode)
    expect(third.map((c) => c.status)).toEqual(['ready', 'cancelled', 'executed'])
  })

  it('reads the events in chain order, however they arrive', () => {
    // scheduled, run and scheduled again inside one block; handed over backwards
    const events = [scheduled(ID_A, 5_000, 7, 2), executed(ID_A, 7, 1), scheduled(ID_A, 1_000, 7, 0)]
    expect(buildQueue(events, 0, GRACE, decode).map((c) => [c.readyAt, c.status])).toEqual([
      [5_000, 'waiting'],
      [1_000, 'executed'],
    ])
  })

  it('ignores a close that matches nothing, other events, and an empty history', () => {
    expect(buildQueue([], 0, GRACE, decode)).toEqual([])
    const stray: QueueEvent = { eventName: 'Paused', args: { by: SOMEONE }, blockNumber: 2n, logIndex: 0 }
    const queue = buildQueue([executed(ID_B, 1), stray, scheduled(ID_A, 1_000, 3), cancelled(ID_B, 4)], 2_000, GRACE, decode)
    expect(queue.map((c) => [c.id, c.status])).toEqual([[ID_A, 'ready']])
  })
})
