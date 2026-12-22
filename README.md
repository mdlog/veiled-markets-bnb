# Veiled Markets on BNB Chain

**Public prices. Sealed orders.** A prediction market on BNB Smart Chain where everyone sees the odds move and nobody
sees who bet what, how much, or on which side. Built on Zama's FHEVM for the BNB Privacy Hackathon (Zama track:
Confidential Onchain Finance).

| | |
|---|---|
| Live app | _added at deployment_ |
| Network | BNB Smart Chain testnet (chain 97) |
| Contracts | see [Deployed contracts](#deployed-contracts) |
| Design | [docs/DESIGN.md](docs/DESIGN.md) |
| Demo video | _added at submission_ |

## The problem

On a public prediction market every order is a public record: the wallet, the side, the size and the moment. That
record is copied by bots within the same block, it is read by anyone who wants to know what a fund, an insider or a
neighbour believes, and it lets a large trader be front-run on the way in and on the way out.

Hiding everything is the easy answer and the wrong one. A market that publishes no price until it closes is a sealed
pool, not a market: nobody can read the odds and nobody can trade on news. The price is the product.

## What this does

- **An order is four encrypted numbers:** collateral to buy YES, collateral to buy NO, YES shares to sell, NO shares
  to sell. Three of them are usually zero. The chain cannot tell which, so side, size and direction are all hidden.
- **Orders are collected in short batches.** When a batch closes, the contract adds up the ciphertexts, the market's
  **noise fund** adds a random encrypted order of its own, and only the batch's totals are decrypted, publicly and with a
  proof from Zama's key management network.
- **The batch clears at one price** that every order in it receives. There is no first or last inside a batch, so
  there is nothing to front-run, and the new price is public the moment the batch clears.
- **Each order is filled on ciphertext** with the batch's public multipliers. Shares, fills and payouts stay
  encrypted and only their owner can decrypt them.
- **Markets resolve without a trusted operator:** from a Chainlink price feed checked on chain, or by a **sealed
  court** where bonded voters cast encrypted ballots and only the two counts are opened. A court's count can be
  disputed for a day; a second vote, at twice the bond, then has the last word.
- **No key acts at once.** The contracts' owner is a queue: a change waits in public, 7 days for who or what may
  resolve markets and at least 72 hours for anything else, and a separate guardian key can only stop new orders. No key can stop anyone from leaving.
- **Information is paid for, with no judge.** In an **evidence pot** an agent or a person stakes a sealed forecast (an
  encrypted probability) with the hash of their written reasons. Nobody can read a forecast, so nobody can copy one;
  only the crowd's mean is opened. At the result each forecast is paid by a scoring rule computed on ciphertext against
  a prior that is fixed when the pot opens, and the reasons are published on chain.

## Who can decrypt what

| Value | While the market runs | Afterwards | Who can read it |
|---|---|---|---|
| Side, size, buy or sell of an order | Encrypted | Encrypted | The trader |
| A trader's shares | Encrypted | Encrypted | The trader, and anyone the trader shares a snapshot with |
| Fill and payout amounts | Encrypted | Encrypted | The trader |
| Batch totals (noise included) | Encrypted until the batch closes | Public | Everyone |
| The noise fund's order, shares and cash | Encrypted | Encrypted | Nobody (a trader alone in a batch can work its order out from the totals) |
| A court ballot | Encrypted | Encrypted | The voter |
| The court's two counts | Encrypted until voting ends | Public | Everyone |
| A forecast in an evidence pot | Encrypted | Encrypted | Its sender; everyone, if the sender opens it after the cutoff |
| The sum of a pot's forecasts | Encrypted until three new ones have joined | Public | Everyone |
| What a forecast was paid | — | Encrypted | Its sender |
| The reasons behind a forecast | A hash | Public once published | Everyone |

**Public by design, and said so in the app:** the wallet that sent an order, when, and to which market; how many
traders a batch has; prices, reserves and the fee; a market's liquidity and the size of its noise fund; shielding
USDC into cUSDC and unshielding it. This is confidentiality of positions, not anonymity of wallets.

**How much the noise hides.** A batch's totals include a random order of up to the market's _blur_ `B` on each side.
For a lone order of size `s` in a batch, measured by simulation ([docs/DESIGN.md](docs/DESIGN.md#the-noise-fund)):

| Order size `s / B` | An observer's best guess at the side is right | The totals prove the side |
|---|---|---|
| 5% | 57% of the time | 1% of the time |
| 10% | 63% | 4% |
| 20% | 75% | 16% |
| 50% | 96% | 75% |
| 100% | 100% | 100% |

The app shows this as a meter while you type an amount and suggests splitting a large order across batches. More
traders in a batch hide each other further; the table is the worst case of one trader alone.

**Trusted:** Zama's coprocessors and threshold key management network, the cUSDC wrapper, Chainlink's feeds, and for
court markets an honest majority of bonded voters (in a disputed market, of the second vote's). The contracts' owner
is the governor: its admin can queue a change of the resolver or feed allowlist that takes effect days later and only
for new markets, and its guardian can pause new orders and new markets. Nobody can stop anyone from cancelling, being
filled, redeeming or withdrawing, change a running market, or read a ciphertext that is not theirs. On testnet both
keys are the deployer's; on mainnet the admin is a multisig.

## How it works

```
 trader                       VeiledMarkets                       Zama network               keeper (anyone)
   │ encrypt 4 amounts in the browser │                                 │                          │
   ├─ placeOrder(ciphertexts, proof) ─▶ take cUSDC (encrypted transfer)  │                          │
   │                                  │ add to the batch's encrypted totals                         │
   │                                  │◀──────────────── sealBatch() ───────────────────────────────┤
   │                                  │ add the noise fund's random order                           │
   │                                  │ mark 3 totals publicly decryptable ─▶ decrypt + sign        │
   │                                  │◀──────────── clearBatch(totals, signatures) ────────────────┤
   │                                  │ check signatures, solve one price, store 4 multipliers      │
   │                                  │◀──────────────── settle(traders) ───────────────────────────┤
   │                                  │ fill = order × multiplier, on ciphertext                    │
   │◀─ decrypt own shares (one signed permit) ──────────────────────────┤                          │
```

The price is the batch auction of a constant-product pool over complete sets (one YES plus one NO is always worth one
unit of collateral): the single price at which the pool is willing to take the whole batch. `BatchMath.sol` solves it
by bisection and rounds every division against the trader and for the pool, so the pool can never owe more than it
holds; a stateful fuzz test checks that across random sequences of orders, cancels, voided batches and resolutions.

Nothing a transaction does depends on a hidden value: an order that asks for more than the wallet holds becomes an
order of zero instead of reverting, so a failed transaction never leaks a balance.

### If something stops

| What stops | What happens |
|---|---|
| The keeper | Every keeper step is an ordinary public function. The app shows a button for each. |
| The decryption network, for a day | Anyone voids the sealed batch; every order in it is refunded in full. |
| The noise fund runs dry | The batch is voided and refunded instead of clearing without cover. Anyone can top the fund up. |
| A price leaves the 0.1% to 99.9% range | That batch is voided and refunded. |
| The answer is in, but a batch has not cleared | The market waits. Anyone seals and clears the batch, so an order sent in time always trades and nobody can take a losing one back. |
| The resolver never answers | After `resolveBy` anyone ends the market as INVALID; shares pay out at the last cleared price. |
| The contract is paused | No new orders, markets or forecasts. Cancelling, filling, redeeming, claiming and withdrawing keep working. |
| A court's voters got it wrong | For a day after the count anyone can dispute it with a bond; a second vote decides, and pays whoever was right in both votes. |

## What is in this repository

| Path | What |
|---|---|
| `contracts/src/VeiledMarkets.sol` | Markets, sealed orders, batches, the noise fund, fills, payouts |
| `contracts/src/BatchMath.sol` | The clearing price and the fill multipliers, in clear integers |
| `contracts/src/resolvers/ChainlinkResolver.sol` | "Is the price above the strike at time T?", checked on chain |
| `contracts/src/resolvers/SealedCourt.sol` | Bonded voters, encrypted ballots, only the counts opened; a dispute window and a second vote |
| `contracts/src/VeiledGovernor.sol` | The owner of the other contracts: a public queue with a delay, and a guardian that can only pause |
| `contracts/src/EvidencePots.sol` | Sealed, staked forecasts on a market: a public crowd forecast, payment by a scoring rule on ciphertext |
| `contracts/src/VeiledLens.sol` | Read-only helper: one call per screen |
| `contracts/test/` | 167 tests: unit, fuzz, stateful solvency fuzzes, measured encrypted-compute cost, and the tests of our own two review passes (`Review.t.sol`, `Review2.t.sol`) |
| `keeper/` | The service that seals, clears, fills and resolves (TypeScript, viem, Zama SDK) |
| `app/` | The web app (React, Vite, viem, Zama SDK): trading, the sealed court with its disputes, evidence pots with the crowd forecast, a page that shows who can change what and the governor's queue, and a button for every keeper step |
| `scripts/local.sh` | A complete local chain in one command |
| `docs/DESIGN.md` | The mechanism, the measurements behind it, and the approaches that were rejected |
| `docs/MAINNET-READINESS.md` | A production standard applied row by row: what is met, by which test, and what is open |

## Run it locally

You need Foundry and Node 22.

```sh
# 1. a local chain with the cleartext FHEVM stack, the contracts, mock USDC and mock price feeds
anvil --chain-id 31337 --prune-history      # in its own terminal; without the flag it writes gigabytes of old states
(cd contracts && npm ci)
scripts/local.sh

# 2. the keeper: seals, clears, fills, resolves; keeps an hourly price round open
(cd keeper && npm install && PRICE_ROUNDS=1 npm start)

# 3. the app, against that chain
(cd app && npm install && VITE_API=chain VITE_NETWORK=local npm run dev)
```

On a local node the app's burner wallet is funded by the node, so no browser wallet is needed. `npm run dev` without
`VITE_API=chain` runs the app on an in-memory mock, for design work.

## Deploy to BNB Smart Chain testnet

```sh
# the deployer's key in ~/.veiled-markets-bnb/keeper.key (chmod 600), with a little test BNB
scripts/deploy-testnet.sh                   # deploys, verifies every source on Sourcify, writes deployments/97.json
(cd keeper && NETWORK=bsc-testnet npm run seed)      # the first markets
(cd keeper && NETWORK=bsc-testnet PRICE_ROUNDS=1 npm start)
```

`ADMIN` and `GUARDIAN` name the governor's two roles (both default to the deployer) and `COURT_DISPUTE_WINDOW` the
seconds a court count can be disputed (default a day). The keeper falls back over three public RPC endpoints; put
your own first with `RPC_URL`.

### Host the demo

Both parts are containers. Build them after the deployment, so that `contracts/deployments/97.json` is in the image.

```sh
# the keeper (build context: the repository root); its key comes from the host's secret store, never from the image
docker build -f keeper/Dockerfile -t veiled-keeper .
docker run -p 8787:8787 -e KEEPER_KEY -e PRICE_ROUNDS=1 -e DEMO_TRADER=1 -e FAUCET=1 veiled-keeper

# the web app, pointed at the keeper's faucet for burner wallets
docker build -t veiled-app --build-arg VITE_FAUCET_URL=https://<keeper host>/faucet app
docker run -p 8080:8080 veiled-app
```

The app's server sends the two cross-origin isolation headers the encryption runtime needs, and the content security
policy. On a static host instead, `app/vercel.json` sends the same headers; build with
`VITE_API=chain VITE_NETWORK=bsc-testnet`.

## Tests

```sh
(cd contracts && forge test)                # 167 tests; the first build takes a few minutes (via-IR)
(cd keeper && npm run e2e)                  # local chain: a price market with an evidence pot, a disputed court market
(cd app && npm test)                        # components, the privacy meter, the mock's batch engine
```

The contract tests run on Zama's cleartext mock with `isolate = true`, so every call is its own transaction: the
per-transaction limit on encrypted computation and the transaction-scoped permissions behave as on chain. One test
deploys the real contract and fails if it grows past the 24,576-byte limit.

## Deployed contracts

BNB Smart Chain testnet. _Filled in at deployment from `contracts/deployments/97.json`._

It uses Zama's confidential USDC on that network (`cUSDCMock`, an ERC-7984 wrapper of a test USDC anyone can mint) and
Chainlink's BTC, ETH and BNB price feeds.

## Path to mainnet

[`docs/MAINNET-READINESS.md`](docs/MAINNET-READINESS.md) applies the production standard of our Solana project to this
build, row by row: what is met and by which test, what is partly there, and what is open. In short, what would have
to be true before real money, in order:

1. **An external audit.** The code is tested and fuzzed, not audited.
2. **A production token.** The contract takes any ERC-7984 wrapper at construction; mainnet needs a wrapper of real
   USDC or USDT with its own audit.
3. **Zama mainnet relayer access.** The mainnet relayer needs an API key and must be proxied by a backend; on testnet
   the browser talks to it directly.
4. **A multisig as the governor's admin.** The queue, its delays and the pause-only guardian are in place and
   tested; on testnet both keys are still the deployer's.
5. **Keeper redundancy.** Every step is public, so more than one independent keeper can run; fees could reward them.
   One keeper already survives the loss of an RPC provider.
6. **Limits found in testing:** a transaction fills at most four orders (encrypted-compute limit), so a very large
   batch is filled over several transactions; the core contract has about 0.7 KB of code size left.

## What is reused and what is new

The **interface design** (colours, typography, layout, the landing page's structure) is adapted from our own earlier
project, Veiled Markets on Solana. Everything that runs is new and written for this hackathon: the contracts, the
batch mechanism and its pricing, the noise fund, both resolvers, the keeper, the app's data layer and every screen's
content.

Dependencies: [`@fhevm/solidity`](https://github.com/zama-ai/fhevm) and
[`@zama-fhe/sdk`](https://github.com/zama-ai/sdk) (Zama),
[OpenZeppelin Contracts and Confidential Contracts](https://github.com/OpenZeppelin/openzeppelin-confidential-contracts),
[Chainlink price feeds](https://docs.chain.link/data-feeds), Foundry, viem, React.

**Disclosed:** on the live testnet deployment the keeper's own wallet also places small random orders, so that batches
keep clearing while no visitor is trading. They are ordinary orders with no special rights, and they add to the noise
that hides everyone else.

## Not in this version

Limit prices, markets with more than two outcomes, parlays, a protocol fee, decoy orders across several markets,
hiding the wallet address itself (which needs a relayer or a shielded pool on top), and any AI that judges evidence
or resolves a market: here the outcome scores a forecast and no model decides anything.

## License

MIT
