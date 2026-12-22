# Veiled Markets on BNB Chain: design

Written 2026-12-22 for the Zama track of the BNB Privacy Hackathon (deadline 15 January 2027, 23:59 UTC).

## What it is

A prediction market where **prices are public and orders are sealed**. A trader's side, size, whether they are buying
or selling, and what they hold are ciphertexts from the browser to the payout. The market still shows a live price,
because orders are cleared in short batches and only each batch's totals are opened, after random noise nobody knows
has been mixed in.

It follows Veiled Markets on Solana (same product idea and look) with a new engine: that version hides *who* trades and
publishes each trade's side and size; this one hides *what* is traded and publishes who sent an order.

**Who it is for.** Traders whose bet is itself information: a fund building a position, an employee or supplier with a
view on their own industry, anyone who gets copied. On a public market a large order moves the price against itself
and the wallet is copied afterwards.

## What we improve on

| | Veiled on Solana | Other FHE prediction markets we read (CipherOdds, Zerk) | Here |
|---|---|---|---|
| Side and size of a trade | Public | Sealed | Sealed |
| Buying or selling | Public | No selling | Sealed, same transaction shape |
| Live price while open | Yes | No: pools stay hidden until close | Yes, after every batch |
| Front-running | Relayer order | Not possible | Not possible: one price per batch |
| Small batches expose the trader | n/a | n/a | Blurred by encrypted noise from `FHE.randEuint64` |
| Resolution votes | Public | Owner decides | Sealed until the count (or Chainlink, no votes) |

## How trading works

1. **Shield.** USDC becomes cUSDC, Zama's official ERC-7984 token on BSC testnet.
2. **Order.** Every order carries the same four encrypted amounts: buy YES, buy NO, sell YES, sell NO. Usually three
   are zero, and nobody can tell which. An order never reverts on an encrypted condition: a buy the trader cannot pay
   for, or a sale of shares they do not hold, silently becomes zero. Because every order has the same shape, every
   order needs the same approval: the market contract must be an operator of the trader's cUSDC, even for an order
   that only sells.
3. **Batch.** Orders join the market's open batch. Its clock starts with the first order, so others have time to join.
   Once it is old enough anyone can seal it. The contract then adds the noise fund's own random order and marks four
   values for decryption: three totals (collateral buying YES, collateral buying NO, and net YES sold, which is YES
   sold minus NO sold) and one flag that says whether the fund could pay for its order.
4. **Clear.** Anyone submits the opened values with the KMS signatures. The contract computes one price for everybody
   and moves the pool.
5. **Fill.** Anyone can settle filled orders. Shares and cash are computed on ciphertext with public multipliers.
6. **Redeem.** After resolution winners and losers make the same call; the payout is a confidential transfer, so not
   even winning is visible.

### The price

The pool holds `rY` YES and `rN` NO shares. A batch with collateral `y` buying YES, `n` buying NO (after the fee) and
net YES sold `d` clears at the price `p` at which the pool's own marginal price after the batch equals `p`:

    2·d·p·(1−p) + p·(rY + rN + 2y + 2n) = rN + 2y

With no sells this is `p = (rN + 2y) / (rY + rN + 2y + 2n)`. It is a function-maximising AMM (Canidio and Fritsch)
over complete sets. Three properties follow, and each is fuzz-tested:

- everyone in a batch pays the same price, so the order of transactions inside a batch is worth nothing;
- the pool trades at a price at which its value does not change, and its product `rY·rN` does not fall;
- whatever the price, YES shares and NO shares outstanding never exceed the collateral held. Every rounding goes
  against the pool or the fill, never against the backing.

### The noise fund

Opening the totals of a batch with one or two traders would expose them, and a minimum number of traders does not fix
that (an attacker can add their own wallets). So the contract itself trades in every batch. Its order is drawn with
`FHE.randEuint64`: for each side a random amount of collateral below the blur `B` (the sum of two uniform draws), and
a random fraction of the shares it holds. Nobody can decrypt its order, its shares or its cash, us included.

The fund is an ordinary participant: it pays the batch price and keeps what it buys. The market's creator pays for it
(six times the blur: `2B` of complete sets and `4B` of cash), trading fees are added to it, and it goes back to the
creator when the market is over. Because it sells a fraction of what it holds, its holdings stay near what it buys in
a batch.

