# Submission pack: BNB Privacy Hackathon, Zama track

Everything the HackQuest form asks for, ready to paste. Lines marked **TODO** need a link that exists only after
deployment or upload.

## The four links

| Field | Value |
|---|---|
| Codebase | https://github.com/mdlog/veiled-markets-bnb |
| Website | **TODO** live app URL |
| X post | **TODO** URL of the thread below, once posted |
| Video pitch | **TODO** URL of the 3-minute video |

## Project name

Veiled Markets

## One line

Public prices, sealed orders: a prediction market on BNB Chain where everyone sees the odds and nobody sees your bet.

## Description (short, about 100 words)

Veiled Markets is a prediction market on BNB Smart Chain built on Zama's FHEVM. An order is four encrypted amounts, so
its side, size and direction are hidden. Orders are collected in short batches; a noise fund adds a random encrypted
order; only the batch's totals are decrypted, and the whole batch clears at one public price. There is nothing to front-run
inside a batch, the odds stay live, and each trader's shares and payouts remain encrypted to them alone. Markets
resolve from Chainlink price feeds checked on chain, or by a sealed court of bonded voters whose ballots are encrypted
and whose count can be disputed. Evidence pots pay sealed forecasts by how much they knew beyond a fixed prior, and
show the crowd's forecast next to the price.

## Description (long)

**Problem.** A public prediction market publishes every bet: wallet, side, size, time. Bots copy it in the same block,
large traders are front-run, and anyone can read what a person or a fund believes. The existing confidential designs
answer by hiding the pool until the market closes, which also hides the price, the one thing a prediction market
exists to produce.

**What we built.** A market that keeps the price public and seals everything else.

- _Sealed orders._ One order carries four `euint64` ciphertexts (buy YES, buy NO, sell YES, sell NO) under one input
  proof. An observer cannot tell a buy from a sell or YES from NO. An order the wallet cannot fund becomes an order
  of zero, so even a failure reveals nothing.
- _Batch clearing._ Orders join a batch of a few seconds. At the close the contract sums the ciphertexts, adds the
  noise fund's random order (`FHE.randEuint64`), and marks three totals and a "fund empty" flag publicly decryptable. Anyone submits the
  decrypted totals with the KMS signatures; the contract verifies them (`FHE.checkSignatures`) and solves a single
  clearing price for the batch.
- _Encrypted fills._ The batch stores four public multipliers. Each order is filled on ciphertext by multiplying with
  them, so shares and proceeds never appear in clear. Only the trader can decrypt them, and can share a snapshot with
  one address of their choice (an auditor, a tax tool).
- _Measured privacy._ We simulated what the three noisy totals reveal about a lone order and show the result in the
  app as a meter while the user types: at 10% of the blur an observer's best guess at the side is right 63% of the
  time and the totals prove it 4% of the time.
- _Resolution without an operator._ A Chainlink resolver that accepts only the feed round that was the latest at the
  resolve time, and a sealed court: equal bonds, encrypted ballots, only the two counts opened, winners split the
  losers' bonds. A count is not the last word: for a day anyone can dispute it with a bond, and a second vote at
  twice the bond decides. A market's times are tied to its resolver's, so nobody trades after the answer is known.
- _Evidence pots: sealed forecasts._ Anyone can fund a pot on a market. A forecaster stakes, and sends an encrypted
  probability with the hash of their reasons. Nobody can read a forecast, so nobody can copy one; only the mean is
  opened, once at least three new forecasts have joined. When the market resolves, a quadratic scoring rule pays each
  forecast on ciphertext for what it knew beyond the pot's prior, and gains never exceed the subsidy. The prior is
  fixed when the pot opens, so nobody can move the number they are scored against.
  There is no judge, human or AI: the outcome is the judge.
- _No owner key._ Every owner power sits behind a governor contract: a queue with a 72-hour delay (7 days for the
  lists of resolvers and price feeds and for its own roles), which anyone can execute, and a guardian that can only pause new entries.
  No key can pause an exit, name a winner or touch a running market.

**Confidentiality design, in one table.** See the README: for every value, whether it is encrypted while the market
runs and afterwards, and exactly who can decrypt it. Wallet addresses are public and the app says so.

