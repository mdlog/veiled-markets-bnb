// The facts the landing page and the docs both tell, in one place, in user words. Every row follows docs/DESIGN.md.

/** Where the interface comes from. The footers print it. */
export const DESIGN_CREDIT = 'Interface adapted from Veiled Markets on Solana.'

/** Who can decrypt what. */
export interface SealedRow {
  value: string
  whileOpen: string
  after: string
  who: string
  /** 'sealed' rows stay private for good, 'opens' rows become public at a set moment, 'nobody' is the noise. */
  kind: 'sealed' | 'opens' | 'nobody'
}

export const SEALED_ROWS: SealedRow[] = [
  { value: 'The side, the size, and whether an order buys or sells', whileOpen: 'Sealed', after: 'Sealed', who: 'The trader', kind: 'sealed' },
  { value: 'A trader’s shares in a market', whileOpen: 'Sealed', after: 'Sealed', who: 'The trader, and anyone the trader shares a snapshot with', kind: 'sealed' },
  { value: 'What an order was filled with, and what it paid out', whileOpen: 'Sealed', after: 'Sealed', who: 'The trader', kind: 'sealed' },
  { value: 'A batch’s totals, with the noise order mixed in', whileOpen: 'Sealed until the batch closes', after: 'Public', who: 'Everyone', kind: 'opens' },
  { value: 'The noise fund’s own order and holdings', whileOpen: 'Sealed', after: 'Sealed', who: 'Nobody', kind: 'nobody' },
  { value: 'A vote in the sealed court', whileOpen: 'Sealed', after: 'Sealed', who: 'The voter', kind: 'sealed' },
  { value: 'The court’s count', whileOpen: 'Sealed until voting ends', after: 'Public', who: 'Everyone', kind: 'opens' },
]

/** What everyone can see, by design. The app says so wherever it matters. */
export const PUBLIC_BY_DESIGN: string[] = [
  'The wallet that sent an order, when it sent it, and to which market',
  'How many traders are in a batch',
  'Prices, the pool’s reserves and the fee',
  'A market’s liquidity and the size of its noise fund (both plain USDC)',
  'Deposits into cUSDC and withdrawals from it',
]

/** What has to be trusted. */
export const TRUSTED: string[] = [
  'Zama’s coprocessors and its threshold key management network, which compute on and decrypt the ciphertexts',
  'The cUSDC wrapper that holds the USDC behind confidential balances',
  'Chainlink price feeds, for price markets',
  'An honest majority of bonded voters, for court markets',
]

/** How trading works, step by step. */
export const TRADE_STEPS: { title: string; body: string; visibility: 'public' | 'private' }[] = [
  { title: 'Shield', body: 'Turn USDC into cUSDC, a token whose balances are stored encrypted. The amount you deposit is public. What you do with it afterwards is not.', visibility: 'public' },
  {
    title: 'Send a sealed order',
    body: 'Your browser encrypts four amounts: buy Yes, buy No, sell Yes, sell No. Usually three of them are zero, and nobody can tell which. Every order has the same shape.',
    visibility: 'private',
  },
  {
    title: 'The batch clears at one price',
    body: 'Orders wait in a batch. When it closes, the contract adds a random order of its own and only then are the batch’s totals opened. One price is worked out for everybody in the batch.',
    visibility: 'public',
  },
  {
    title: 'Redeem',
    body: 'When the market has its answer, winners and losers press the same button. The payout is a confidential transfer, so not even winning is visible.',
    visibility: 'private',
  },
]

/** If something stops: what the way out is. */
export const FAILURES: { failure: string; wayOut: string }[] = [
  { failure: 'You change your mind about an order', wayOut: 'Cancel it while its batch is still open. Everything you put in comes back.' },
  { failure: 'A batch’s totals never come back from decryption', wayOut: 'After one day anyone can void the batch. Every order in it is refunded.' },
  { failure: 'A batch would clear below 0.1% or above 99.9%', wayOut: 'The batch is voided and refunded.' },
  { failure: 'The noise fund cannot pay for its order', wayOut: 'Only zeros are opened. The batch is refunded, and anyone can top the fund up.' },
  { failure: 'The market ends with orders that have not cleared', wayOut: 'They are refunded.' },
  {
    failure: 'A price market’s time has passed and there is no answer yet',
    wayOut: 'Wait for the feed’s next report: the price at the set time can only be proved once the feed has reported again, which can take up to an hour. Then anyone can submit it.',
  },
  { failure: 'The resolver never gives an answer', wayOut: 'After the “resolve by” time anyone can cancel the market as INVALID. Yes and No shares are then paid at the last price.' },
  { failure: 'The keeper is offline', wayOut: 'Every step is open to any wallet, and the market page has a button for each one.' },
]

/** What this version does not do. */
export const NOT_IN_THIS_VERSION: string[] = [
  'Hiding the wallet address. Who sent an order is public.',
  'Liquidity from more than one provider per market.',
  'Limit prices. A limit would reveal the side of the order.',
  'Markets with more than two outcomes, and combined bets.',
  'One transaction that carries orders for several markets, to hide which market you care about.',
]