What it cannot avoid is a trend. It buys both sides whatever the price, so on a long one-way move it keeps buying the
side that is losing value: a slow move from 50% to 97% costs it about two of its four blurs of cash. Fees are what
pay for that. In a test with one trader who moves the price from 50% to 97% in 100 even steps and holds it there for
100 batches, a fund with the 1% fee never ran short, and a fund with no fee could not pay for its order in about a
quarter of the batches (`test_known_F7_noiseFund_…`, two tests). Nobody loses money when that happens: those batches
are refunded until somebody tops the fund up. A market with no fee is allowed, and the create form says what it risks.

If the fund cannot pay, the batch's totals are replaced by zeros before they are opened, the flag says so, and the
batch is refunded. Totals without noise are never decrypted.

It is a blur, not a proof of anonymity. For a lone order of size `s` in a market with blur `B`, measured by simulation:

| Order size `s/B` | An observer's best guess of the side is right | The totals prove the side |
|---|---|---|
| 5% | 57% | 1% |
| 10% | 63% | 4% |
| 20% | 75% | 16% |
| 30% | 84% | 33% |
| 50% | 96% | 75% |
| 100% | 100% | 100% |

(A coin flip is right 50% of the time. The proven share is about `4·(s/B)²`.) The app shows this next to the order
form, and a creator who wants large orders hidden picks a larger blur.

The noise order itself stays sealed, but a trader who is alone in a batch can work it out from the opened totals,
because they know their own order: both buy amounts exactly, the sales as a net. It tells them nothing about anybody
else.

## Resolution

A market names its resolver when it is created:

- **Chainlink price.** "BTC above X at time T". Anyone submits the round that was live at `T`; the contract checks that
  the next round is later. No votes, no operator.
- **Sealed court.** Voters post an equal bond and an encrypted vote (YES, NO or INVALID). Only the YES and NO counts
  are opened, when voting ends. Nobody can copy an earlier vote, and no single ballot is ever opened. The winning side
  splits the whole pot (all bonds plus any reward) as a confidential transfer, so who won is not visible. Below the
  quorum, or on a tie, everybody is refunded and the market is INVALID. Ballots are secret, not receipt-free: a voter
  can read their own ballot back, and can choose to let somebody else read it, so a vote can be shown to a buyer
  (`test_known_F6_…`). What stands against bought votes is the bond, the dispute and the second vote's doubled bond.
- **A count that never comes.** If the counts are not opened within a day of the end of voting, anyone can end the
  vote as undecided: every bond and the reward go back, and a second vote that ends this way leaves the first count
  standing.
- **A count can be disputed.** For 24 hours after a count, anyone can post a bond of twice what the voters bonded
  (at least two quorums' worth, at most a ceiling, so a large vote cannot price a dispute out). That opens a second
  vote at once, at twice the bond per voter, for at least as long as the first. Its count is the last word, and the
  market takes no answer before it. The first vote's pot goes to its voters who agree with the last word; if nobody
  did, it goes to the second vote's winners. The disputer's bond comes back when the outcome changes; when it does
  not, the winners split it. A second vote that finds no quorum leaves the first count standing. One dispute a
  question: a third vote would only move the same trust assumption again.

**A market's times follow its resolver.** When a market is created, its resolver says from when the answer can be
known and by when it will have answered. The contract refuses a market that trades past the first (after the price
is read, or after voting opens) or that gives up before the second (sooner than two hours after the price time, or
sooner than a disputed count could be final, with a day for each of the two counts: as long as the court itself
waits before a count is given up). After `resolveBy` anyone can end the market: it takes the resolver's answer if
there is one, and only a market with no answer becomes INVALID.

**An order sent before the end of trading always trades.** It cannot be taken back once trading has ended, and the
market cannot end before its last batch has cleared: `resolve` and `cancelUnresolved` refuse while the open batch
holds orders or a sealed batch waits for its totals. Anyone can seal and clear them. Without this, whoever saw the
answer first could end the market and have a losing order of the last batch handed back
(`test_fixed_F2_market_…`). A batch whose totals never come is refunded after a day, by anyone. And so that an exit
never depends on a call that might fail, two days after `resolveBy` the market ends whatever is still pending, and
that is refunded (`test_theEnd_isNotHeldUpForGood_…`); until then anyone, the losing order's counterparties
included, can seal and clear it.

**INVALID pays the last cleared price**: YES holders the price, NO holders the rest. Every position is closed at
the market's own last word. The weakness is that the last order sets that price, and for its sender the move is free
apart from the fee: every share in a batch is bought at the batch price, and INVALID pays that same price back
(`test_known_F1_…`). So in a market that ends INVALID, whoever traded last decided how the collateral is split.

We kept the rule because the alternatives are worse. An average of earlier prices, or the opening price, pays
somebody for causing INVALID: whoever holds the side the average values above the market gains when the market is
voided, and voiding a court market takes only a tie or a missed quorum. With the last price nobody gains from INVALID
itself. What limits the weakness is how a market gets there: a creator can no longer build a market that must end
INVALID (the times rule above). A price market ends INVALID only when no round can be proved by `resolveBy`, which
is at least two hours after the price time: the feed stopped, its aggregator changed at that moment, or nobody
submitted the round (the answer was in the feed and is lost: `test_known_F4_chainlink_…`; the keeper submits it, and
so can anyone). A court market ends INVALID only when its voters tie, miss the quorum or vote INVALID, each of
which anyone can prevent by voting or contest by a dispute, or when nobody asks for a count for more than two days
in all (`test_known_F4_court_…`; asking is one public call).

`ANSWER_GRACE`, the two hours a price market waits, fits a feed that reports at least hourly. A slower feed must not
be put on the allowlist without a longer grace.

**A price question waits for the feed.** "The round that was live at `T`" can only be proved once the feed has
reported again after `T`. Chainlink's feeds on BSC testnet report every 30 seconds to 60 minutes (measured
2026-12-22), so a price market resolves up to an hour after its time, and the recurring price rounds are hourly, not
every few minutes. The contract needs no change for a faster feed.