**Why it is ready to grow.** 167 contract tests including stateful solvency fuzzes and measured encrypted-compute
budgets per call; every keeper step is a public function with a button in the app; every failure (keeper down,
decryption late, noise fund empty, resolver silent, a count that never comes) has a refund path that needs no admin.
`docs/MAINNET-READINESS.md` applies the written production standard of our earlier Solana project to this build, row
by row: what is met and by which test, what is partly there, what is open. We ran our own review of the contracts in
two passes, fixed what they found, and list the limits that remain in the design document, each with a test that holds
while the limit does. It has not been audited by anyone outside the team, and says so.

**Stack.** Solidity 0.8.27, `@fhevm/solidity`, OpenZeppelin Confidential Contracts (ERC-7984), Chainlink data feeds,
Foundry; TypeScript keeper with viem and `@zama-fhe/sdk`; React and Vite app with the same SDK in the browser.

## How it uses Zama

| Zama piece | Where |
|---|---|
| `externalEuint64` inputs with one proof | `placeOrder`: four amounts per order |
| `FHE.select` with `FHE.le` / `FHE.ge` / `FHE.eq` | Orders never revert on hidden values: unfunded or oversold orders become zero |
| `FHE.randEuint64` | The noise fund's random order in every batch |
| `FHE.makePubliclyDecryptable` + `FHE.checkSignatures` | Opening only the batch totals, the court counts, the mean of the forecasts and the two sums that score a pot, verified on chain |
| `euint8` ballots, `euint32` forecasts | A court vote and an evidence item are one small ciphertext each; the scoring rule runs on the forecast's ciphertext |
| `euint128` multiply and shift | Filling each order with the batch's public multipliers |
| ACL (`allow`, `allowThis`, `allowTransient`) | Shares readable by their owner only; `grantView` shares a snapshot |
| ERC-7984 confidential token (cUSDC) | Collateral in and payouts out are encrypted transfers |
| `@zama-fhe/sdk` in the browser and in Node | Encrypting orders, user decryption with one permit, public decryption in the keeper |

## Video script (3 minutes)

| Time | On screen | Voice |
|---|---|---|
| 0:00 | A block explorer page of an ordinary prediction market trade: wallet, side, amount | "On a normal prediction market, this is what the world sees of your bet. Your wallet, your side, your size. Bots copy it. Whales get front-run." |
| 0:15 | Landing page: "Public prices. Sealed orders." | "Veiled Markets keeps the one thing a market must publish, the price, and seals the rest, using Zama's fully homomorphic encryption on BNB Chain." |
| 0:30 | Connect wallet, get test USDC, shield into cUSDC | "I shield test USDC into confidential USDC. From here on, my balance is a ciphertext." |
| 0:45 | A market page: live price chart, the batch strip counting down | "The odds are public and live. Trading happens in short batches." |
| 1:00 | Type an amount: the privacy meter moves; submit | "I buy YES. The meter tells me what an observer could infer from an order this size. My browser encrypts four numbers: buy YES, buy NO, sell YES, sell NO. The chain cannot tell which one is not zero." |
| 1:20 | "What the chain sees" panel: four handles next to the revealed amounts | "On the left, what the chain has: four handles. On the right, what only I can decrypt." |
| 1:35 | The batch seals; totals appear; one price; the chart moves | "The batch closes. The contract adds a random encrypted order from the market's noise fund, and only the batch's totals are decrypted, with a proof checked on chain. Everyone in the batch gets the same price, so there is nothing to front-run." |
| 1:55 | Position panel: sealed shares, then Reveal | "My shares arrive encrypted. One signature, and I see them. Nobody else can." |
| 2:05 | The explorer page of that order transaction: only ciphertext | "And this is what the explorer shows of that trade." |
| 2:10 | The crowd forecast next to the price; sending a sealed forecast | "Next to the price, a second number: the crowd's forecast. Anyone stakes and sends a sealed probability. Nobody can read it or copy it; only the mean is opened, and the outcome pays whoever knew more than the number the pot started from." |
| 2:25 | A court market: encrypted ballot, the count, the dispute window | "Markets settle without us. A Chainlink feed checked on chain, or a sealed court: bonded voters, encrypted ballots, only the count is opened, and for a day anyone can dispute it." |
| 2:40 | Redeem; unshield | "The market resolves, I redeem, the payout is an encrypted transfer, and I unshield when I choose." |
| 2:50 | The readiness document and the table "Who can decrypt what" | "Every value and who can read it is in one table, and every gap to mainnet is in another. A hundred and sixty-seven contract tests, no owner key, a refund path for every failure. Veiled Markets: public prices, sealed orders." |

## X thread

1/ On a prediction market, your bet is a public record: wallet, side, size, time. Bots copy it. Whales get front-run.

