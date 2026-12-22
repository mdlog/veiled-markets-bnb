// The seam between the pages and the chain. Pages and components import ONLY from '@/lib/api' (index.ts), never from
// viem or the Zama SDK. Two implementations satisfy this file: mock.ts (in-memory, for design work and tests) and
// chain.ts (BNB Smart Chain testnet or a local node, through lib/chain). Amounts are bigint in token base units: USDC and cUSDC have 6 decimals,
// and a share is worth 1 USDC when its side wins, so shares use the same 6 decimals.

export type Address = `0x${string}`
export type Hex = `0x${string}`

/** A ciphertext handle: 32 bytes naming an encrypted value on chain. All zeros means "nothing stored yet". */
export type Handle = Hex
export const NO_HANDLE: Handle = `0x${'00'.repeat(32)}`

export type Outcome = 'open' | 'yes' | 'no' | 'invalid'
export type BatchState = 'open' | 'sealed' | 'cleared' | 'voided'
export type VoidReason = 'noise-fund-empty' | 'too-large' | 'price-out-of-range' | 'stale' | 'market-ended'

/** One batch of a market. The three totals exist only once the batch is cleared, and they include the noise order. */
export interface Batch {
  id: number
  state: BatchState
  /** Distinct traders with an order in it (public). */
  traders: number
  openedAt: number // unix seconds; 0 while the batch has no order
  sealedAt: number
  clearedAt: number
  /** YES price it cleared at, 0..1. */
  price?: number
  /** Collateral that bought YES / NO, noise included. */
  buyYes?: bigint
  buyNo?: bigint
  /** YES shares sold minus NO shares sold, noise included; can be negative. */
  netSell?: bigint
  voidReason?: VoidReason
}

export type Resolver =
  | {
      kind: 'chainlink'
      address: Address
      questionId: Hex
      /** e.g. "BTC / USD" */
      feed: string
      feedAddress: Address
      /** The price the feed must be above for YES, in USD. */
      strike: number
      resolveTime: number
      /** Set once settled. */
      answer?: number
    }
  | {
      kind: 'court'
      address: Address
      questionId: Hex
      votingOpens: number
      votingCloses: number
      /** What each voter of the first vote posts. */
      bond: bigint
      quorum: number
      reward: bigint
      voters: number
      /**
       * The first count, once it is opened (or given up). On chain a count is not the answer at once: it can be
       * disputed until `disputeUntil`, and the market takes an answer (`outcome` leaves 'open') only once the court
       * has said its last word (`final`). Nobody is paid before that.
       */
      tally?: CourtTally
      /** Voting is over and the counts were asked for at this time, but have not come back yet. */
      countAskedAt?: number
      /** What each voter who agrees with the last word is paid from the first vote's pot, once that is fixed. */
      share?: bigint
      /** How long a first count can be disputed, in seconds. */
      disputeWindow: number
      /** Until when the first count can be disputed. Set once it is counted. */
      disputeUntil?: number
      /** What a dispute costs while the count can be disputed, or what the disputer posted. */
      disputeBond: bigint
      disputer?: Address
      /**
       * Where the disputer's bond is: 'held' until the second vote is counted; then 'owed' to the disputer (the
       * outcome changed, or neither vote decided anything), 'returned' once it was sent back, or 'forfeited' to the
       * winners (the second vote confirmed the count).
       */
      disputeBondState?: 'held' | 'owed' | 'returned' | 'forfeited'
      /** The second vote, once the count is disputed. Its count is the last word. */
      second?: SecondVote
      /**
       * The court's last word: set once the dispute window has passed with no dispute, or the second vote is counted.
       * The market's own `outcome` follows as soon as anyone tells it (the keeper, or the Resolve step).
       */
      final?: 'yes' | 'no' | 'invalid'
    }

/** An opened count. `refunded`: bonds and rewards go back (too few voters, a tie, or counts that never came). */
export interface CourtTally {
  yes: number
  no: number
  invalid: number
  refunded: boolean
  /** Why it was refunded. For 'quorum' and 'stale' no count was opened: the three numbers are zero. */
  refundReason?: 'quorum' | 'tie' | 'stale'
}

