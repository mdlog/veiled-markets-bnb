// Everything the app does on chain, with no React in it: reads through the lens contract (one call per screen) and
// the transactions behind every button. The same code runs in a browser and, for tests, in Node.
import {
  decodeEventLog,
  encodeAbiParameters,
  type Abi,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type WalletClient,
} from 'viem'
import type { ZamaSDK } from '@zama-fhe/sdk'
import {
  ActionError,
  NO_HANDLE,
  type Balances,
  type Batch,
  type BatchState,
  type Feed,
  type Handle,
  type Market,
  type NewMarketInput,
  type OnStep,
  type OrderInput,
  type Outcome,
  type Position,
  type Resolver,
  type Sealed,
} from '@/lib/api/types'
import {
  chainlinkResolverAbi,
  confidentialTokenAbi,
  priceFeedAbi,
  sealedCourtAbi,
  usdcAbi,
  veiledLensAbi,
  veiledMarketsAbi,
} from './generated/abis'
import type { Deployment } from './generated/deployments'
import { toActionError } from './errors'

export interface ChainConfig {
  name: 'bsc-testnet' | 'local'
  chain: Chain
  label: string
  explorer: string
  addresses: Deployment
}

/** A connected wallet: who signs, and the encryption SDK bound to that signer (built on first use: it is heavy). */
export interface Session {
  address: Address
  wallet: WalletClient
  /** A local key signs in the page; a browser wallet signs in its own window. */
  account: Account | Address
  sdk(): Promise<ZamaSDK>
}

const WAD = 10n ** 18n
const STATES: BatchState[] = ['open', 'sealed', 'cleared', 'voided']
const OUTCOMES: Outcome[] = ['open', 'yes', 'no', 'invalid']
/** How many orders one settlement transaction can fill within the encrypted-work limit. */
const SETTLE_CHUNK = 4
const YEAR = 365 * 86_400
const sealed = (handle: Hex): Sealed => ({ handle })

type LensMarket = {
  id: bigint
  market: {
    creator: Address
    resolver: Address
    questionId: Hex
    rulesHash: Hex
    tradingEnds: bigint
    resolveBy: bigint
    createdAt: bigint
    batchSeconds: number
    feeBps: number
    blurBits: number
    outcome: number
    creatorPaid: boolean
    batch: number
    reserveYes: bigint
    reserveNo: bigint
    price: bigint
    maxSets: bigint
    liquidity: bigint
    volume: bigint
    cleared: number
  }
  question: string
  rules: string
  open: LensBatch
  previous: LensBatch
  kind: number
  answered: number
  price: {
    feed: Address
    feedName: string
    decimals: number
    strike: bigint
    resolveTime: bigint
    answer: bigint
    latest: bigint
    latestAt: bigint
  }
  court: {
    opens: bigint
    closes: bigint
    voters: number
    tallySealed: boolean
    refunded: boolean
    reward: bigint
    share: bigint
    yesVotes: number
    noVotes: number
    bond: bigint
    quorum: number
    /** What the count said (0: not counted yet). `answered` above is set only once that is final. */
    counted: number
  }
}
type LensBatch = {
  id: number
  state: number
  orders: number
  openedAt: bigint
  sealedAt: bigint
  clearedAt: bigint
  price: bigint
  totalBuyYes: bigint
  totalBuyNo: bigint
  netSell: bigint
}

function toBatch(b: LensBatch): Batch {
  const state = STATES[b.state] ?? 'open'
  const cleared = state === 'cleared'
  return {
    id: b.id,
    state,
    traders: b.orders,
    openedAt: Number(b.openedAt),
    sealedAt: Number(b.sealedAt),
    clearedAt: Number(b.clearedAt),
    price: cleared ? Number(b.price) / 1e18 : undefined,
    buyYes: cleared ? b.totalBuyYes : undefined,
    buyNo: cleared ? b.totalBuyNo : undefined,
    netSell: cleared ? b.netSell : undefined,
  }
}

