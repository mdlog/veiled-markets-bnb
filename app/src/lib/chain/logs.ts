// Reading a contract's events without an indexer. Public RPC nodes refuse a query over too many blocks, so the range
// is cut into pieces that shrink when a node says no, and each reader remembers how far it got: the next read only
// asks for the blocks that are new.
import type { Abi, Address, PublicClient } from 'viem'

export interface EventLog {
  eventName: string
  args: Record<string, unknown>
  blockNumber: bigint
  logIndex: number
  transactionHash: `0x${string}`
}

const FIRST_CUT = 45_000n
const SMALLEST = 400n

export function createLogReader(client: PublicClient, opts: { address: Address; abi: Abi; eventName?: string; args?: Record<string, unknown>; fromBlock: bigint }) {
  let next = opts.fromBlock
  const logs: EventLog[] = []
  let running: Promise<EventLog[]> | undefined

  async function run(): Promise<EventLog[]> {
    // the client caches the head for a few seconds; a reader that just saw a transaction mined must not read an older one
    const head = await client.getBlockNumber({ cacheTime: 0 })
    let span = head >= next ? head - next + 1n : 1n
    while (next <= head) {
      const to = next + span - 1n > head ? head : next + span - 1n
      try {
        const found = await client.getContractEvents({
          address: opts.address,
          abi: opts.abi,
          eventName: opts.eventName,
          args: opts.args,
          fromBlock: next,
          toBlock: to,
        } as never)
        for (const l of found as unknown as EventLog[]) {
          logs.push({ eventName: l.eventName, args: l.args, blockNumber: l.blockNumber, logIndex: l.logIndex, transactionHash: l.transactionHash })
        }
        next = to + 1n
      } catch (e) {
        // too many blocks (or too many results) for this node: ask for less
        if (span <= SMALLEST) throw e
        span = span > FIRST_CUT ? FIRST_CUT : span / 5n < SMALLEST ? SMALLEST : span / 5n
      }
    }
    return [...logs]
  }

  return {
    /** Every matching event from the first block to the head, oldest first. Calls made while one runs share it. */
    read: (): Promise<EventLog[]> => (running ??= run().finally(() => (running = undefined))),
  }
}
