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
   for, or a sale of shares they do not hold, silently becomes zero.
3. **Batch.** Orders join the market's open batch. Its clock starts with the first order, so others have time to join.
   Once it is old enough anyone can seal it. The contract then adds the noise fund's own random order and marks three
   totals for decryption: collateral buying YES, collateral buying NO, and net YES sold (YES sold minus NO sold).
4. **Clear.** Anyone submits the three totals with the KMS signatures. The contract computes one price for everybody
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
a batch and it does not run dry: in a simulation of 1,500 batches under four price paths (flat at 50%, flat at 10%,
a trend to 97%, jumps between 20% and 80%), 25 runs each, a fund of `6B` never failed to pay for its order.

If it ever cannot pay, the batch's totals are replaced by zeros before they are opened and the batch is refunded.
Totals without noise are never decrypted.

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

## Resolution

A market names its resolver when it is created:

- **Chainlink price.** "BTC above X at time T". Anyone submits the round that was live at `T`; the contract checks that
  the next round is later. No votes, no operator.
- **Sealed court.** Voters post an equal bond and an encrypted vote (YES, NO or INVALID). Only the counts are opened,
  when voting ends. Nobody can copy an earlier vote or show a buyer how they voted before the count, and no single
  ballot is ever opened. The winning side splits the whole pot (all bonds plus any reward) as a confidential transfer,
  so who won is not visible. Below the quorum, or on a tie, everybody is refunded and the market is INVALID.
- **A count can be disputed.** For 24 hours after a count, anyone can post a bond of twice what the voters bonded
  (at least two quorums' worth, at most a ceiling, so a large vote cannot price a dispute out). That opens a second
  vote at once, at twice the bond per voter, for at least as long as the first. Its count is the last word, and the
  market takes no answer before it. The first vote's pot goes to its voters who agree with the last word; if nobody
  did, it goes to the second vote's winners. The disputer's bond comes back when the outcome changes; when it does
  not, the winners split it. A second vote that finds no quorum leaves the first count standing. One dispute a
  question: a third vote would only move the same trust assumption again.

INVALID pays YES holders the last price and NO holders the rest.

**A price question waits for the feed.** "The round that was live at `T`" can only be proved once the feed has
reported again after `T`. Chainlink's feeds on BSC testnet report every 30 seconds to 60 minutes (measured
2026-12-22), so a price market resolves up to an hour after its time, and the recurring price rounds are hourly, not
every few minutes. The contract needs no change for a faster feed.

## Evidence pots

A market's price says what traders believe. A pot pays people and agents to say what they know, and shows the
result as a second public number next to the price: the crowd forecast.

- **A pot** belongs to one market. Anyone opens one with a subsidy; anyone can add to it. It fixes a stake, an entry
  fee of at most a tenth of the stake (it joins the subsidy), a cutoff no later than the end of trading, and an epoch.
- **An item** is a forecast (the probability of YES, in basis points, encrypted), the stake and fee in plain USDC, and
  the hash of the sender's written reasons. The contract notes the market's price at that moment: the item's baseline.
- **Nobody can read a forecast**, the pot's funder and us included. That replaces a judge's "duplicate" verdict: a
  forecast cannot be copied because it cannot be seen. Only the sum of all forecasts is opened, once an epoch, and only
  when three forecasts have joined that no earlier sum held. The mean is the crowd forecast.
- **The outcome is the judge.** With `Q(p, YES) = 1 − (1 − p)²` and `Q(p, NO) = 1 − p²`, an item's credit is
  `Q(forecast) − Q(baseline)`: what it knew beyond the price. It is paid `stake × (1 + r × credit)` when the credit is
  positive and `stake × (1 + credit)` when it is negative, computed on ciphertext and sent as a confidential transfer,
  so nobody sees who gained. `r = min(1, subsidy / (stake × sum of positive credits))` keeps all gains inside the
  subsidy. The rule is proper: an honest forecast has the highest expected payment, and two forecasts on both sides of
  the price never come out ahead (`testFuzz_forecastingBothSides_neverComesOutAhead`).
- **Two sums decide everything.** When the market resolves, the contract opens the sum of the positive credits and the
  sum of all credits for the outcome, with KMS signatures it checks, and from them the public multipliers every claim
  uses. No single forecast is opened.
- **Reasons are published on chain** after the cutoff, in a transaction that is checked against the hash. An item
  with reasons is paid only once they are public. A sender may also open their own forecast, to build a record.
- **Where the money goes.** Gains come from the subsidy only. What the items did not gain goes back to the funders in
  proportion. What losing items forfeit, and unspent fees, stay in the contract as the seed: the owner can put it into
  a pot and nothing else. An INVALID market returns every stake and the whole subsidy.

Limits, stated: a party that sends every other forecast in an opening can work out the remaining one (it costs them
the fees, and their own forecasts are scored too); when the subsidy is oversubscribed gains are scaled down and
losses are not, which pulls an honest forecast a little toward the price; a pot is only as sound as its market's
timing, because a market that keeps trading after its answer is known lets a late forecast be certain.

Measured encrypted compute: sending an item 3.1 million units, a claim 3.2 million, against a limit of 20 million a
transaction.

## Who can decrypt what

| Value | While open | After | Who |
|---|---|---|---|
| Side, size, buy or sell of an order | Sealed | Sealed | The trader |
| A trader's shares in a market | Sealed | Sealed | The trader, and anyone the trader shares that snapshot with |
| Batch totals, with noise | Sealed until the batch closes | Public | Everyone |
| The noise trader's order and holdings | Sealed | Sealed | Nobody |
| Fill and payout amounts | Sealed | Sealed | The trader |
| A court vote | Sealed | Sealed | The voter |
| Court tally | Sealed until voting ends | Public | Everyone |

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
| The admin (a multisig on mainnet) | Queue a call: allow or remove a feed, put the pots' seed into a pot | 72 hours later, by anyone | Run it earlier; touch a market, a question, a pot's stakes or a ciphertext |
| The admin | Queue: allow or remove a resolver, replace the admin or the guardian, move a contract's ownership | 7 days later | The same |
| The admin | Lift a pause | At once | — |
| The guardian | Pause new markets, orders and forecasts; cancel a queued call | At once | Queue or run a call, lift a pause, cancel its own replacement |
| Anyone | Run a queued call whose delay has passed, within 14 days | — | — |

A removed resolver or feed stops serving new markets only: a market keeps the resolver it was created with, and a
price question keeps its feed and strike (`test_removingAResolver_doesNotTouchALiveMarket`). The sealed court has no
owner at all.

## If something stops

| Failure | Way out |
|---|---|
| An order should not trade after all | Cancel it while its batch is open |
| Totals never come back from the KMS | After one day anyone voids the batch and it is refunded |
| Clearing price would leave 0.1%–99.9% | The batch is voided and refunded |
| The noise fund cannot pay for its order | Nothing is opened; the batch is refunded; anyone can top the fund up |
| The market ends with orders not yet cleared | They are refunded |
| Resolver never answers | After its grace period anyone cancels the market as INVALID |
| A court's count is wrong | Anyone disputes it within a day; a second vote has the last word |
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
