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
  {
    value: 'The noise fund’s own order and holdings',
    whileOpen: 'Sealed',
    after: 'Sealed',
    who: 'Nobody can decrypt them. A trader who is alone in a batch can work its order out from the totals',
    kind: 'nobody',
  },
  { value: 'A vote in the sealed court', whileOpen: 'Sealed', after: 'Sealed', who: 'The voter, and anyone the voter chooses to show it to', kind: 'sealed' },
  { value: 'The court’s count: how many voted Yes and how many voted No', whileOpen: 'Sealed until voting ends', after: 'Public', who: 'Everyone', kind: 'opens' },
  {
    value: 'A sealed forecast in an evidence pot, and what it was paid',
    whileOpen: 'Sealed',
    after: 'Sealed, unless its sender opens the forecast after the cutoff',
    who: 'The sender. In a small pot the opened numbers narrow the forecasts down: with three forecasts they can pin down the three values, though not who sent which',
    kind: 'sealed',
  },
  {
    value: 'The crowd forecast: the mean of a pot’s forecasts',
    whileOpen: 'Opened when three new forecasts have joined, at most once per epoch',
    after: 'Public',
    who: 'Everyone',
    kind: 'opens',
  },
  {
    value: 'A pot’s two score sums: what its forecasts gained and lost, all together',
    whileOpen: 'Sealed',
    after: 'Public once the market has resolved, if three forecasts or more joined. In a smaller pot they are never opened',
    who: 'Everyone',
    kind: 'opens',
  },
]

/** What everyone can see, by design. The app says so wherever it matters. */
export const PUBLIC_BY_DESIGN: string[] = [
  'The wallet that sent an order, when it sent it, and to which market',
  'How many traders are in a batch',
  'Prices, the pool’s reserves and the fee',
  'A market’s liquidity and the size of its noise fund (both plain USDC)',
  'Deposits into cUSDC and withdrawals from it, with their amounts',
  'Which wallet voted in the court and when, and which wallet disputed a count',
  'Which wallet sent a forecast to an evidence pot and when, with its stake and fee (plain USDC)',
]

