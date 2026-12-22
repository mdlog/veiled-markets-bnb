// Everything the app does on chain, with no React in it: reads through the lens contract (one call per screen) and
// the transactions behind every button. The same code runs in a browser and, for tests, in Node.
import {
  decodeEventLog,
  encodeAbiParameters,
  keccak256,
  toHex,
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
  POT_LIMITS,
  type Balances,
  type Batch,
  type BatchState,
  type BoardEntry,
  type CourtTally,
  type Feed,
  type ForecastInput,
  type Handle,
  type Market,
  type MyVote,
  type NewMarketInput,
  type NewPotInput,
  type OnStep,
  type OrderInput,
  type Outcome,
  type Position,
  type Pot,
  type PotItem,
  type Resolver,
  type Sealed,
  type SealedContract,
  type SecondVote,
  type VoteRound,
} from '@/lib/api/types'
import { reasonsStore } from '@/lib/reasons'
import {
  chainlinkResolverAbi,
  confidentialTokenAbi,
  evidencePotsAbi,
  priceFeedAbi,
  sealedCourtAbi,
  usdcAbi,
  veiledLensAbi,
  veiledMarketsAbi,
} from './generated/abis'
import type { Deployment } from './generated/deployments'
import { toActionError } from './errors'
import { createGovernance } from './governance'
import type { ScheduledCall } from '@/lib/api/types'
import { createLogReader } from './logs'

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
  court: LensCourt
  /** A disputed question's second vote (all zeros when there is none). */
  second: LensCourt
}
type LensCourt = {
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
  disputeUntil: bigint
  disputeBond: bigint
  disputer: Address
  secondVote: Hex
}
/** The court's own record of a question, for what the lens leaves out. */
type CourtRecord = {
  closes: bigint
  outcome: number
  tallySealed: boolean
  countedAt: bigint
  child: Hex
  disputeBondTo: number
  sealedAt: bigint
}
/** What a market's view needs besides the lens: the contract-wide pause, the court's window and its own records. */
type Context = { paused: boolean; disputeWindow: number; records: Map<string, CourtRecord> }
const ZERO_ADDRESS = `0x${'00'.repeat(20)}`
const isZero = (hex: Hex) => BigInt(hex) === 0n
const BOND_STATE = ['held', 'owed', 'returned', 'forfeited', 'forfeited'] as const