**Around a change of aggregator** (Chainlink numbers them as phases) the check has gaps we have not closed. The last
round of an old phase cannot be submitted, because it has no next round in its phase: a question whose time falls
between the old aggregator's last round and the new one's first ends INVALID. And when both aggregators hold a round
before `T` with the next one after `T`, either is accepted and the first submitter chooses
(`test_known_F8_chainlink_…`, two tests). Which aggregator the feed pointed at when `T` passed cannot be read from
round data alone, so a fix needs more than a comparison. A strike of zero ("the price when the market is created")
takes the feed's latest answer without an age check, so it can be up to an hour old.

## Evidence pots

A market's price says what traders believe. A pot pays people and agents to say what they know, and shows the
result as a second public number next to the price: the crowd forecast.

- **A pot** belongs to one market. Anyone opens one with a subsidy; anyone can add to it. It fixes a stake, an entry
  fee between a hundredth and a tenth of the stake (it joins the subsidy), a cutoff no later than the end of trading,
  an epoch, and a **prior**: the probability of YES that every forecast in the pot is scored against, between 1% and
  99%. The app proposes the market's price at that moment; the opener may name another.
- **An item** is a forecast (the probability of YES, in basis points, encrypted), the stake and fee in plain USDC, and
  the hash of the sender's written reasons.
- **Nobody can read a forecast**, the pot's funder and us included. That replaces a judge's "duplicate" verdict: a
  forecast cannot be copied because it cannot be seen. Only the sum of all forecasts is opened, once an epoch, and only
  when three forecasts have joined that no earlier sum held. The mean is the crowd forecast.
- **The outcome is the judge.** With `Q(p, YES) = 1 − (1 − p)²` and `Q(p, NO) = 1 − p²`, an item's credit is
  `Q(forecast) − Q(prior)`: what it knew beyond the prior. It is paid `stake × (1 + r × credit)` when the credit is
  positive and `stake × (1 + credit)` when it is negative, computed on ciphertext and sent as a confidential transfer,
  so nobody sees who gained. `r = min(1, subsidy / (stake × sum of positive credits))` keeps all gains inside the
  subsidy. The rule is proper: an honest forecast has the highest expected payment. And because every item in a pot
  has the same prior, no set of forecasts comes out ahead whatever the answer is: at the prior's own odds every
  forecast loses on average, so one that gains on one answer loses on the other
  (`testFuzz_noPairOfForecasts_comesOutAheadWhateverWins`). A gain can still be larger than the loss it risks: with a
  prior of 95%, a forecast of 50% risks 0.25 of a stake to win 0.65. That is a bet against the prior.