export const GLOSSARY: { term: string; meaning: string }[] = [
  { term: 'Sealed', meaning: 'Stored encrypted on chain. The chain can add and compare sealed numbers without ever seeing them.' },
  { term: 'Ciphertext handle', meaning: 'The public name of an encrypted value: 32 bytes anyone can see. It says nothing about the number behind it. Every change to a value gives it a new handle.' },
  { term: 'Reveal', meaning: 'Decrypting one of your own values for yourself. It takes one wallet signature per session, no gas, and publishes nothing.' },
  { term: 'cUSDC', meaning: 'Confidential USDC: USDC wrapped in a token whose balances and transfer amounts are encrypted.' },
  { term: 'Shield / unshield', meaning: 'Turning USDC into cUSDC, and back. Both amounts are public, because plain USDC moves.' },
  { term: 'Batch', meaning: 'A short window that collects orders. Everyone in a batch gets the same price.' },
  { term: 'Seal (a batch)', meaning: 'Closing a batch to new orders and sending its totals to be decrypted.' },
  { term: 'Clear (a batch)', meaning: 'Working out the batch’s one price from its opened totals and moving the pool.' },
  { term: 'Settle (an order)', meaning: 'Crediting a filled order: shares for a buy, cUSDC for a sell. Done on ciphertext, so the amounts stay sealed.' },
  { term: 'Noise fund', meaning: 'Money the market’s creator puts up so the contract itself can trade a random amount in every batch. Nobody can decrypt its orders.' },
  { term: 'Blur', meaning: 'The size of the noise fund’s random order per side and batch. Orders well below the blur cannot be read off the batch totals.' },
  { term: 'Fee', meaning: 'What a market charges on buys, at most 2%. It is charged on buys only, never on sells, and it goes to the market’s noise fund.' },
  {
    term: 'Price round',
    meaning: 'A short market on a price feed that reopens when it ends: will BTC be above its price now, at the top of the next hour? Rounds are hourly, because a price market can take up to an hour to resolve.',
  },
  { term: 'Keeper', meaning: 'A program that seals and clears batches and settles orders for everyone. It has no special rights. Any wallet can do the same.' },
  { term: 'Sealed court', meaning: 'A vote by bonded voters on a question no price feed can answer. Ballots are encrypted and only the count is opened.' },
  { term: 'INVALID', meaning: 'The outcome when a question gets no usable answer. Yes shares are paid the last price and No shares the rest.' },
  { term: 'FHE', meaning: 'Fully homomorphic encryption: a way to compute on encrypted numbers without decrypting them. This app uses Zama’s FHEVM.' },
]

export const FAQ: { q: string; a: string }[] = [
  {
    q: 'What exactly is hidden?',
    a: 'What you trade: the side of your order, its size, whether it is a buy or a sell, the shares you end up with and what you are paid. They are encrypted in your browser and stay encrypted on chain.',
  },
  {
    q: 'What is not hidden?',
    a: 'Who trades. The wallet that sent an order, the market it went to and the time are public, like any transaction on BNB Chain. So are prices, the number of traders in a batch, and deposits into and withdrawals from cUSDC.',
  },
  {
    q: 'If orders are sealed, how can there be a live price?',
    a: 'Orders clear in short batches. When a batch closes, only its totals are opened, with a random order from the noise fund mixed in. One price for the whole batch follows from those totals, and the chart gets one new point.',
  },
  {
    q: 'Can someone trade ahead of my order?',
    a: 'Not inside a batch. Everyone in a batch gets the same price, so the order in which transactions arrive is worth nothing. And nobody can read your order to react to it.',
  },
  {
    q: 'How strong is the blur?',
    a: 'It depends on the size of your order next to the market’s blur. At 5% of the blur an observer’s best guess of your side is right 57% of the time, where a coin flip gives 50%. At 100% of the blur the totals give your side away. The order form shows the figure for your order before you send it.',
  },
  {
    q: 'What does it cost?',
    a: 'Gas on BNB Chain, and the market’s fee, at most 2%. The fee is charged on buys only, never on sells, and redeeming carries no fee either. Revealing your own numbers costs nothing.',
  },
  {
    q: 'Who decides the outcome?',
    a: 'It is set when the market is created. Price questions resolve from a Chainlink feed: the price it showed at a set time, with no vote. That answer can take up to an hour after the time, because the feed must report once more before the price at that time can be proved. The recurring price rounds are hourly for the same reason. Other questions go to the sealed court: bonded voters cast encrypted ballots and only the count is opened.',
  },
  {
    q: 'What if the keeper or the decryption network stops?',
    a: 'Every step can be run by any wallet, and the market page has the buttons. A batch whose totals never come back can be voided after one day and is refunded.',
  },
  {
    q: 'Is this real money?',
    a: 'No. The app runs on BNB Smart Chain testnet with a test USDC that anyone can mint. The contracts are not audited.',
  },
]