/** The second vote of a disputed count: a question of its own, at twice the bond per voter. */
export interface SecondVote {
  questionId: Hex
  votingOpens: number
  votingCloses: number
  bond: bigint
  reward: bigint
  voters: number
  tally?: CourtTally
  countAskedAt?: number
  share?: bigint
}

/** Which vote of a court question: the first, or the second that a dispute opened. */
export type VoteRound = 'first' | 'second'

/** The connected wallet's part in one vote. */
export interface MyVote {
  voted: boolean
  claimed: boolean
  /** The wallet's own ballot: 1 = YES, 2 = NO, anything else = INVALID. Only this wallet can decrypt it. */
  choice: Sealed
  /** What this wallet added to the vote's reward and has not taken back (it can, after a refund). */
  rewardGiven: bigint
}

export interface Market {
  id: number
  question: string
  rules: string
  /** keccak256 of the rules; an order names it, and is refused if the rules on chain differ. */
  rulesHash: Hex
  creator: Address
  resolver: Resolver
  createdAt: number
  tradingEnds: number
  resolveBy: number
  batchSeconds: number
  feeBps: number
  /** Size of the noise fund's random order per side and batch (USDC units). Orders well below it are hidden. */
  blur: bigint
  /** The blur is 2^blurBits USDC units. */
  blurBits: number
  liquidity: bigint
  /** YES price after the last cleared batch (or the opening price), 0..1. */
  price: number
  reserveYes: bigint
  reserveNo: bigint
  outcome: Outcome
  /** The batch taking orders now. */
  openBatch: Batch
  /** The batch whose totals are being decrypted, if there is one. */
  sealedBatch?: Batch
  /** Sum of the opened buy totals of all cleared batches (noise included). */
  volume: bigint
  clearedBatches: number
  /** The pool's and the noise fund's value went back to the creator (anyone may send that, once, after the outcome). */
  creatorPaid: boolean
  /** New markets, orders and forecasts are paused on the whole contract. Leaving (cancel, fill, redeem, claim) is never paused. */
  paused: boolean
}

/** The contract that holds a sealed value: it decides which permit a reveal uses. */
export type SealedContract = 'markets' | 'token' | 'court' | 'pots'

/** A value only the connected wallet can read. `value` is undefined until the user asks to reveal it. */
export interface Sealed {
  handle: Handle
  value?: bigint
}

export interface Wallet {
  address?: Address
  connected: boolean
  /** Connected to the network this build runs on (true while no wallet is connected). */
  rightChain: boolean
  /** Connects the wallet a visitor most likely means: a browser wallet if the page has one, else a burner wallet. */
  connect(): void
  disconnect(): void
  switchChain(): void

  // ---- only an implementation with more than one kind of wallet sets these (chain.ts) ----
  /** 'browser': an extension such as MetaMask signs. 'burner': a key made and kept in this browser, for test networks. */
  kind?: 'browser' | 'burner'
  /** "MetaMask", "Rabby", … or "Burner wallet". */
  name?: string
  /** A browser wallet was found on this page. */
  hasBrowserWallet?: boolean
  connectBrowser?(): void
  connectBurner?(): void
  /** Asks a faucet for a little gas. Present only where there is a faucet; throws an ActionError if it refuses. */
  requestGas?(): Promise<void>
  /**
   * The encryption runtime (keys and WASM, loaded once a wallet connects): 'warming' while it loads, 'ready' when an
   * order can be encrypted without the first-time wait, 'failed' if it could not load (an order will try again).
   */
  encryption?: 'warming' | 'ready' | 'failed'
  /** Burner wallets only: the private key kept in this browser, to copy it somewhere else. */
  exportKey?(): string | undefined
  /** Burner wallets only: deletes the key from this browser and disconnects. It cannot be undone. */
  forgetKey?(): void
}

/** Below this much gas token a wallet cannot be relied on to pay for a transaction, and a faucet will top it up. */
export const LOW_GAS = 1_500_000_000_000_000n // 0.0015 BNB

export interface Balances {
  /** Gas token. */
  bnb: bigint
  /** Plain test USDC. */
  usdc: bigint
  /** Confidential USDC: an encrypted balance. */
  cusdc: Sealed
  /** Whether the markets contract may move the wallet's cUSDC (needed once before the first order). */
  operatorApproved: boolean
  /** A payout the token did not move when it was due (usually zero). `claimOwed` collects it. */
  owed: Sealed
}