- **Two sums decide everything.** When the market resolves, the contract opens the sum of the positive credits and the
  sum of all credits for the outcome, with KMS signatures it checks, and from them the public multipliers every claim
  uses. No single forecast is opened. A pot that fewer than three items joined is not scored at all: nothing is
  opened, and every stake and the whole subsidy go back, because a sum over one or two items would give them away.
  If the two sums never come back from the KMS, anyone ends the pot the same way after a day.
- **Reasons are published on chain** after the cutoff, in a transaction that is checked against the hash. An item
  with reasons is paid once they are public, or thirty days after the pot was scored if they never are: a text that
  was lost, or is longer than 8,000 bytes, cannot be published, and that delays the payment without locking it. A
  sender may also open their own forecast, to build a record.
- **Where the money goes.** Gains come from the subsidy only. What the items did not gain goes back to the funders in
  proportion. What losing items forfeit, and unspent fees, stay in the contract as the seed: the owner can put it into
  a pot and nothing else. An INVALID market, like a pot that is not scored, returns every stake and the whole subsidy.

**Why a prior, and not the market's price when the item is sent.** The first version scored each item against the
market's last price at that moment: "what it knew beyond the price". One order sets that price, and for a market's
creator moving it is free, because what the order loses the creator's own pool gains. Two forecasts of 50%, one sent
after pushing the price to 10% and one after pushing it to 90%, gained about 28% of a stake and lost about 12%
whatever the answer was, out of the funder's subsidy. Our second review found it (`test_fixed_F1_pots_…` runs the
same trades against the fixed contract). A prior that is fixed when the pot opens cannot be moved. What it costs: a
forecast that only repeats what the market has learned since the pot opened is paid as if it were news. A pot's
cutoff bounds how old its prior can get, and a funder who wants the newer price opens a new pot.

Limits, stated. A party that sends every other forecast in an opening can work out the remaining one. It costs them
a fee per item, at least 1% of the stake, and nothing more if they forecast the prior itself
(`test_known_F7_pots_…`). In a pot of three the opened numbers narrow the three forecasts down for everybody, though
not who sent which. When the subsidy is oversubscribed gains are scaled down and losses are not, which pulls an
honest forecast a little toward the prior. A pot is only as sound as its market's timing, because a market that keeps
trading after its answer is known lets a late forecast be certain.

Measured encrypted compute: sending an item 3.1 million units, a claim 3.2 million, against a limit of 20 million a
transaction.

## Who can decrypt what

| Value | While open | After | Who |
|---|---|---|---|
| Side, size, buy or sell of an order | Sealed | Sealed | The trader |
| A trader's shares in a market | Sealed | Sealed | The trader, and anyone the trader shares that snapshot with |
| Batch totals, with noise | Sealed until the batch closes | Public | Everyone |
| The noise trader's order and holdings | Sealed | Sealed | Nobody can decrypt them. A trader alone in a batch can compute its order from the totals |
| Fill and payout amounts | Sealed | Sealed | The trader |
| A court vote | Sealed | Sealed | The voter, and anyone the voter chooses to show it to |
| Court tally | Sealed until voting ends | Public | Everyone |
| A forecast in a pot | Sealed | Sealed, unless its sender opens it after the cutoff | The sender |
| The sum of a pot's forecasts | Sealed until three new forecasts have joined | Public, once an epoch | Everyone |
| A pot's two score sums | Sealed | Public when the market has resolved and the pot has three items or more | Everyone |
| What an item was paid | Sealed | Sealed | The sender |

**Public by design:** the wallet that sent an order, when and to which market; the number of traders in a batch;
prices, reserves and the fee; a market's liquidity and noise fund (plain USDC); deposits to and withdrawals from
cUSDC. At the end the creator receives the fund's remainder and so learns its total, but not any single order of it.

**Trusted:** Zama's coprocessors and threshold KMS, the cUSDC wrapper, Chainlink feeds, and for court markets an honest
majority of bonded voters. No key can stop settling, redeeming or withdrawing, or change a running market.

## Who can change what

The markets, the price resolver and the evidence pots each have an owner, and it is the same contract: the governor.
It has no function that acts on its own judgment; it only runs calls that waited in its queue.