/** What has to be trusted. */
export const TRUSTED: string[] = [
  'Zama’s coprocessors and its threshold key management network, which compute on and decrypt the ciphertexts',
  'The cUSDC wrapper that holds the USDC behind confidential balances',
  'Chainlink price feeds, for price markets',
  'An honest majority of bonded voters, for court markets: in the first vote, and in the second vote if the count is disputed',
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

/** If something stops: what the way out is. Row for row the table "If something stops" in docs/DESIGN.md (protocol.test.ts counts them). */
export const FAILURES: { failure: string; wayOut: string }[] = [
  {
    failure: 'You change your mind about an order',
    wayOut: 'Cancel it while its batch is still open and trading has not ended. Everything you put in comes back. Once trading has ended an order stays in its batch, and that last batch clears before the market resolves.',
  },
  { failure: 'A batch’s totals never come back from decryption', wayOut: 'After one day anyone can void the batch. Every order in it is refunded.' },
  { failure: 'A batch would clear below 0.1% or above 99.9%', wayOut: 'The batch is voided and refunded.' },
  {
    failure: 'Somebody sends an order large enough to do that on purpose',
    wayOut:
      'The batch is refunded, and they can do it again at no cost: sizes are sealed, so the contract cannot charge the order that caused it. It takes about 500 times the pool’s liquidity in one batch. Nobody loses money. That market stops trading while it lasts. Resolving, redeeming and withdrawing go on. Not solved.',
  },
  {
    failure: 'One order buys both sides for more than the market’s size limit can take a second time (about 18 billion USDC a side)',
    wayOut: 'It clears, and later batches in that market are refunded as too large. The sender pays the fee on all of it. Resolving and payouts go on. Not solved.',
  },
  { failure: 'The noise fund cannot pay for its order', wayOut: 'Only zeros and a flag that says so are opened. The batch is refunded, and anyone can top the fund up.' },
  {
    failure: 'The answer is in, and the last batch still holds orders that have not cleared',
    wayOut:
      'They still trade. An order sent before the end of trading is never dropped: the last batch is sealed and cleared first, and the market cannot resolve or be ended as INVALID while a batch is waiting. If that batch’s totals never come back, anyone can void it after one day. Its orders are refunded, and the market can resolve. Two days after “resolve by” the market can end even if nobody has cleared the batch, and its orders are refunded.',
  },
  {
    failure: 'The resolver never gives an answer, or stops answering',
    wayOut: 'After the “resolve by” time anyone can end the market as INVALID. Yes and No shares are then paid at the last cleared price. A resolver that fails or answers nonsense counts as not answering.',
  },
  {
    failure: 'The resolver has answered and nobody told the market',
    wayOut: 'Before the “resolve by” time, the Resolve step takes the answer. After it, the call that ends the market takes the answer too: a market with an answer does not become INVALID.',
  },
  { failure: 'A court’s count is wrong', wayOut: 'Anyone can dispute it within a day by posting a bond. A second vote then has the last word.' },
  {
    failure: 'A court’s count never comes back from decryption',
    wayOut: 'After one day anyone can end the vote as undecided. Every bond and the reward go back.',
  },
  {
    failure: 'A pot’s two score sums never come back from decryption',
    wayOut: 'After one day anyone can end the pot unscored. Every stake and the whole subsidy go back.',
  },
  {
    failure: 'A forecast’s written reasons were lost, or are too long to publish',
    wayOut: 'The forecast is paid thirty days after its pot was scored. The payment is late, not lost.',
  },
  { failure: 'The keeper is offline', wayOut: 'Every step is open to any wallet, and the app has a button for each one.' },
]

/** What this version does not do. */
export const NOT_IN_THIS_VERSION: string[] = [
  'Hiding the wallet address. Who sent an order is public.',
  'Liquidity from more than one provider per market.',
  'Limit prices. A limit would reveal the side of the order.',
  'Markets with more than two outcomes, and combined bets.',
  'One transaction that carries orders for several markets, to hide which market you care about.',
  'Ballots a voter cannot show. A voter can read their own ballot, and can show it to somebody else.',
  'A third vote. A count can be disputed once, and the second vote has the last word.',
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
  {
    term: 'Keeper',
    meaning: 'A program that seals and clears batches, settles orders, opens counts and crowd forecasts, and pays out, for everyone. It has no special rights. Any wallet can do the same.',
  },
  {
    term: 'Sealed court',
    meaning:
      'A vote by bonded voters on a question no price feed can answer. Each ballot is encrypted. Only the Yes and No counts are opened, never a single ballot. A voter can read their own ballot, and can show it to somebody else.',
  },
  {
    term: 'Dispute',
    meaning: 'For 24 hours after a count, anyone can contest it by posting a bond. That opens a second vote. The bond comes back if the outcome changes. If it does not, the winners split it.',
  },
  { term: 'Second vote', meaning: 'The vote a dispute opens: the same question again, at twice the bond per voter. Its count is the last word. There is no third vote.' },
  {
    term: 'INVALID',
    meaning: 'The outcome when a question gets no usable answer: the voters tied, too few voted, most voted Invalid, or no answer came by the deadline. Yes shares are paid the last cleared price and No shares the rest.',
  },
  {
    term: 'Evidence pot',
    meaning: 'Money put up to pay for forecasts on one market. Anyone can open one, and anyone can add to it. A market can have several. A pot that fewer than three forecasts joined is not scored: every stake and the whole subsidy go back.',
  },
  {
    term: 'Sealed forecast',
    meaning: 'An encrypted probability that the market resolves Yes, sent to an evidence pot with a stake. Only its sender can read it, unless the sender opens it after the cutoff.',
  },
  { term: 'Crowd forecast', meaning: 'The mean of a pot’s sealed forecasts. It is the only thing about them that is opened, and it is shown next to the market price.' },
  {
    term: 'Prior',
    meaning: 'A pot’s starting probability of Yes, between 1% and 99%. It is fixed when the pot opens, and the form proposes the market’s price at that moment. Every forecast in the pot is scored against the pot’s prior: it is paid for beating this number.',
  },
  {
    term: 'Governor',
    meaning: 'The contract that owns the markets, the price resolver and the evidence pots. Apart from a pause, it only runs calls that waited in its public queue: 7 days for a change of resolvers, price feeds, keys or ownership, and 72 hours for putting the pots’ seed into a pot. Its admin key puts calls into the queue.',
  },
  { term: 'Guardian', meaning: 'A key that can pause new markets, orders and forecasts, and cancel a queued call, at once. It cannot queue or run a call, and it cannot lift a pause.' },
  { term: 'FHE', meaning: 'Fully homomorphic encryption: a way to compute on encrypted numbers without decrypting them. This app uses Zama’s FHEVM.' },
]

export const FAQ: { q: string; a: string }[] = [
  {
    q: 'What exactly is hidden?',
    a: 'What you trade: the side of your order, its size, whether it is a buy or a sell, the shares you end up with and what you are paid. So are your cUSDC balance, your ballot in the court and your forecast in an evidence pot. They are encrypted in your browser and stay encrypted on chain.',
  },
  {
    q: 'What is not hidden?',
    a: 'Who trades. The wallet that sent an order, the market it went to and the time are public, like any transaction on BNB Chain. The same goes for a vote and a forecast: that your wallet sent one is public, what it says is not. Prices, the number of traders in a batch, and deposits into and withdrawals from cUSDC are public too.',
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
    a: 'It is set when the market is created. Price questions resolve from a Chainlink feed: the price it showed at a set time, with no vote. That answer can take up to an hour after the time, because the feed must report once more before the price at that time can be proved. Other questions go to the sealed court: bonded voters cast encrypted ballots and only the Yes and No counts are opened. A count is provisional for 24 hours. In that time anyone can dispute it by posting a bond, and a second vote then has the last word. The market takes no answer, and nobody is paid, before the last word.',
  },
  {
    q: 'Can a vote be bought?',
    a: 'Ballots are secret, but a voter can read their own ballot and can show it to somebody else. So a voter could prove to a buyer how they voted. What stands against bought votes is the bond every voter posts, the dispute, and the second vote, where every voter posts twice the bond.',
  },
  {
    q: 'What is an evidence pot?',
    a: 'Money put up to pay for forecasts on one market. You send a sealed forecast (your probability of Yes) with a stake. Nobody can read it, so nobody can copy it. Only the mean of all forecasts is opened, as a second public number next to the price. Every pot has a prior: a probability fixed when the pot opens. When the market resolves, each forecast is scored against the pot’s prior: it gains if it was closer to the outcome than the prior, and loses stake if it was further away. Gains come out of the pot, never out of other people’s stakes. A pot that fewer than three forecasts joined is not scored, and every stake and the whole subsidy go back.',
  },
  {
    q: 'What if the keeper or the decryption network stops?',
    a: 'Every step can be run by any wallet, and the app has the buttons. A batch whose totals never come back can be voided after one day and is refunded. A court count that never comes back can be ended as undecided after one day, and the bonds go back. A pot whose scoring sums never come back can be returned after one day: every stake and the subsidy go back.',
  },
  {
    q: 'Who can change the contracts?',
    a: 'The code of a contract cannot be changed. The markets, the price resolver and the evidence pots have one owner, a contract called the governor. Its admin puts a call in a public queue, and nobody can run it before its delay has passed: 7 days for a change of resolvers, price feeds, keys or ownership, and 72 hours for putting the pots’ seed into a pot. A second key, the guardian, can pause new markets, orders and forecasts and cancel a queued call, nothing else. The admin can lift a pause at once. No key can stop you from cancelling, redeeming or withdrawing. On the testnet the admin and the guardian are the deployer’s one key. The sealed court has no owner at all.',
  },
  {
    q: 'Is this real money?',
    a: 'No. The app runs on BNB Smart Chain testnet with a test USDC that anyone can mint. Nobody outside the team has checked this code.',
  },
]