function toMarket(v: LensMarket): Market {
  const k = v.market
  let resolver: Resolver
  if (v.kind === 1) {
    const unit = 10 ** v.price.decimals
    resolver = {
      kind: 'chainlink',
      address: k.resolver,
      questionId: k.questionId,
      feed: v.price.feedName || 'Price feed',
      feedAddress: v.price.feed,
      strike: Number(v.price.strike) / unit,
      resolveTime: Number(v.price.resolveTime),
      answer: v.answered !== 0 && v.answered !== 3 ? Number(v.price.answer) / unit : undefined,
    }
  } else {
    const c = v.court
    resolver = {
      kind: 'court',
      address: k.resolver,
      questionId: k.questionId,
      votingOpens: Number(c.opens),
      votingCloses: Number(c.closes),
      bond: c.bond,
      quorum: c.quorum,
      reward: c.reward,
      voters: c.voters,
      // the count as soon as it is opened; the market's outcome follows only once the count is final
      tally: c.counted !== 0 ? { yes: c.yesVotes, no: c.noVotes, invalid: c.voters - c.yesVotes - c.noVotes, refunded: c.refunded } : undefined,
    }
  }
  return {
    id: Number(v.id),
    question: v.question,
    rules: v.rules,
    rulesHash: k.rulesHash,
    creator: k.creator,
    resolver,
    createdAt: Number(k.createdAt),
    tradingEnds: Number(k.tradingEnds),
    resolveBy: Number(k.resolveBy),
    batchSeconds: k.batchSeconds,
    feeBps: k.feeBps,
    blur: 1n << BigInt(k.blurBits),
    liquidity: k.liquidity,
    price: Number(k.price) / 1e18,
    reserveYes: k.reserveYes,
    reserveNo: k.reserveNo,
    outcome: OUTCOMES[k.outcome] ?? 'open',
    openBatch: toBatch(v.open),
    sealedBatch: v.previous.id !== 0 && v.previous.state === 1 ? toBatch(v.previous) : undefined,
    volume: k.volume,
    clearedBatches: k.cleared,
  }
}