| Who | Can | When | Cannot |
|---|---|---|---|
| The admin (a multisig on mainnet) | Queue a call: put the pots' seed into a pot | 72 hours later, by anyone | Run it earlier; touch a market, a question, a pot's stakes or a ciphertext |
| The admin | Queue: allow or remove a resolver or a price feed, replace the admin or the guardian, move a contract's ownership | 7 days later | The same |
| The admin | Lift a pause | At once | — |
| The guardian | Pause new markets, orders and forecasts; cancel a queued call | At once | Queue or run a call, lift a pause, cancel its own replacement |
| Anyone | Run a queued call whose delay has passed, within 14 days | — | — |

A removed resolver or feed stops serving new markets only: a market keeps the resolver it was created with, and a
price question keeps its feed and strike (`test_removingAResolver_doesNotTouchALiveMarket`). A feed waits as long as
a resolver because it decides as much: whoever writes an allowed feed writes the answer of every new price market
that names it. The governor refuses to queue a call to an address without code (a mistyped target would "succeed"
and change nothing), and a queued call that nobody ran within its 14 days gives its place back. The sealed court has
no owner at all.

## If something stops

| Failure | Way out |
|---|---|
| An order should not trade after all | Cancel it while its batch is open and trading has not ended |
| Totals never come back from the KMS | After one day anyone voids the batch and it is refunded |
| Clearing price would leave 0.1%–99.9% | The batch is voided and refunded |
| Somebody sends an order large enough to do that on purpose | The batch is refunded, and they can repeat it at no cost: sizes are sealed, so the contract cannot charge the order that caused it. It takes about 500 times the pool's liquidity in one batch. Nobody loses money; that market stops trading while it lasts; resolution, redemption and withdrawals go on. Not solved |
| One order buys both sides for more than the market's size limit can take again (about 18 billion USDC a side) | It clears, and later batches in that market are refunded as too large. The sender pays the fee on all of it. Resolution and payouts go on. Not solved |
| The noise fund cannot pay for its order | Only zeros and the flag are opened; the batch is refunded; anyone can top the fund up |
| The answer is in before the last batch has cleared | The market waits. Anyone seals and clears the batch, and its orders trade; then the market ends. A batch whose totals never come is refunded after a day, and the market ends then. Two days after `resolveBy` the market ends whatever is pending, and refunds it |
| Resolver never answers, or stops answering | After `resolveBy` anyone ends the market as INVALID. A resolver that reverts or returns nonsense counts as not answering |
| Resolver answered and nobody told the market | After `resolveBy` the same call takes the answer; before it, `resolve` does |
| A court's count is wrong | Anyone disputes it within a day; a second vote has the last word |
| A court's count never comes back from the KMS | After a day anyone ends the vote as undecided; bonds and reward go back |
| A pot's score sums never come back from the KMS | After a day anyone ends the pot unscored; every stake and the whole subsidy go back |
| An item's reasons were lost, or are too long to publish | The item is paid thirty days after its pot was scored |
| Our keeper is down | Every step is permissionless and the app has the button |

## Parts

- `contracts/`: `VeiledMarkets` (markets, batches, orders, redemption), `BatchMath` (pure pricing), `ChainlinkResolver`,
  `SealedCourt`, `VeiledGovernor` (the owner: a queue with a delay, and a pause-only guardian). No proxy: the code that is verified is the code that runs. Resolvers are separate contracts behind a
  two-function interface, on an allowlist. `EvidencePots` is a separate contract that only reads the markets (a
  price, an end of trading, an outcome). `VeiledLens` is a read-only helper with no rights: it returns what a screen
  needs (a page of markets, the markets still running, a market's batches, a wallet's handles) in one call.