We built Veiled Markets for the @BNBCHAIN Privacy Hackathon on @zama's FHEVM: public prices, sealed orders. 🧵

2/ An order is four encrypted numbers: buy YES, buy NO, sell YES, sell NO. Three are zero. The chain cannot tell
which, so side, size and direction are all hidden.

3/ Orders clear in short batches. The contract sums the ciphertexts, a noise fund adds a random encrypted order, and
only the batch's totals are decrypted, with KMS signatures verified on chain. One price for everyone in the batch: nothing
to front-run.

4/ The price stays live and public, because the price is the product. Your shares, fills and payouts stay encrypted,
readable by you alone, or by one address you choose to share a snapshot with.

5/ We measured what the noisy totals leak and put it in the UI: a meter that tells you, as you type, how well an
observer could guess your side. At 10% of the blur: right 63% of the time, provable 4%.

6/ Resolution needs no operator: Chainlink feeds checked on chain, or a sealed court where bonded voters cast
encrypted ballots and only the count is opened. For a day anyone can dispute a count; a second vote at twice the bond
has the last word.

7/ Evidence pots: stake, and send a sealed forecast. Nobody can read it, so nobody can copy it. Only the crowd's mean
is opened, next to the price. When the market resolves, the outcome pays whoever knew more than the pot's fixed prior.
No judge, human or AI.

8/ No owner key. Every setting waits 3 to 7 days in a public queue; a guardian can pause new orders or cancel a
queued change, nothing else. Nobody can pause a withdrawal or name a winner.

9/ Honest about the limits: wallet addresses are public. This is confidentiality of positions, not anonymity. It is
not audited. Every value and who can decrypt it is in one table; every gap to mainnet is in another.

10/ Live on BNB Smart Chain testnet: **TODO link**
Code, tests, design notes: https://github.com/mdlog/veiled-markets-bnb
Demo: **TODO link**

#BNBChain #FHE #Zama #PredictionMarkets

## Judge questions we expect

**Why not hide the price too?** A market without a price is a sealed pool. Hiding it removes front-running and removes
the reason to look at the market. Batches remove front-running and keep the price.

**What does an observer learn from the totals?** Three numbers per batch that include a random order nobody can
decrypt. The table in the README gives the measured inference for a lone order; more traders in a batch hide each
other further.

**Can the noise be removed by the market creator?** No. The creator funds it but cannot decrypt its order, its shares
or its cash. At the very end the creator receives the fund's remainder and so learns one total over the market's
whole life.

**What if the keeper disappears?** Every step is a public function and the app has a button for each. If decryption
never arrives, anyone refunds the batch after a day.

**Who can pause, and what does a pause stop?** The governor's guardian, and only new markets, orders and forecasts.
Cancelling, clearing, resolving, redeeming and withdrawing run while paused. Lifting a pause is the admin's; every
other setting waits 72 hours or 7 days in a queue anyone can read and execute. On testnet both roles are the
deployer's key; on mainnet the admin is a multisig.

**What if a market cannot be decided?** It ends INVALID and pays YES holders the last cleared price and NO holders the
rest. The last order sets that price, which we say openly; the design document explains why an average would be worse
(it pays somebody for causing INVALID) and what limits it (a creator cannot build a market that must end INVALID).

**Has it been audited?** No. We ran our own review in two passes and fixed what they found. The worst two: a pot scored
forecasts against a price that one order can set, so its subsidy could be taken without knowing anything (now a prior
fixed when the pot opens), and ending a market handed back a losing order of its last batch (now the market waits for
that batch). The limits that remain are listed in the design document, each with a test. An external audit is the first
item on the path to mainnet.

**What stops vote buying in the court?** Not secrecy alone: a voter can show their own ballot. Bonds, the dispute
round and the second vote's doubled bond do. A registry of voters is open work.

**Why no AI judge for evidence?** Our Solana build has one, and its own standard lists what is wrong with it for real
money: one judge run by the operator, no appeal, an operator that reads items first. Sealed forecasts need no judge.

**Why Chainlink "round that was the latest at T"?** So that nobody chooses a convenient round. The contract checks the
submitted round is at or before T and the next one is after it.

**How expensive is the encrypted computation?** Measured in tests against the network's limit of 20,000,000 units per
transaction: placing an order 3.2 to 6.9 million, sealing a batch 7.8 million, filling one order up to 4.3 million,
which is why a transaction fills at most four orders.
