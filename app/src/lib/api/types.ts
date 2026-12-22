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
      bond: bigint
      quorum: number
      reward: bigint
      voters: number
      /**
       * Set once the count is opened. On chain a count is not the answer at once: it can be disputed for a while, and
       * the market takes it over (`outcome` leaves 'open') only once it is final. Voters are paid from then on.
       */
      tally?: { yes: number; no: number; invalid: number; refunded: boolean }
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
}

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
  /** The connected wallet's own vote on a court question, if it voted. */
  useMyVote(market: Market): Read<{ voted: boolean; claimed: boolean; choice: Sealed }>

  // ---- sealed values ----
  /** Decrypts handles the wallet is allowed to read. The first call asks for one signature (a permit). */
  reveal(handles: Handle[], contract: 'markets' | 'token' | 'court'): Promise<Record<Handle, bigint>>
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
  /** Court: 'yes' | 'no' | 'invalid', encrypted, with the bond. */
  vote(market: Market, choice: 'yes' | 'no' | 'invalid', onStep?: OnStep): Promise<void>
  claimVote(market: Market, onStep?: OnStep): Promise<void>

  // ---- steps anyone may run (the keeper normally does; the app offers them as a fallback) ----
  sealBatch(marketId: number, onStep?: OnStep): Promise<void>
  clearBatch(marketId: number, onStep?: OnStep): Promise<void>
  settleOrders(marketId: number, onStep?: OnStep): Promise<void>
  resolve(marketId: number, onStep?: OnStep): Promise<void>

  // ---- static facts ----
  readonly addresses: { markets: Address; token: Address; usdc: Address; chainlinkResolver: Address; court: Address }
  /** The block explorer, e.g. https://testnet.bscscan.com. Empty where there is none (a local node): show no links. */
  readonly explorer: string
  readonly chainName: string
  /**
   * Set when the contracts are not deployed on this build's network, as a sentence for the page. The app's frame
   * shows it in place of every page; the hooks return empty lists and the actions throw it.
   */
  readonly unavailable?: string
}