/** The connected wallet's stake in one market. */
export interface Position {
  marketId: number
  yes: Sealed
  no: Sealed
  /** An order waiting for its batch, if any. Its four amounts are sealed too. */
  order?: { batch: number; batchState: BatchState; buyYes: Sealed; buyNo: Sealed; sellYes: Sealed; sellNo: Sealed }
}

export interface OrderInput {
  marketId: number
  /** USDC to spend on YES / NO. */
  buyYes: bigint
  buyNo: bigint
  /** Shares to sell. */
  sellYes: bigint
  sellNo: bigint
}

export interface NewMarketInput {
  question: string
  rules: string
  tradingEnds: number
  resolveBy: number
  batchSeconds: number
  feeBps: number
  liquidity: bigint
  /** The blur is 2^blurBits USDC units: 24 ≈ 16.8 USDC, 26 ≈ 67 USDC, 28 ≈ 268 USDC, 30 ≈ 1,074 USDC. */
  blurBits: number
  /** Opening YES price, 0.05..0.95. */
  openingPrice: number
  resolver:
    | { kind: 'chainlink'; feedAddress: Address; strike: number | 'now'; resolveTime: number }
    | { kind: 'court'; votingOpens: number; votingCloses: number }
}

/** A step of a multi-step action, for progress UI. */
export type Step =
  | 'encrypting' // building the ciphertexts and their proof in the browser
  | 'wallet' // waiting for the user to confirm in their wallet
  | 'pending' // transaction sent, waiting for it to be mined
  | 'decrypting' // waiting for the Zama network to decrypt
  | 'done'

export type OnStep = (step: Step, detail?: string) => void

/** Thrown by actions; `message` is safe to show to the user. */
export class ActionError extends Error {
  constructor(
    message: string,
    public readonly cause?: unknown,
  ) {
    super(message)
  }
}

/** A read: TanStack-Query-like, so the two implementations can both be backed by useQuery. */
export interface Read<T> {
  data: T | undefined
  isLoading: boolean
  error: Error | null
  refetch(): void
}

export interface Feed {
  address: Address
  /** "BTC / USD" */
  name: string
  /** Latest price in USD. */
  price: number
  updatedAt: number
}

// ---- evidence pots ----------------------------------------------------------------------------------------------------

/**
 * An evidence pot of one market. People send it sealed forecasts (the probability of YES) with a stake; only the mean
 * of all forecasts is ever opened; when the market resolves every item is paid by a scoring rule.
 */
export interface Pot {
  id: number
  marketId: number
  opener: Address
  /** What one item puts at risk (plain USDC). */
  stake: bigint
  /** Paid with each item and not returned: it joins the subsidy. */
  fee: bigint
  /** The last moment to send an item. */
  cutoff: number
  /** The least time between two openings of the crowd forecast. */
  epochSeconds: number
  /** The probability of YES every forecast in the pot is scored against, 0..1. Fixed when the pot opened. */
  prior: number
  /** Funders' money, fees and seed: the most the items can gain, all together. */
  subsidy: bigint
  items: number
  /**
   * The crowd forecast: the mean of `items` sealed forecasts, 0..1. Undefined until three have joined and their sum
   * was opened. `asOf` is when that sum was taken (unknown while a newer one is being opened).
   */
  crowd?: { mean: number; items: number; asOf?: number }
  /** A newer sum is being opened right now. */
  opening: boolean
  /** Forecasts that no opened sum holds yet. Three are needed for the next opening. */
  unopened: number
  /** The earliest moment of the next opening: an epoch after the last one. */
  nextOpeningAt: number
  /** 'open' until the pot has taken its market's outcome. */
  outcome: Outcome
  /** The two sums that decide the payments are being opened. */
  scoring: boolean
  /** When those sums were asked for. A day later, if they have not come back, anyone can return the pot. */
  scoresAskedAt?: number
  /** The payments are fixed: items can be claimed and funders refunded. */
  scored: boolean
  scoredAt?: number
  /** Once scored: what all items gained together, paid from the subsidy. */
  gains?: bigint
  /**
   * Set when the pot was settled without scores, so that every stake and the whole subsidy go back: its market ended
   * INVALID, fewer than three forecasts joined, or the sums that fix the payments never came back.
   */
  returned?: 'invalid' | 'few' | 'stale'
  /** What the connected wallet put into the subsidy and has not had refunded (0 without a wallet). */
  fundedByMe: bigint
}