/** A count as the screens show it. A refund with no YES and no NO means the counts were never opened. */
function tallyOf(c: LensCourt): CourtTally | undefined {
  if (c.counted === 0) return undefined
  if (c.refunded && c.yesVotes === 0 && c.noVotes === 0) {
    return { yes: 0, no: 0, invalid: 0, refunded: true, refundReason: c.voters < c.quorum ? 'quorum' : 'stale' }
  }
  const tally: CourtTally = { yes: c.yesVotes, no: c.noVotes, invalid: c.voters - c.yesVotes - c.noVotes, refunded: c.refunded }
  if (c.refunded) tally.refundReason = 'tie'
  return tally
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

function toMarket(v: LensMarket, ctx: Context): Market {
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
    const own = ctx.records.get(k.questionId.toLowerCase())
    const asked = (q: LensCourt, record: CourtRecord | undefined) => (q.tallySealed && q.counted === 0 && record ? Number(record.sealedAt) : undefined)
    let second: SecondVote | undefined
    if (!isZero(c.secondVote)) {
      const d = v.second
      second = {
        questionId: c.secondVote,
        votingOpens: Number(d.opens),
        votingCloses: Number(d.closes),
        bond: d.bond,
        reward: d.reward,
        voters: d.voters,
        tally: tallyOf(d),
        countAskedAt: asked(d, ctx.records.get(c.secondVote.toLowerCase())),
        share: d.share > 0n ? d.share : undefined,
      }
    }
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
      // the count as soon as it is opened; the market's outcome follows only once the court has said its last word
      tally: tallyOf(c),
      countAskedAt: asked(c, own),
      share: c.share > 0n ? c.share : undefined,
      disputeWindow: ctx.disputeWindow,
      disputeUntil: c.disputeUntil !== 0n ? Number(c.disputeUntil) : undefined,
      disputeBond: c.disputeBond,
      disputer: c.disputer.toLowerCase() === ZERO_ADDRESS ? undefined : c.disputer,
      disputeBondState: second ? (BOND_STATE[own?.disputeBondTo ?? 0] ?? 'held') : undefined,
      second,
      final: v.answered === 1 ? 'yes' : v.answered === 2 ? 'no' : v.answered === 3 ? 'invalid' : undefined,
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
    blurBits: k.blurBits,
    liquidity: k.liquidity,
    price: Number(k.price) / 1e18,
    reserveYes: k.reserveYes,
    reserveNo: k.reserveNo,
    outcome: OUTCOMES[k.outcome] ?? 'open',
    openBatch: toBatch(v.open),
    sealedBatch: v.previous.id !== 0 && v.previous.state === 1 ? toBatch(v.previous) : undefined,
    volume: k.volume,
    clearedBatches: k.cleared,
    creatorPaid: k.creatorPaid,
    paused: ctx.paused,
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
  const pots = { address: a.pots, abi: evidencePotsAbi } as const
  const contractOf: Record<SealedContract, Address> = { markets: a.markets, token: a.token, court: a.court, pots: a.pots }

  // ------------------------------------------------------------------------------------------------ reads

  // The court's record of a question, read by field name so that a change in the struct's order cannot shift it.
  const questionFields = ((sealedCourtAbi as Abi).find((x) => x.type === 'function' && x.name === 'questions') as { outputs: readonly { name: string }[] }).outputs.map((o) => o.name)
  async function readQuestion(id: Hex): Promise<CourtRecord> {
    const row = (await client.readContract({ ...court, functionName: 'questions', args: [id] })) as readonly unknown[]
    const out: Record<string, unknown> = {}
    questionFields.forEach((name, i) => (out[name] = row[i]))
    return out as CourtRecord
  }

  /** How long a count can be disputed: fixed when the court was deployed, so it is read once. */
  let windowRead: Promise<number> | undefined
  const disputeWindow = () =>
    (windowRead ??= client.readContract({ ...court, functionName: 'disputeWindow' }).then(Number, (e) => {
      windowRead = undefined
      throw e
    }))

  /**
   * Lens views as markets. The lens leaves out three things a screen needs: the contract-wide pause, when a count was
   * asked for (to know when it can be given up) and where a dispute bond ended up. They are read here, the court's
   * records only for the questions that are in one of those two states.
   */
  async function toMarkets(list: readonly LensMarket[]): Promise<Market[]> {
    const need = new Set<Hex>()
    for (const v of list) {
      if (v.kind !== 2) continue
      const c = v.court
      const disputed = !isZero(c.secondVote)
      if (disputed || (c.tallySealed && c.counted === 0)) need.add(v.market.questionId)
      if (disputed && v.second.tallySealed && v.second.counted === 0) need.add(c.secondVote)
    }
    const [paused, window, records] = await Promise.all([
      client.readContract({ ...markets, functionName: 'paused' }),
      disputeWindow(),
      Promise.all([...need].map(async (id) => [id.toLowerCase(), await readQuestion(id)] as const)),
    ])
    const ctx: Context = { paused, disputeWindow: window, records: new Map(records) }
    return list.map((v) => toMarket(v, ctx))
  }

  /** The newest markets, finished ones included. */
  async function readMarkets(count = 40): Promise<Market[]> {
    const [, list] = await client.readContract({ ...lens, functionName: 'page', args: [0n, BigInt(count)] })
    return toMarkets(list as unknown as LensMarket[])
  }

  /** Markets still running, however many finished ones came after them (looks back over the newest 2,000). */
  async function readLiveMarkets(max = 60): Promise<Market[]> {
    const [, list] = await client.readContract({ ...lens, functionName: 'live', args: [2000n, BigInt(max)] })
    return toMarkets(list as unknown as LensMarket[])
  }

  async function readMarket(id: number): Promise<Market> {
    const v = await client.readContract({ ...lens, functionName: 'market', args: [BigInt(id)] })
    return (await toMarkets([v as unknown as LensMarket]))[0]!
  }

  /** The chain's own clock: the time of its latest block. */
  async function readClock(): Promise<number> {
    return Number((await client.getBlock()).timestamp)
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
    return { bnb: w.native, usdc: w.usdc, cusdc: sealed(w.cusdc), operatorApproved: w.marketsMayTakeCusdc, owed: sealed(w.owed) }
  }

  async function readFeeds(): Promise<Feed[]> {
    const rows = await client.readContract({ ...lens, functionName: 'feeds', args: [[a.feedBtc, a.feedEth, a.feedBnb]] })
    return rows
      .filter((f) => f.allowed && f.updatedAt !== 0n)
      .map((f) => ({ address: f.feed, name: f.name, price: Number(f.price) / 10 ** f.decimals, updatedAt: Number(f.updatedAt) }))
  }

  /** A wallet's part in a court question: its ballot and claim in the first vote, and in the second if there is one. */
  async function readVote(market: Market, who: Address): Promise<MyVote & { second?: MyVote }> {
    const r = market.resolver
    const one = async (id: Hex): Promise<MyVote> => {
      const [v, given] = await Promise.all([
        client.readContract({ ...lens, functionName: 'vote', args: [id, who] }),
        client.readContract({ ...court, functionName: 'rewardFrom', args: [id, who] }),
      ])
      return { voted: v.voted, claimed: v.claimed, choice: sealed(v.ballot), rewardGiven: given }
    }
    const [first, second] = await Promise.all([one(r.questionId), r.kind === 'court' && r.second ? one(r.second.questionId) : undefined])
    return second ? { ...first, second } : first
  }

  /** The same for every court market of a list, by market id. */
  async function readVotes(list: Market[], who: Address): Promise<Record<number, MyVote & { second?: MyVote }>> {
    const courts = list.filter((m) => m.resolver.kind === 'court')
    const votes = await Promise.all(courts.map((m) => readVote(m, who)))
    return Object.fromEntries(courts.map((m, i) => [m.id, votes[i]!]))
  }

  // ---- evidence pots ----

  type RawPot = Awaited<ReturnType<typeof rawPot>>
  const rawPot = (id: bigint) => client.readContract({ ...pots, functionName: 'getPot', args: [id] })

  function toPot(id: bigint, p: RawPot, fundedByMe: bigint): Pot {
    const opening = !isZero(p.pendingSum)
    const outcome = OUTCOMES[p.outcome] ?? 'open'
    const askedAt = Number(p.scoresSealedAt) || undefined
    const scoredAt = Number(p.scoredAt) || undefined
    // The contract keeps no word for "settled without scores". A pot that took an INVALID outcome, or that fewer
    // than three forecasts joined, is one by rule; one with no credits at all that was settled a day or more after
    // its sums were asked for was returned as stale.
    const returned: Pot['returned'] = !p.scored
      ? undefined
      : outcome === 'invalid'
        ? 'invalid'
        : p.items < POT_LIMITS.minCrowd
          ? 'few'
          : p.pos === 0n && p.neg === 0n && askedAt !== undefined && scoredAt !== undefined && scoredAt >= askedAt + POT_LIMITS.staleAfterSeconds
            ? 'stale'
            : undefined
    return {
      id: Number(id),
      marketId: Number(p.market),
      opener: p.opener,
      stake: p.stake,
      fee: p.fee,
      cutoff: Number(p.cutoff),
      epochSeconds: p.epoch,
      prior: p.prior / 10_000,
      subsidy: p.subsidy,
      items: p.items,
      crowd: p.forecastItems > 0 ? { mean: p.forecast / 10_000, items: p.forecastItems, ...(opening ? {} : { asOf: Number(p.openedAt) }) } : undefined,
      opening,
      unopened: p.items - p.opened,
      nextOpeningAt: Number(p.openedAt) + p.epoch,
      outcome,
      scoring: p.scoresSealed && !p.scored,
      scoresAskedAt: askedAt,
      scored: p.scored,
      scoredAt,
      gains: p.scored ? p.gains : undefined,
      returned,
      fundedByMe,
    }
  }

  async function readPot(id: bigint, who?: Address): Promise<Pot> {
    const [p, mine] = await Promise.all([rawPot(id), who ? client.readContract({ ...pots, functionName: 'fundedBy', args: [id, who] }) : 0n])
    return toPot(id, p, mine)
  }

  /** A market's pots, oldest first. `who`: the wallet whose own funding is read along. */
  async function readPots(marketId: number, who?: Address): Promise<Pot[]> {
    const ids = await client.readContract({ ...pots, functionName: 'potsOf', args: [BigInt(marketId)] })
    return Promise.all(ids.map((id) => readPot(id, who)))
  }

  const ITEM_PAGE = 100
  /** Every item of a pot, oldest first (the newest 2,000 at most). */
  async function readPotItems(potId: number): Promise<PotItem[]> {
    const out: PotItem[] = []
    for (let from = 0; from < 2000; from += ITEM_PAGE) {
      const rows = await client.readContract({ ...pots, functionName: 'getItems', args: [BigInt(potId), from, ITEM_PAGE] })
      rows.forEach((r, i) => {
        const reasonsHash = isZero(r.reasonsHash) ? undefined : r.reasonsHash
        out.push({
          potId,
          index: from + i,
          sender: r.sender,
          sentAt: Number(r.committedAt),
          reasonsHash,
          reasonsPublished: r.reasonsPublished,
          forecastOpened: r.published,
          claimed: r.claimed,
          forecast: sealed(r.forecast),
          paid: sealed(r.paid),
          reasonsHere: reasonsStore.get(reasonsHash),
        })
      })
      if (rows.length < ITEM_PAGE) break
    }
    return out
  }

  // Published reasons live in events only: the contract checks the text against its hash and does not store it.
  const reasonsLog = createLogReader(client, { address: a.pots, abi: evidencePotsAbi as Abi, eventName: 'ReasonsPublished', fromBlock: BigInt(a.block) })
  /** Forecasts their senders opened, as read here once: handle -> basis points. */
  const openedForecasts = new Map<string, number>()

  /**
   * What a pot's items show in public: reasons published after the cutoff and forecasts their senders opened. An
   * opened forecast is still a ciphertext that anyone may decrypt, so reading it needs the encryption SDK, which this
   * app builds per wallet: without a session the entry says the forecast is open but carries no number.
   */
  async function readPotBoard(potId: number, s?: Session): Promise<BoardEntry[]> {
    const items = (await readPotItems(potId)).filter((it) => it.reasonsPublished || it.forecastOpened)
    if (!items.length) return []
    const texts = new Map<number, string>()
    if (items.some((it) => it.reasonsPublished)) {
      for (const log of await reasonsLog.read()) {
        if (Number(log.args.potId) === potId) texts.set(Number(log.args.index), String(log.args.text))
      }
    }
    const unread = items.filter((it) => it.forecastOpened && !openedForecasts.has(it.forecast.handle)).map((it) => it.forecast.handle)
    if (s && unread.length) {
      try {
        const { values } = await publicValues(s, unread)
        for (const h of unread) if (values[h] !== undefined) openedForecasts.set(h, Number(values[h]))
      } catch {
        // the numbers stay unread this time; the entries still say that they are open
      }
    }
    return items.map((it) => {
      const bps = openedForecasts.get(it.forecast.handle)
      return {
        potId,
        index: it.index,
        sender: it.sender,
        sentAt: it.sentAt,
        reasons: it.reasonsPublished ? texts.get(it.index) : undefined,
        forecast: bps === undefined ? undefined : bps / 10_000,
        forecastOpened: it.forecastOpened,
      }
    })
  }

  /** A wallet's own items in the newest pots, newest first. There is no index by sender, so the pots are read through. */
  async function readMyForecasts(who: Address, lookback = 40): Promise<{ pot: Pot; item: PotItem }[]> {
    const count = await client.readContract({ ...pots, functionName: 'potCount' })
    const ids: bigint[] = []
    for (let id = count; id >= 1n && ids.length < lookback; id--) ids.push(id)
    const found = await Promise.all(
      ids.map(async (id) => {
        const pot = await readPot(id, who)
        if (pot.items === 0) return []
        const mine = (await readPotItems(pot.id)).filter((it) => it.sender.toLowerCase() === who.toLowerCase())
        return mine.reverse().map((item) => ({ pot, item }))
      }),
    )
    return found.flat()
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

  async function reveal(s: Session, handles: Handle[], contract: SealedContract): Promise<Record<Handle, bigint>> {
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

  /** The question id and bond of one vote of a court market. */
  function voteOf(market: Market, round: VoteRound = 'first'): { id: Hex; bond: bigint } {
    const r = market.resolver
    if (r.kind !== 'court') throw new ActionError('Nobody votes on this market: a price feed answers it.')
    if (round === 'first') return { id: r.questionId, bond: r.bond }
    if (!r.second) throw new ActionError('This count has not been disputed, so there is no second vote.')
    return { id: r.second.questionId, bond: r.second.bond }
  }

  async function vote(s: Session, market: Market, choice: 'yes' | 'no' | 'invalid', onStep?: OnStep, round: VoteRound = 'first') {
    const q = voteOf(market, round)
    await ensureUsdcAllowance(s, a.court, q.bond, 'the court', onStep)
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
    await send(s, 'Sending the sealed ballot', { ...court, functionName: 'vote', args: [q.id, enc.encryptedValues[0], enc.inputProof] }, onStep)
    onStep?.('done')
  }

  async function claimVote(s: Session, market: Market, onStep?: OnStep, round: VoteRound = 'first') {
    await send(s, 'Claiming', { ...court, functionName: 'claim', args: [voteOf(market, round).id, s.address] }, onStep)
    onStep?.('done')
  }

  /** Posts the dispute bond and opens the second vote. The bond is read from the chain at this moment. */
  async function disputeCount(s: Session, market: Market, onStep?: OnStep) {
    const { id } = voteOf(market)
    const bond = await client.readContract({ ...court, functionName: 'disputeBondOf', args: [id] })
    await ensureUsdcAllowance(s, a.court, bond, 'the court', onStep)
    await send(s, 'Disputing the count', { ...court, functionName: 'dispute', args: [id] }, onStep)
    onStep?.('done')
  }

  async function reclaimDispute(s: Session, market: Market, onStep?: OnStep) {
    await send(s, 'Returning the dispute bond', { ...court, functionName: 'reclaimDispute', args: [voteOf(market).id] }, onStep)
    onStep?.('done')
  }

  async function addCourtReward(s: Session, market: Market, amount: bigint, onStep?: OnStep, round: VoteRound = 'first') {
    await ensureUsdcAllowance(s, a.court, amount, 'the court', onStep)
    await send(s, 'Adding to the reward', { ...court, functionName: 'addReward', args: [voteOf(market, round).id, amount] }, onStep)
    onStep?.('done')
  }

  async function reclaimCourtReward(s: Session, market: Market, onStep?: OnStep, round: VoteRound = 'first') {
    await send(s, 'Taking the reward back', { ...court, functionName: 'reclaimReward', args: [voteOf(market, round).id] }, onStep)
    onStep?.('done')
  }

  // ---- evidence pots ----

  async function openPot(s: Session, input: NewPotInput, onStep?: OnStep): Promise<{ id: number }> {
    await ensureUsdcAllowance(s, a.pots, input.subsidy, 'the evidence pots', onStep)
    const { logs } = await send(
      s,
      'Opening the pot',
      { ...pots, functionName: 'open', args: [BigInt(input.marketId), input.stake, input.fee, BigInt(input.cutoff), input.epochSeconds, Math.round(input.prior * 10_000), input.subsidy] },
      onStep,
    )
    const id = eventArg<bigint>(logs, evidencePotsAbi as Abi, 'PotOpened', 'potId')
    onStep?.('done')
    return { id: Number(id ?? (await client.readContract({ ...pots, functionName: 'potCount' }))) }
  }

  async function fundPot(s: Session, potId: number, amount: bigint, onStep?: OnStep) {
    await ensureUsdcAllowance(s, a.pots, amount, 'the evidence pots', onStep)
    await send(s, 'Adding to the subsidy', { ...pots, functionName: 'fund', args: [BigInt(potId), amount] }, onStep)
    onStep?.('done')
  }

  /**
   * Sends a sealed forecast: the probability of YES in basis points, encrypted for the pots contract. With reasons,
   * their hash goes on chain and the text is kept in this browser (before the transaction is sent, so it cannot be
   * lost between the two).
   */
  async function sendForecast(s: Session, input: ForecastInput, onStep?: OnStep): Promise<{ index: number }> {
    const bps = Math.round(input.percent * 100)
    if (!(bps >= 0 && bps <= 10_000)) throw new ActionError('A forecast is a probability between 0% and 100%.')
    let reasonsHash: Hex = NO_HANDLE
    if (input.reasons) {
      const bytes = toHex(input.reasons)
      if ((bytes.length - 2) / 2 > POT_LIMITS.maxReasonsBytes) throw new ActionError('The reasons are too long: at most 8,000 bytes fit in the transaction that publishes them.')
      reasonsHash = keccak256(bytes)
      reasonsStore.set(reasonsHash, input.reasons)
    }
    const id = BigInt(input.potId)
    const p = await rawPot(id)
    await ensureUsdcAllowance(s, a.pots, p.stake + p.fee, 'the evidence pots', onStep)
    let enc: { encryptedValues: readonly Hex[]; inputProof: Hex }
    try {
      onStep?.('encrypting')
      const sdk = await s.sdk()
      enc = (await sdk.encrypt({ values: [{ value: BigInt(bps), type: 'euint32' as const }], contractAddress: a.pots, userAddress: s.address })) as never
    } catch (e) {
      throw toActionError(e, 'Encrypting the forecast')
    }
    const { logs } = await send(s, 'Sending the sealed forecast', { ...pots, functionName: 'commit', args: [id, enc.encryptedValues[0], enc.inputProof, reasonsHash] }, onStep)
    const index = eventArg<number>(logs, evidencePotsAbi as Abi, 'Committed', 'index')
    onStep?.('done')
    return { index: Number(index ?? p.items) }
  }

  async function publishReasons(s: Session, potId: number, index: number, text: string, onStep?: OnStep) {
    await send(s, 'Publishing the reasons', { ...pots, functionName: 'publishReasons', args: [BigInt(potId), index, text] }, onStep)
    onStep?.('done')
  }

  async function openMyForecast(s: Session, potId: number, index: number, onStep?: OnStep) {
    await send(s, 'Opening your forecast', { ...pots, functionName: 'publishForecast', args: [BigInt(potId), index] }, onStep)
    onStep?.('done')
  }

  async function claimForecast(s: Session, potId: number, index: number, onStep?: OnStep) {
    await send(s, 'Claiming', { ...pots, functionName: 'claim', args: [BigInt(potId), index] }, onStep)
    onStep?.('done')
  }

  async function refundPot(s: Session, potId: number, onStep?: OnStep) {
    await send(s, 'Returning the unspent subsidy', { ...pots, functionName: 'refund', args: [BigInt(potId), s.address] }, onStep)
    onStep?.('done')
  }

  /** Opens a pot's crowd forecast: asks for the sum of all forecasts to be decrypted (if no sum is waiting), then posts it. */
  async function openCrowdForecast(s: Session, potId: number, onStep?: OnStep) {
    const id = BigInt(potId)
    let p = await rawPot(id)
    if (isZero(p.pendingSum)) {
      await send(s, 'Asking for the sum of the forecasts', { ...pots, functionName: 'sealForecast', args: [id] }, onStep)
      p = await rawPot(id)
    }
    let opened: Awaited<ReturnType<typeof publicValues>>
    try {
      onStep?.('decrypting')
      opened = await publicValues(s, [p.pendingSum])
    } catch (e) {
      throw toActionError(e, 'Fetching the decrypted sum')
    }
    await send(s, 'Posting the crowd forecast', { ...pots, functionName: 'postForecast', args: [id, BigInt(opened.values[p.pendingSum] as bigint), opened.proof] }, onStep)
    onStep?.('done')
  }

  /**
   * Takes the market's outcome for a pot, then fixes the payment rule from the two opened sums. A pot of an INVALID
   * market, or one that fewer than three forecasts joined, is settled by the first call alone: nothing is opened.
   */
  async function scorePot(s: Session, potId: number, onStep?: OnStep) {
    const id = BigInt(potId)
    let p = await rawPot(id)
    if (p.scored) throw new ActionError('This pot is already scored.')
    if (!p.scoresSealed) {
      await send(s, 'Taking the market’s outcome', { ...pots, functionName: 'sealScores', args: [id] }, onStep)
      p = await rawPot(id)
      if (p.scored) return void onStep?.('done')
    }
    const [up, all] = await client.readContract({ ...pots, functionName: 'scoreHandles', args: [id] })
    let opened: Awaited<ReturnType<typeof publicValues>>
    try {
      onStep?.('decrypting')
      opened = await publicValues(s, [up, all])
    } catch (e) {
      throw toActionError(e, 'Fetching the decrypted sums')
    }
    await send(s, 'Fixing the scores', { ...pots, functionName: 'postScores', args: [id, BigInt(opened.values[up] as bigint), BigInt(opened.values[all] as bigint), opened.proof] }, onStep)
    onStep?.('done')
  }

  /** Returns every stake and the subsidy of a pot whose two sums have not come back a day after they were asked for. */
  async function voidStaleScores(s: Session, potId: number, onStep?: OnStep) {
    await send(s, 'Returning the pot', { ...pots, functionName: 'voidStaleScores', args: [BigInt(potId)] }, onStep)
    onStep?.('done')
  }

  // ---- leftovers and the market's own permissionless steps ----

  async function claimOwed(s: Session, onStep?: OnStep) {
    await send(s, 'Collecting what was held back', { ...markets, functionName: 'claimOwed', args: [] }, onStep)
    onStep?.('done')
  }

  async function payCreator(s: Session, marketId: number, onStep?: OnStep) {
    await send(s, 'Paying the creator', { ...markets, functionName: 'payCreator', args: [BigInt(marketId)] }, onStep)
    onStep?.('done')
  }

  async function topUpFund(s: Session, marketId: number, amount: bigint, onStep?: OnStep) {
    await ensureUsdcAllowance(s, a.markets, amount, 'the markets contract', onStep)
    await send(s, 'Topping up the noise fund', { ...markets, functionName: 'topUpFund', args: [BigInt(marketId), amount] }, onStep)
    onStep?.('done')
  }

  async function voidStaleBatch(s: Session, marketId: number, onStep?: OnStep) {
    await send(s, 'Refunding the batch', { ...markets, functionName: 'voidStaleBatch', args: [BigInt(marketId)] }, onStep)
    onStep?.('done')
  }

  async function voidStaleTally(s: Session, market: Market, onStep?: OnStep, round: VoteRound = 'first') {
    await send(s, 'Ending the vote as undecided', { ...court, functionName: 'voidStaleTally', args: [voteOf(market, round).id] }, onStep)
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
   * Moves a market whose time has come as far as it can go: submits the price round or opens the court's count (and,
   * if that count was disputed, the second vote's), then has the market take the answer. A court's count is not the
   * answer at once: it can be disputed for a while, and a disputed count waits for its second vote. Until there is a
   * last word this throws, saying what the market is waiting for.
   */
  async function resolve(s: Session, marketId: number, onStep?: OnStep) {
    const id = BigInt(marketId)
    const k = await client.readContract({ ...markets, functionName: 'getMarket', args: [id] })
    const now = Number((await client.getBlock()).timestamp)
    const answered = async () => (await client.readContract({ ...chainlink, address: k.resolver, functionName: 'resultOf', args: [k.questionId] }))[0]
    const utc = (unix: number) => `${new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`
    let waiting = 'The answer is not in yet.'
    if (!(await answered())) {
      if (k.resolver.toLowerCase() === a.chainlinkResolver.toLowerCase()) await settlePrice(s, k.questionId, now, onStep)
      else if (k.resolver.toLowerCase() === a.court.toLowerCase()) {
        const first = await countVotes(s, k.questionId, now, onStep)
        if (first.outcome === 0) throw new ActionError('Voting is still open.')
        if (!isZero(first.child)) {
          const second = await countVotes(s, first.child, now, onStep)
          if (second.outcome === 0) {
            waiting = `The count was disputed. The second vote is open until ${utc(Number(second.closes))}, and its count is the last word.`
          }
        } else {
          const until = Number(first.countedAt) + (await disputeWindow())
          waiting = `The votes are counted. The count can be disputed until ${utc(until)}, and the market resolves after that.`
        }
      }
    }
    const ends = (await answered()) ? 'resolve' : now > Number(k.resolveBy) ? 'cancelUnresolved' : undefined
    if (!ends) throw new ActionError(waiting)
    // Two days after the deadline the contract ends the market whatever is pending, and refunds that: from then on a
    // last batch that cannot be cleared no longer stands in the way.
    try {
      await clearLastBatch(s, marketId, onStep)
    } catch (e) {
      if (now <= Number(k.resolveBy) + 2 * 86_400) throw e
    }
    if (ends === 'resolve') await send(s, 'Resolving the market', { ...markets, functionName: 'resolve', args: [id] }, onStep)
    else await send(s, 'Cancelling the unresolved market', { ...markets, functionName: 'cancelUnresolved', args: [id] }, onStep)
    onStep?.('done')
  }

  /**
   * A market does not end over orders: one sent before the end of trading always trades, and the contract refuses
   * to resolve while a batch is pending. So the last batch is sealed and cleared here first. If its totals cannot
   * be fetched this throws; a day after it was sealed anyone can refund it instead (voidStaleBatch).
   */
  async function clearLastBatch(s: Session, marketId: number, onStep?: OnStep) {
    // these are steps on the way: the caller says when the whole thing is done
    const quiet: OnStep | undefined = onStep && ((step, detail) => void (step !== 'done' && onStep(step, detail)))
    let m = await readMarket(marketId)
    if (m.sealedBatch) {
      await clearBatch(s, marketId, quiet)
      m = await readMarket(marketId)
    }
    if (m.openBatch.traders > 0) {
      await sealBatch(s, marketId, quiet)
      await clearBatch(s, marketId, quiet)
    }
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

  /**
   * Opens and posts the count of one vote, if its voting is over and it has no count yet. Returns the court's record
   * of the question as it is afterwards (`outcome` 0: voting is still open).
   */
  async function countVotes(s: Session, question: Hex, now: number, onStep?: OnStep): Promise<CourtRecord> {
    let q = await readQuestion(question)
    if (q.outcome !== 0 || now < Number(q.closes)) return q
    if (!q.tallySealed) {
      await send(s, 'Closing the vote', { ...court, functionName: 'sealTally', args: [question] }, onStep)
      q = await readQuestion(question)
      // below the quorum that call ends the vote by itself: there is nothing to count
      if (q.outcome !== 0) return q
    }
    const [yes, no] = await client.readContract({ ...court, functionName: 'tallyHandles', args: [question] })
    onStep?.('decrypting')
    const opened = await publicValues(s, [yes, no]).catch((e) => {
      throw toActionError(e, 'Fetching the decrypted count')
    })
    await send(s, 'Publishing the count', { ...court, functionName: 'finalize', args: [question, Number(opened.values[yes]), Number(opened.values[no]), opened.proof] }, onStep)
    return readQuestion(question)
  }

  // ---- governance: who can change what, and the governor's queue (./governance) ----

  const governance = createGovernance(cfg, client)

  /** Runs a scheduled call whose delay has passed. Anyone may: the governor checks the time, not the sender. */
  async function runScheduled(s: Session, call: ScheduledCall, onStep?: OnStep) {
    await send(s, 'Running the scheduled call', governance.executeCall(call), onStep)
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
    readVotes,
    readClock,
    readPots,
    readPotItems,
    readPotBoard,
    readMyForecasts,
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
    disputeCount,
    reclaimDispute,
    addCourtReward,
    reclaimCourtReward,
    openPot,
    fundPot,
    sendForecast,
    publishReasons,
    openMyForecast,
    claimForecast,
    refundPot,
    openCrowdForecast,
    scorePot,
    voidStaleScores,
    claimOwed,
    payCreator,
    topUpFund,
    voidStaleBatch,
    voidStaleTally,
    sealBatch,
    clearBatch,
    settleOrders,
    resolve,
    readGovernance: governance.read,
    runScheduled,
  }
}

export type Core = ReturnType<typeof createCore>