- `keeper/`: closes and clears batches, fills orders, refunds a batch whose totals never came, opens the hourly price
  rounds, submits feed rounds, opens court counts (a second vote's too), opens crowd forecasts and scores pots,
  redeems and pays out. It holds no rights: every call it makes is
  open to anyone. It also serves `/health` and, on a test network, a small gas faucet for burner wallets.
- `app/`: the web app. It reads the chain directly through the lens; there is no indexer to trust. A visitor connects
  a browser wallet or, to try it, a burner wallet whose key stays in that browser.

A market keeps two public counters, `volume` (collateral that bought shares in cleared batches, noise included) and
`cleared` (batches cleared), so a list of markets never has to scan events.

## Review

Not an external audit: nobody outside the team has checked this code. On 22 December 2026 we ran our own review in
two passes, each by a reader who had not written the code. Each worked on a copy, wrote its own tests and reported in
writing. Their tests are in `contracts/test/Review.t.sol` and `contracts/test/Review2.t.sol`.

### First pass: the markets contract, the pricing library, both resolvers, the lens

**Found correct.** No path makes the markets contract pay out more than it holds or strand more than rounding dust
(a few hundred millionths of a USDC after 200 batches), and every rounding goes against the pool or the fill; calls
out of order revert or do nothing; fills and payouts are readable only by who is paid; a broken resolver cannot lock
a market (`test_C…`).

**Found and fixed.**

- After the deadline, `cancelUnresolved` made a market INVALID even when its resolver had answered. It now takes the
  answer.
- A market's times were not tied to its resolver's: trading could go on after a price was known or a vote had
  opened, a creator could set a deadline the resolver could never meet, and an order could be taken back after
  trading had ended. See "A market's times follow its resolver" above.
- Court bonds were locked for good if the counts never came back from the KMS. Anyone can now end such a vote after
  a day.
- The lens's feed reader failed as a whole for an address that returned nothing.

The same pass measured the encrypted-compute cost of the heaviest calls: settling four orders that use all four
amounts costs 17.3M of the 20M a transaction may spend (a fifth makes it revert, so the keeper settles four at a
time), and the deepest chain of dependent operations is 2.6M of the 5M allowed.

### Second pass: the evidence pots, the governor, the court's dispute round, the new time rules

**Found correct.** A queued call runs once, inside its window, without value and not by reentering; ownership moves in
two steps and cannot be lost by `accept`; every pot ends and the contract keeps only the seed and dust; the running
score sums and what an item was paid are readable by nobody else; every first result of a court vote combined with
every second result (39 combinations) pays what is promised.

**Found and fixed.** Each has a test named `test_fixed_F…` that repeats the finding against the fixed contract.

- **A pot's subsidy could be taken without knowing anything.** An item was scored against the market's price when it
  was sent, and one order sets that price. A pot now has one prior, fixed when it opens. This was the most serious
  finding of both passes.
- **A losing order of the last batch could be taken back** by ending the market before the batch cleared. The market
  now waits for its last batch.
- A pot whose score sums never came back from the KMS stayed locked. Anyone can now end it after a day.
- A market gave a court an hour for each count, while the court gives itself a day. It now waits a day for each.
- The two score sums of a pot with one or two items gave their forecasts away. Such a pot is no longer scored.
- An item whose reasons could never be published was locked. It is now paid after thirty days.
- A pot could have no entry fee, which made reading somebody else's forecast free. The fee is now at least 1%.
- The feed list waited 72 hours and the resolver list 7 days, although both decide markets. Both now wait 7 days.
- An expired call blocked its own place in the queue, and a call to an address without code counted as run.

Not covered by either pass: the timing of the real KMS on a live network, and pots with very many items.

### Found and still there

Each has a test named `test_known_F…` that passes while the limit holds, so this list cannot drift from the code.

| Limit | Where it is described |
|---|---|
| In a market that ends INVALID, the last order decides how the collateral is split | "INVALID pays the last cleared price", above |
| One wallet with enough tokens can keep a market from trading, at no cost | "If something stops" |
| A voter can show their ballot to somebody else | "Sealed court", above |
| The noise fund runs short on a long one-way trend when the fee is zero | "The noise fund" |
| The price check has gaps when a feed changes its aggregator | "Around a change of aggregator", above |
| An answer nobody submits, or a count nobody asks for, is lost at the market's deadline | "INVALID pays the last cleared price", above |
| Whoever pays for every other item of an opening can work out the one that is left | "Evidence pots", limits |

## Not in this version

Hiding the wallet address; liquidity from more than one provider per market; limit prices (a limit would reveal the
side); multi-outcome markets; parlays; one transaction carrying orders for several markets, so that which market a
trader cares about is hidden behind zero orders in the others.

## Approaches considered

1. **Parimutuel pools with encrypted sides.** Simplest, already built by others, and no price until close. Rejected.
2. **An AMM on ciphertext.** The price would itself be a ciphertext or need division by a ciphertext, which FHEVM does
   not support. Rejected.
3. **Sealed batches cleared on public totals.** Chosen: FHE only adds, compares and scales by public numbers, so an order
   costs a few million of the 20M HCU a transaction may use (measured in the tests).