/** One sealed forecast in a pot. Who sent it and when is public; the forecast is not. */
export interface PotItem {
  potId: number
  index: number
  sender: Address
  sentAt: number
  /** The hash of the sender's written reasons; undefined for a forecast without reasons. */
  reasonsHash?: Hex
  reasonsPublished: boolean
  /** The sender opened this forecast to everyone (their own choice, after the cutoff). */
  forecastOpened: boolean
  claimed: boolean
  /** The forecast in basis points (0..10,000). Only its sender can decrypt it, unless they opened it. */
  forecast: Sealed
  /** What the claim paid. Only its sender can decrypt it. */
  paid: Sealed
  /** The reasons text, if this browser sent the item and still holds it (it is kept in this browser's storage). */
  reasonsHere?: string
}

/** What a pot shows in public about its items after the cutoff: published reasons and forecasts their senders opened. */
export interface BoardEntry {
  potId: number
  index: number
  sender: Address
  sentAt: number
  /** The published reasons text, as it was committed to (see lib/reasons.ts for its shape). */
  reasons?: string
  /** An opened forecast, 0..1. Undefined when the sender did not open it, or it could not be read here. */
  forecast?: number
  forecastOpened: boolean
}

export interface NewPotInput {
  marketId: number
  stake: bigint
  fee: bigint
  cutoff: number
  epochSeconds: number
  /** The probability of YES forecasts are scored against, 0.01..0.99. The form proposes the market's price. */
  prior: number
  /** At least one stake. */
  subsidy: bigint
}

export interface ForecastInput {
  potId: number
  /** The probability of YES, 0..100 (two decimals are kept). */
  percent: number
  /** The full reasons text to commit to (lib/reasons.ts builds it). Its hash goes on chain; the text stays here. */
  reasons?: string
}

/** The contract's limits for a pot (EvidencePots.sol). */
export const POT_LIMITS = {
  minStake: 1_000_000n,
  maxStake: 500_000_000n,
  /** The fee is at least a hundredth and at most a tenth of the stake. */
  minFeeDivisor: 100n,
  maxFeeDivisor: 10n,
  /** The prior, in basis points. */
  minPriorBps: 100,
  maxPriorBps: 9900,
  minEpochSeconds: 60,
  maxEpochSeconds: 7 * 86_400,
  /** New forecasts a sum must hold before it is opened. */
  minCrowd: 3,
  maxReasonsBytes: 8000,
  /** An item whose reasons were never published can be claimed this long after its pot was scored. */
  reasonsGraceSeconds: 30 * 86_400,
  /** Scoring sums that have not come back after this long let anyone return the pot. */
  staleAfterSeconds: 86_400,
} as const

// ---- governance -------------------------------------------------------------------------------------------------------

/** A call the governor's admin scheduled. Anyone can run it once its delay has passed, until it expires. */
export interface ScheduledCall {
  id: Hex
  target: Address
  /** 'Markets', 'Price resolver', 'Evidence pots', 'Governor'; undefined for a contract the app does not know. */
  targetName?: string
  data: Hex
  salt: Hex
  /** The call decoded, where the app has the target's interface. */
  decoded?: { name: string; args: { name: string; value: string }[] }
  scheduledAt?: number
  readyAt: number
  expiresAt: number
  /** 'waiting' for its delay, 'ready' to run, 'expired' unrun, or closed: 'executed' or 'cancelled'. */
  status: 'waiting' | 'ready' | 'expired' | 'executed' | 'cancelled'
}

/** Who can change what: the governor, the contracts it owns, its two keys and its queue. */
export interface Governance {
  governor: Address
  admin: Address
  guardian: Address
  /** How long a call waits by default (the pots' seed), and one that changes resolvers, price feeds, roles or ownership. */
  delaySeconds: number
  registryDelaySeconds: number
  /** How long a call stays runnable after its delay. */
  graceSeconds: number
  /** New markets, orders and forecasts are paused. */
  paused: boolean
  /** The contracts that have an owner, and whether that owner is the governor. */
  owned: { name: string; address: Address; owner: Address; governed: boolean }[]
  /** Scheduled calls, newest first. */
  queue: ScheduledCall[]
  /** Set when the queue could not be read (it is rebuilt from the governor's events): the rest is still right. */
  queueError?: string
}