export function createCore(cfg: ChainConfig, client: PublicClient) {
  const a = cfg.addresses
  const lens = { address: a.lens, abi: veiledLensAbi } as const
  const markets = { address: a.markets, abi: veiledMarketsAbi } as const
  const token = { address: a.token, abi: confidentialTokenAbi } as const
  const usdc = { address: a.usdc, abi: usdcAbi } as const
  const court = { address: a.court, abi: sealedCourtAbi } as const
  const chainlink = { address: a.chainlinkResolver, abi: chainlinkResolverAbi } as const
  const contractOf = { markets: a.markets, token: a.token, court: a.court } as const

  // ------------------------------------------------------------------------------------------------ reads

  /** The newest markets, finished ones included. */
  async function readMarkets(count = 40): Promise<Market[]> {
    const [, list] = await client.readContract({ ...lens, functionName: 'page', args: [0n, BigInt(count)] })
    return (list as unknown as LensMarket[]).map(toMarket)
  }

  /** Markets still running, however many finished ones came after them (looks back over the newest 2,000). */
  async function readLiveMarkets(max = 60): Promise<Market[]> {
    const [, list] = await client.readContract({ ...lens, functionName: 'live', args: [2000n, BigInt(max)] })
    return (list as unknown as LensMarket[]).map(toMarket)
  }

  async function readMarket(id: number): Promise<Market> {
    const v = await client.readContract({ ...lens, functionName: 'market', args: [BigInt(id)] })
    return toMarket(v as unknown as LensMarket)
  }

  /** Every batch that has been sealed, oldest first. */
  async function readBatches(id: number): Promise<Batch[]> {
    const out: Batch[] = []
    for (let from = 1; ; from += 200) {
      const rows = await client.readContract({ ...lens, functionName: 'batches', args: [BigInt(id), from, 200] })
      for (const row of rows as unknown as LensBatch[]) if (row.state !== 0) out.push(toBatch(row))
      if (rows.length < 200) return out
    }
  }

  async function readPositions(ids: number[], who: Address): Promise<Position[]> {
    if (!ids.length) return []
    const rows = await client.readContract({ ...lens, functionName: 'account', args: [ids.map(BigInt), who] })
    return rows.map((r) => ({
      marketId: Number(r.id),
      yes: sealed(r.yes),
      no: sealed(r.no),
      order:
        r.orderBatch === 0
          ? undefined
          : {
              batch: r.orderBatch,
              batchState: STATES[r.orderBatchState] ?? 'open',
              buyYes: sealed(r.order[0]),
              buyNo: sealed(r.order[1]),
              sellYes: sealed(r.order[2]),
              sellNo: sealed(r.order[3]),
            },
    }))
  }

  async function readBalances(who: Address): Promise<Balances> {
    const w = await client.readContract({ ...lens, functionName: 'wallet', args: [who] })
    return { bnb: w.native, usdc: w.usdc, cusdc: sealed(w.cusdc), operatorApproved: w.marketsMayTakeCusdc }
  }

  async function readFeeds(): Promise<Feed[]> {
    const rows = await client.readContract({ ...lens, functionName: 'feeds', args: [[a.feedBtc, a.feedEth, a.feedBnb]] })
    return rows
      .filter((f) => f.allowed && f.updatedAt !== 0n)
      .map((f) => ({ address: f.feed, name: f.name, price: Number(f.price) / 10 ** f.decimals, updatedAt: Number(f.updatedAt) }))
  }

  async function readVote(market: Market, who: Address) {
    const v = await client.readContract({ ...lens, functionName: 'vote', args: [market.resolver.questionId, who] })
    return { voted: v.voted, claimed: v.claimed, choice: sealed(v.ballot) }
  }

  // ------------------------------------------------------------------------------------------------ sending

  type Call = { address: Address; abi: Abi; functionName: string; args: readonly unknown[] }

  /** Checks the call against the chain first (so a refusal is explained before the wallet opens), then sends it. */
  async function send(s: Session, doing: string, call: Call, onStep?: OnStep): Promise<{ hash: Hex; logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[] }> {
    try {
      await client.simulateContract({ ...call, account: s.address } as never)
      // a third more gas than estimated: the estimate is made a block before the transaction runs
      const gas = ((await client.estimateContractGas({ ...call, account: s.address } as never)) * 4n) / 3n
      onStep?.('wallet', doing)
      const hash = await s.wallet.writeContract({ ...call, account: s.account, chain: cfg.chain, gas } as never)
      onStep?.('pending', hash)
      const receipt = await client.waitForTransactionReceipt({ hash })
      if (receipt.status !== 'success') throw new ActionError(`${doing} was mined but reverted. Nothing changed.`)
      return { hash, logs: receipt.logs as never }
    } catch (e) {
      throw toActionError(e, doing)
    }
  }

  function eventArg<T>(logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[], abi: Abi, name: string, arg: string): T | undefined {
    for (const log of logs) {
      try {
        const ev = decodeEventLog({ abi, data: log.data, topics: log.topics as never }) as unknown as { eventName: string; args: Record<string, unknown> }
        if (ev.eventName === name) return ev.args[arg] as T
      } catch {
        // an event of another contract
      }
    }
    return undefined
  }

  async function ensureUsdcAllowance(s: Session, spender: Address, amount: bigint, what: string, onStep?: OnStep) {
    const allowance = await client.readContract({ ...usdc, functionName: 'allowance', args: [s.address, spender] })
    if (allowance >= amount) return
    await send(s, `Allowing ${what} to take the USDC`, { ...usdc, functionName: 'approve', args: [spender, amount] }, onStep)
  }

  // ------------------------------------------------------------------------------------------------ sealed values

  async function reveal(s: Session, handles: Handle[], contract: keyof typeof contractOf): Promise<Record<Handle, bigint>> {
    const out: Record<Handle, bigint> = {}
    const wanted = [...new Set(handles)].filter((h) => {
      if (h === NO_HANDLE) out[h] = 0n
      return h !== NO_HANDLE
    })
    if (!wanted.length) return out
    try {
      const sdk = await s.sdk()
      const clear = await sdk.decryption.decryptValues(
        wanted.map((encryptedValue) => ({ encryptedValue, contractAddress: contractOf[contract] })),
      )
      for (const h of wanted) out[h] = BigInt((clear as Record<string, bigint | boolean>)[h] ?? 0n)
      return out
    } catch (e) {
      throw toActionError(e, 'Decrypting')
    }
  }

  async function publicValues(s: Session, handles: Hex[]) {
    const sdk = await s.sdk()
    const { clearValues, decryptionProof } = await sdk.decryption.decryptPublicValues(handles)
    return { values: clearValues as Record<string, bigint | boolean>, proof: decryptionProof as Hex }
  }

  // ------------------------------------------------------------------------------------------------ actions

  async function mintTestUsdc(s: Session, amount: bigint, onStep?: OnStep) {
    await send(s, 'Minting test USDC', { ...usdc, functionName: 'mint', args: [s.address, amount] }, onStep)
    onStep?.('done')
  }

  async function shield(s: Session, amount: bigint, onStep?: OnStep) {
    await ensureUsdcAllowance(s, a.token, amount, 'the cUSDC wrapper', onStep)
    await send(s, 'Shielding USDC', { ...token, functionName: 'wrap', args: [s.address, amount] }, onStep)
    onStep?.('done')
  }

  /** Two transactions: ask for the amount back, then finish once the network has decrypted how much really moved. */
  async function unshield(s: Session, amount: bigint, onStep?: OnStep) {
    try {
      const sdk = await s.sdk()
      onStep?.('wallet', 'Unshielding cUSDC')
      await sdk.createWrappedToken(a.token).unshield(amount, {
        skipBalanceCheck: true,
        onUnwrapSubmitted: (hash: Hex) => onStep?.('pending', hash),
        onFinalizing: () => onStep?.('decrypting'),
        onFinalizeSubmitted: (hash: Hex) => onStep?.('pending', hash),
      } as never)
      onStep?.('done')
    } catch (e) {
      throw toActionError(e, 'Unshielding')
    }
  }

  async function approveMarkets(s: Session, onStep?: OnStep) {
    const until = Math.floor(Date.now() / 1000) + YEAR
    await send(s, 'Allowing the markets contract to take cUSDC for your orders', { ...token, functionName: 'setOperator', args: [a.markets, until] }, onStep)
    onStep?.('done')
  }

  async function placeOrder(s: Session, order: OrderInput, onStep?: OnStep): Promise<{ batch: number; txHash: Hex }> {
    const id = BigInt(order.marketId)
    let enc: { encryptedValues: readonly Hex[]; inputProof: Hex }
    let rulesHash: Hex
    try {
      onStep?.('encrypting')
      const [k, sdk] = await Promise.all([client.readContract({ ...markets, functionName: 'getMarket', args: [id] }), s.sdk()])
      rulesHash = k.rulesHash
      enc = (await sdk.encrypt({
        values: [order.buyYes, order.buyNo, order.sellYes, order.sellNo].map((value) => ({ value, type: 'euint64' as const })),
        contractAddress: a.markets,
        userAddress: s.address,
      })) as never
    } catch (e) {
      throw toActionError(e, 'Encrypting the order')
    }
    const v = enc.encryptedValues
    const { hash, logs } = await send(
      s,
      'Sending the sealed order',
      { ...markets, functionName: 'placeOrder', args: [id, rulesHash, v[0], v[1], v[2], v[3], enc.inputProof] },
      onStep,
    )
    const batch = eventArg<number>(logs, veiledMarketsAbi as Abi, 'OrderPlaced', 'batch') ?? 0
    onStep?.('done', String(batch))
    return { batch: Number(batch), txHash: hash }
  }

  async function cancelOrder(s: Session, marketId: number, onStep?: OnStep) {
    await send(s, 'Cancelling the order', { ...markets, functionName: 'cancelOrder', args: [BigInt(marketId)] }, onStep)
    onStep?.('done')
  }

  async function redeem(s: Session, marketId: number, onStep?: OnStep) {
    await send(s, 'Redeeming', { ...markets, functionName: 'redeem', args: [BigInt(marketId), s.address] }, onStep)
    onStep?.('done')
  }

  async function createMarket(s: Session, input: NewMarketInput, onStep?: OnStep): Promise<{ id: number }> {
    const funding = input.liquidity + 6n * (1n << BigInt(input.blurBits))
    await ensureUsdcAllowance(s, a.markets, funding, 'the markets contract', onStep)
    let resolver: Address
    let resolverData: Hex
    if (input.resolver.kind === 'chainlink') {
      resolver = a.chainlinkResolver
      const decimals = await client.readContract({ address: input.resolver.feedAddress, abi: priceFeedAbi, functionName: 'decimals' })
      // strike 0 tells the resolver to take the feed's price at the moment the market is created
      const strike = input.resolver.strike === 'now' ? 0n : BigInt(Math.round(input.resolver.strike * 10 ** decimals))
      resolverData = encodeAbiParameters(
        [{ type: 'address' }, { type: 'int256' }, { type: 'uint64' }],
        [input.resolver.feedAddress, strike, BigInt(input.resolver.resolveTime)],
      )
    } else {
      resolver = a.court
      resolverData = encodeAbiParameters(
        [{ type: 'uint64' }, { type: 'uint64' }],
        [BigInt(input.resolver.votingOpens), BigInt(input.resolver.votingCloses)],
      )
    }
    const { logs } = await send(
      s,
      'Creating the market',
      {
        ...markets,
        functionName: 'createMarket',
        args: [
          {
            question: input.question,
            rules: input.rules,
            resolver,
            resolverData,
            tradingEnds: BigInt(input.tradingEnds),
            resolveBy: BigInt(input.resolveBy),
            batchSeconds: input.batchSeconds,
            feeBps: input.feeBps,
            liquidity: input.liquidity,
            blurBits: input.blurBits,
            openingPrice: (BigInt(Math.round(input.openingPrice * 1e6)) * WAD) / 1_000_000n,
          },
        ],
      },
      onStep,
    )
    const id = eventArg<bigint>(logs, veiledMarketsAbi as Abi, 'MarketCreated', 'id')
    onStep?.('done')
    return { id: Number(id ?? (await client.readContract({ ...markets, functionName: 'marketCount' }))) }
  }

  async function grantView(s: Session, marketId: number, viewer: Address, onStep?: OnStep) {
    await send(s, 'Sharing your shares', { ...markets, functionName: 'grantView', args: [BigInt(marketId), viewer] }, onStep)
    onStep?.('done')
  }

  async function readShared(s: Session, marketId: number, owner: Address): Promise<{ yes: bigint; no: bigint }> {
    const [yes, no] = await client.readContract({ ...markets, functionName: 'positionOf', args: [BigInt(marketId), owner] })
    if (yes === NO_HANDLE && no === NO_HANDLE) throw new ActionError('That wallet holds no shares in this market.')
    try {
      const clear = await reveal(s, [yes, no], 'markets')
      return { yes: clear[yes] ?? 0n, no: clear[no] ?? 0n }
    } catch (e) {
      throw new ActionError('These shares have not been shared with this wallet, or they changed since they were shared.', e)
    }
  }

  async function vote(s: Session, market: Market, choice: 'yes' | 'no' | 'invalid', onStep?: OnStep) {
    if (market.resolver.kind !== 'court') throw new ActionError('Nobody votes on this market: a price feed answers it.')
    await ensureUsdcAllowance(s, a.court, market.resolver.bond, 'the court', onStep)
    let enc: { encryptedValues: readonly Hex[]; inputProof: Hex }
    try {
      onStep?.('encrypting')
      const sdk = await s.sdk()
      enc = (await sdk.encrypt({
        values: [{ value: choice === 'yes' ? 1n : choice === 'no' ? 2n : 3n, type: 'euint8' as const }],
        contractAddress: a.court,
        userAddress: s.address,
      })) as never
    } catch (e) {
      throw toActionError(e, 'Encrypting the ballot')
    }
    await send(s, 'Sending the sealed ballot', { ...court, functionName: 'vote', args: [market.resolver.questionId, enc.encryptedValues[0], enc.inputProof] }, onStep)
    onStep?.('done')
  }

  async function claimVote(s: Session, market: Market, onStep?: OnStep) {
    await send(s, 'Claiming', { ...court, functionName: 'claim', args: [market.resolver.questionId, s.address] }, onStep)
    onStep?.('done')
  }

  // ---- the steps anyone may run; the keeper normally does ---------------------------------------------------------

  async function sealBatch(s: Session, marketId: number, onStep?: OnStep) {
    await send(s, 'Sealing the batch', { ...markets, functionName: 'sealBatch', args: [BigInt(marketId)] }, onStep)
    onStep?.('done')
  }

  async function clearBatch(s: Session, marketId: number, onStep?: OnStep) {
    const id = BigInt(marketId)
    const k = await client.readContract({ ...markets, functionName: 'getMarket', args: [id] })
    if (k.batch < 2) throw new ActionError('There is no sealed batch waiting to be cleared.')
    const b = await client.readContract({ ...markets, functionName: 'getBatch', args: [id, k.batch - 1] })
    if (b.state !== 1) throw new ActionError('There is no sealed batch waiting to be cleared.')
    let opened: Awaited<ReturnType<typeof publicValues>>
    try {
      onStep?.('decrypting')
      opened = await publicValues(s, [...b.reveal])
    } catch (e) {
      throw toActionError(e, 'Fetching the decrypted totals')
    }
    const at = (i: number) => opened.values[b.reveal[i] as string]
    await send(
      s,
      'Clearing the batch',
      { ...markets, functionName: 'clearBatch', args: [id, BigInt(at(0) as bigint), BigInt(at(1) as bigint), BigInt(at(2) as bigint), Boolean(at(3)), opened.proof] },
      onStep,
    )
    onStep?.('done')
  }

  /** Fills this wallet's order, and up to three more of the same batch while it is at it. */
  async function settleOrders(s: Session, marketId: number, onStep?: OnStep) {
    const id = BigInt(marketId)
    const mine = await client.readContract({ ...markets, functionName: 'orderOf', args: [id, s.address] })
    const k = await client.readContract({ ...markets, functionName: 'getMarket', args: [id] })
    const batch = mine.batch !== 0 ? mine.batch : k.batch - 1
    if (batch < 1) throw new ActionError('There is nothing to fill yet.')
    const traders = await client.readContract({ ...markets, functionName: 'tradersOf', args: [id, batch] })
    const pending: Address[] = mine.batch !== 0 ? [s.address] : []
    for (const t of new Set(traders)) {
      if (pending.length >= SETTLE_CHUNK) break
      if (t.toLowerCase() === s.address.toLowerCase()) continue
      const o = await client.readContract({ ...markets, functionName: 'orderOf', args: [id, t] })
      if (o.batch === batch) pending.push(t)
    }
    if (!pending.length) throw new ActionError('Every order of that batch has been filled already.')
    await send(s, 'Filling orders', { ...markets, functionName: 'settle', args: [id, pending] }, onStep)
    onStep?.('done')
  }

  /**
   * Moves a market whose time has come as far as it can go: submits the price round or opens the court's count, then
   * has the market take the answer. A court's count is not the answer at once: it can be disputed for a while, and a
   * disputed count waits for its second vote. Until it is final this throws, saying what the market is waiting for.
   */
  async function resolve(s: Session, marketId: number, onStep?: OnStep) {
    const id = BigInt(marketId)
    const k = await client.readContract({ ...markets, functionName: 'getMarket', args: [id] })
    const now = Number((await client.getBlock()).timestamp)
    const answered = async () => (await client.readContract({ ...chainlink, address: k.resolver, functionName: 'resultOf', args: [k.questionId] }))[0]
    let waiting = 'The answer is not in yet.'
    if (!(await answered())) {
      if (k.resolver.toLowerCase() === a.chainlinkResolver.toLowerCase()) await settlePrice(s, k.questionId, now, onStep)
      else if (k.resolver.toLowerCase() === a.court.toLowerCase()) {
        await countVotes(s, k.questionId, now, onStep)
        // questions(id): … outcome [3] … countedAt [13] … child, the second vote of a disputed count [16]
        const q = await client.readContract({ ...court, functionName: 'questions', args: [k.questionId] })
        if (q[3] !== 0 && BigInt(q[16]) !== 0n) waiting = 'The votes are counted, and the count was disputed. A second vote has the last word.'
        else if (q[3] !== 0) {
          const until = Number(q[13]) + Number(await client.readContract({ ...court, functionName: 'disputeWindow' }))
          waiting = `The votes are counted. The count can be disputed until ${new Date(until * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC, and the market resolves after that.`
        }
      }
    }
    if (await answered()) await send(s, 'Resolving the market', { ...markets, functionName: 'resolve', args: [id] }, onStep)
    else if (now > Number(k.resolveBy)) await send(s, 'Cancelling the unresolved market', { ...markets, functionName: 'cancelUnresolved', args: [id] }, onStep)
    else throw new ActionError(waiting)
    onStep?.('done')
  }

  /** Finds the feed round that was the latest at the question's time; the contract checks it. */
  async function settlePrice(s: Session, question: Hex, now: number, onStep?: OnStep) {
    const [feedAddress, , resolveTime] = await client.readContract({ ...chainlink, functionName: 'questions', args: [question] })
    if (now <= Number(resolveTime)) throw new ActionError('The price is read at the resolve time, which has not come yet.')
    const feed = { address: feedAddress, abi: priceFeedAbi } as const
    let [round, , , updatedAt] = await client.readContract({ ...feed, functionName: 'latestRoundData' })
    if (Number(updatedAt) <= Number(resolveTime)) throw new ActionError('The feed has not reported since the resolve time. Try again after its next update.')
    for (let i = 0; i < 400; i++) {
      const before = await client.readContract({ ...feed, functionName: 'getRoundData', args: [round - 1n] }).catch(() => undefined)
      if (!before || before[3] === 0n) break
      round -= 1n
      if (Number(before[3]) <= Number(resolveTime)) {
        await send(s, 'Submitting the price round', { ...chainlink, functionName: 'settle', args: [question, round] }, onStep)
        return
      }
    }
    throw new ActionError('Could not find the feed round for the resolve time.')
  }

  async function countVotes(s: Session, question: Hex, now: number, onStep?: OnStep) {
    let q = await client.readContract({ ...court, functionName: 'questions', args: [question] })
    if (now < Number(q[1])) throw new ActionError('Voting is still open.')
    if (!q[4]) {
      await send(s, 'Closing the vote', { ...court, functionName: 'sealTally', args: [question] }, onStep)
      q = await client.readContract({ ...court, functionName: 'questions', args: [question] })
    }
    if (q[3] !== 0) return
    const [yes, no] = await client.readContract({ ...court, functionName: 'tallyHandles', args: [question] })
    onStep?.('decrypting')
    const opened = await publicValues(s, [yes, no]).catch((e) => {
      throw toActionError(e, 'Fetching the decrypted count')
    })
    await send(s, 'Publishing the count', { ...court, functionName: 'finalize', args: [question, Number(opened.values[yes]), Number(opened.values[no]), opened.proof] }, onStep)
  }

  return {
    config: cfg,
    readMarkets,
    readLiveMarkets,
    readMarket,
    readBatches,
    readPositions,
    readBalances,
    readFeeds,
    readVote,
    reveal,
    mintTestUsdc,
    shield,
    unshield,
    approveMarkets,
    placeOrder,
    cancelOrder,
    redeem,
    createMarket,
    grantView,
    readShared,
    vote,
    claimVote,
    sealBatch,
    clearBatch,
    settleOrders,
    resolve,
  }
}

export type Core = ReturnType<typeof createCore>