export interface Api {
  // ---- reads (hooks) ----
  useWallet(): Wallet
  useBalances(): Read<Balances>
  useMarkets(): Read<Market[]>
  useMarket(id: number): Read<Market>
  /** Every batch of a market that has been sealed, oldest first: the price history. */
  useBatches(id: number): Read<Batch[]>
  /** The connected wallet's positions in the given markets (handles only; nothing is decrypted). */
  usePositions(ids: number[]): Read<Position[]>
  /** Price feeds a Chainlink market can use. */
  useFeeds(): Read<Feed[]>
  /** The connected wallet's own vote on a court question, and on its second vote if the count was disputed. */
  useMyVote(market: Market): Read<MyVote & { second?: MyVote }>
  /** The same for several markets at once, by market id (court markets only). For the portfolio. */
  useMyVotes(markets: Market[]): Read<Record<number, MyVote & { second?: MyVote }>>
  /** A market's evidence pots, oldest first. */
  usePots(marketId: number): Read<Pot[]>
  /** Every item of a pot, oldest first. */
  usePotItems(potId: number): Read<PotItem[]>
  /** What a pot's items show in public: published reasons and opened forecasts. */
  usePotBoard(potId: number): Read<BoardEntry[]>
  /** The connected wallet's own items in every pot, newest first. */
  useMyForecasts(): Read<{ pot: Pot; item: PotItem }[]>
  /** The governor: what it owns, who holds its keys, what waits in its queue. */
  useGovernance(): Read<Governance>

  // ---- sealed values ----
  /** Decrypts handles the wallet is allowed to read. The first call asks for one signature (a permit). */
  reveal(handles: Handle[], contract: SealedContract): Promise<Record<Handle, bigint>>
  /** Values revealed earlier in this session, so components can show them without asking again. */
  useRevealed(handle: Handle): bigint | undefined

  // ---- actions ----
  /** Test USDC from the public mint of the mock token. */
  mintTestUsdc(amount: bigint, onStep?: OnStep): Promise<void>
  /** USDC -> cUSDC. */
  shield(amount: bigint, onStep?: OnStep): Promise<void>
  /** cUSDC -> USDC (two transactions: request, then finalize once the amount is decrypted). */
  unshield(amount: bigint, onStep?: OnStep): Promise<void>
  /** One-time: let the markets contract take cUSDC for orders. */
  approveMarkets(onStep?: OnStep): Promise<void>
  placeOrder(order: OrderInput, onStep?: OnStep): Promise<{ batch: number; txHash: Hex }>
  cancelOrder(marketId: number, onStep?: OnStep): Promise<void>
  redeem(marketId: number, onStep?: OnStep): Promise<void>
  createMarket(input: NewMarketInput, onStep?: OnStep): Promise<{ id: number }>
  /** Let `viewer` decrypt the wallet's current shares in a market. */
  grantView(marketId: number, viewer: Address, onStep?: OnStep): Promise<void>
  /** Read another wallet's shares that were shared with the connected wallet. */
  readShared(marketId: number, owner: Address): Promise<{ yes: bigint; no: bigint }>
  /** Court: 'yes' | 'no' | 'invalid', encrypted, with the bond. `round`: the first vote (default) or the second. */
  vote(market: Market, choice: 'yes' | 'no' | 'invalid', onStep?: OnStep, round?: VoteRound): Promise<void>
  /** Pays the wallet for one vote, once the court has said its last word: the share, an encrypted zero, or the bond after a refund. */
  claimVote(market: Market, onStep?: OnStep, round?: VoteRound): Promise<void>
  /** Disputes a first count within its window: posts the dispute bond and opens the second vote. */
  disputeCount(market: Market, onStep?: OnStep): Promise<void>
  /** Sends a dispute bond that is owed back to the disputer. Anyone may send it. */
  reclaimDispute(market: Market, onStep?: OnStep): Promise<void>
  /** Adds plain USDC to the pot the winning voters split, while voting has not closed. */
  addCourtReward(market: Market, amount: bigint, onStep?: OnStep, round?: VoteRound): Promise<void>
  /** Takes back what this wallet added to a reward, after the vote was refunded. */
  reclaimCourtReward(market: Market, onStep?: OnStep, round?: VoteRound): Promise<void>

  // ---- evidence pots ----
  openPot(input: NewPotInput, onStep?: OnStep): Promise<{ id: number }>
  /** Adds plain USDC to a pot's subsidy, before its cutoff. */
  fundPot(potId: number, amount: bigint, onStep?: OnStep): Promise<void>
  /** Sends a sealed forecast with the pot's stake and fee. The reasons text is kept in this browser; its hash goes on chain. */
  sendForecast(input: ForecastInput, onStep?: OnStep): Promise<{ index: number }>
  /** Publishes an item's reasons after the cutoff. The chain checks the text against the hash. */
  publishReasons(potId: number, index: number, text: string, onStep?: OnStep): Promise<void>
  /** Opens the wallet's own forecast to everyone, after the cutoff. It cannot be closed again. */
  openMyForecast(potId: number, index: number, onStep?: OnStep): Promise<void>
  /** Pays an item once the pot is scored (and its reasons, if it has any, are published). */
  claimForecast(potId: number, index: number, onStep?: OnStep): Promise<void>
  /** Returns the wallet's share of the subsidy the items did not gain, once the pot is scored. */
  refundPot(potId: number, onStep?: OnStep): Promise<void>

  // ---- the wallet's own leftovers ----
  /** Collects a payout the token did not move when it was due. */
  claimOwed(onStep?: OnStep): Promise<void>

  // ---- steps anyone may run (the keeper normally does; the app offers them as a fallback) ----
  sealBatch(marketId: number, onStep?: OnStep): Promise<void>
  clearBatch(marketId: number, onStep?: OnStep): Promise<void>
  settleOrders(marketId: number, onStep?: OnStep): Promise<void>
  /**
   * Moves a market whose time has come as far as it can go: submits the price round, or opens the court's count (and
   * a second vote's), then has the market take the answer. Throws, saying what it waits for, while there is no last word.
   */
  resolve(marketId: number, onStep?: OnStep): Promise<void>
  /** Refunds a sealed batch whose totals have not come back within a day. */
  voidStaleBatch(marketId: number, onStep?: OnStep): Promise<void>
  /** Ends a vote as undecided when its counts have not come back within a day: bonds and reward go back. */
  voidStaleTally(market: Market, onStep?: OnStep, round?: VoteRound): Promise<void>
  /** Returns the pool's and the noise fund's value to the market's creator, once, after the outcome. */
  payCreator(marketId: number, onStep?: OnStep): Promise<void>
  /** Adds plain USDC to a market's noise fund. It goes to the creator when the market is over. */
  topUpFund(marketId: number, amount: bigint, onStep?: OnStep): Promise<void>
  /** Opens a pot's crowd forecast: asks for the sum of all forecasts, then posts it. Needs three new forecasts. */
  openCrowdForecast(potId: number, onStep?: OnStep): Promise<void>
  /** Takes the market's outcome for a pot and fixes the payment rule from the two opened sums. */
  scorePot(potId: number, onStep?: OnStep): Promise<void>
  /** Returns every stake and the subsidy of a pot whose scoring sums have not come back within a day. */
  voidStaleScores(potId: number, onStep?: OnStep): Promise<void>
  /** Runs a scheduled call of the governor whose delay has passed. */
  runScheduled(call: ScheduledCall, onStep?: OnStep): Promise<void>

  // ---- static facts ----
  readonly addresses: { markets: Address; token: Address; usdc: Address; chainlinkResolver: Address; court: Address; pots: Address; governor: Address }
  /** The block explorer, e.g. https://testnet.bscscan.com. Empty where there is none (a local node): show no links. */
  readonly explorer: string
  readonly chainName: string
  /**
   * Set when the contracts are not deployed on this build's network, as a sentence for the page. The app's frame
   * shows it in place of every page; the hooks return empty lists and the actions throw it.
   */
  readonly unavailable?: string
}
