# Mainnet readiness: the standard, applied to this build

Status: 22 December 2026. BNB Smart Chain testnet only; no real money.

Our earlier project, Veiled Markets on Solana, has a written production standard: what must be true before the
protocol holds real money. It is a list of claims, each with a test, and of requirements with an ID. This document
applies that standard to the BNB build, row by row, and says for each one whether it is met, what shows it, and what
is still missing. Nothing below is claimed without a test or a file to point at.

"Met" means there is a passing test or a property of the code. "Part" means the mechanism exists but something a
mainnet needs is missing. "Open" means not built. "Does not apply" means the Solana requirement is about a part this
design does not have (a zero-knowledge pool, a relayer, an AI judge).

## The eight claims

| # | Claim | Here | Why |
|---|---|---|---|
| C1 | No single party, the team included, can decide a market | Part | No key can name a winner: there is no such function, and the owner is a queue (GOV-2). A price market is decided by a Chainlink round the contract checks. A court market is decided by its voters; one party with three wallets can fill a quorum, and then anyone has a day to dispute it into a second vote (RES-1, RES-4) |
| C2 | Every settlement can be challenged, and the last word is a vote the program counts | Met for court markets | A count can be disputed for 24 hours with a bond; a second vote at twice the bond is the last word, and the market takes no answer before it: `test_aCount_isNotTheLastWord_untilTheDisputeWindowHasPassed`, `test_market_followsTheLastWord_notTheFirstCount`. A price market has nothing to vote on: the contract checks the feed's round itself |
| C3 | A reading can be run again, and what it read is kept | Met for price markets | The contract stores the round it accepted; anyone can read the same round from the feed. No AI reads anything |
| C4 | Money can always leave | Part | No key can pause an exit, and every market ends without one (GOV-7, RES-9). But a market that cannot be decided pays shares at the last price, which the last order sets; it does not return what each trader paid (RES-9) |
| C5 | Nobody can link a position to a wallet | Different claim | Wallets are public here by design. What is hidden is the side, the size and the direction of every order, and every balance. The table in the README says who can decrypt each value |
| C6 | Payments for information are computed by the program | Met | Evidence pots: a formula over opened sums and the item's own ciphertext (see "Evidence" below) |
| C7 | The code and the keys have been checked by people who are not us | Open | No external audit. On testnet the governor's admin and guardian are both the deployer's key |
| C8 | The venue keeps working when a part fails, and says how well | Part | Every keeper step is public and has a button in the app; each failure has a refund path with a test. Two limits: one wallet with enough tokens can keep a market from trading by voiding its batches (payouts are not affected; [the design](DESIGN.md#if-something-stops) says how), and there are no published service targets |

## Keys and governance

| ID | Requirement | Here | Evidence, or what is missing |
|---|---|---|---|
| GOV-1 | The owner is a multisig | Open | The owner of every owned contract is `VeiledGovernor`; its admin is one deployer key on testnet. `Deploy.s.sol` takes `ADMIN` and `GUARDIAN`, so a multisig is a deployment setting, not a code change |
| GOV-2, GOV-5 | Settings that touch money or outcomes wait for a timelock | Met | `VeiledGovernor`: the pots' seed waits 72 hours; the resolver allowlist, the feed allowlist, the governor's own roles and any move of ownership wait 7 days; the contract refuses shorter delays at deployment, a target without code, and a second copy of a call still in its window. `test_aChange_waitsItsDelay_thenAnyoneCanRunIt`, `test_theResolverAllowlist_waitsSevenDays`, `test_theFeedAllowlist_waitsSevenDays_likeTheResolverAllowlist`, `test_aCallExpires_andGivesItsPlaceBack`, `test_schedule_refusesATargetWithoutCode`, `test_roles_changeOnlyThroughTheQueue_afterSevenDays`, `test_ownership_leavesOnlyThroughTheQueue_afterSevenDays`, `test_handover_theGovernorOwnsEverything_andTheDeployerCanDoNothing`. Only pausing entries and lifting that pause are immediate. There is no upgrade to time-lock: no proxy |
| GOV-3 | Verified builds | Open until deployment | `bytecode_hash = "none"` and pinned compiler settings make the build repeatable. `scripts/deploy-testnet.sh` deploys and then verifies every contract on Sourcify, and fails if one is not verified; it has not run on the test network yet |
| GOV-4 | Roles are split and narrow; the keeper has no power an anonymous wallet lacks | Met | Admin (queues changes), guardian (pauses entries and cancels a queued call, nothing else: `test_theGuardian_pausesAtOnce_andCannotLiftIt`, `test_theGuardian_cancelsAScheduledCall_butNotAChangeOfRoles`), keeper (no role: every call it makes is open to anyone). No key that can change a setting needs to sit on a server |
| GOV-6 | The admin cannot name a winner | Met | No such function exists. A market keeps the resolver it was created with, and a price question keeps its feed and strike: the two allowlists gate new markets only |
| GOV-7 | No key can pause, delay or block an exit | Met | `test_pause_stopsNewOrdersAndMarkets_butNotExits`: cancelling, sealing, clearing, settling, resolving and redeeming all run while paused |
| GOV-8 | The Treasury belongs to the multisig | Does not apply | There is no protocol fee and no treasury. A market's fee goes to its noise fund, and with it to the market's creator at the end |
| GOV-9 | The mainnet build holds only what launches | Met | Mocks and test switches live under `test/`; `test_realContractFitsTheCodeSizeLimit` deploys the real contract |

## Proof system

The Solana build proves private actions with its own circuit and proving key. This build has neither: encrypted
values are computed by Zama's coprocessors and opened by Zama's key management network, a threshold of parties. What
carries over is ZK-6, "the program checks every input itself":

| ID | Requirement | Here | Evidence |
|---|---|---|---|
| ZK-6 | The program verifies what it is given | Met | Every opened total carries KMS signatures the contract checks: `test_clear_needsTheSignedTotals`, `test_finalize_needsTheSignedCounts`. Every encrypted input carries a proof bound to the sender and the contract |
| — | The trust this adds | Stated | Whoever controls a threshold of Zama's KMS could decrypt any value. That is the trust model of FHEVM, and the README says so |

## Privacy

| ID | Requirement | Here | Evidence, or what is missing |
|---|---|---|---|
| PRV-1, PRV-2 | Fixed deposit amounts, deposit epochs | Does not apply | They protect an anonymity set. Here the wallet is public and the amounts are encrypted. What stays public when shielding: the wallet, the time and the amount wrapped or unwrapped |
| PRV-3 | The size of the crowd is shown before each action | Met | The privacy meter in the order panel: what an observer can infer about an order of this size against the market's blur, from a simulation (`app/src/lib/privacy.ts`, tested) |
| PRV-4 | No service can join a wallet to a position | Met | There is no API between the app and the chain. The app reads through a lens contract and sends from the user's wallet |
| PRV-5 | The app says what stays public, next to the action | Met | The shield and unshield dialogs, the ballot and forecast forms, the wallet menu and the "What the chain sees" panel each say what becomes public |
| PRV-7 | Selective disclosure | Met | `grantView` shares a snapshot with one address; `test_aPositionIsReadableOnlyByItsOwner_untilTheyShareIt`; the Verify page reads a shared position |

## Resolution

| ID | Requirement | Here | Evidence, or what is missing |
|---|---|---|---|
| RES-1 to RES-3 | Registered operators decide; no team voters; a committee | Open | The sealed court is open to any wallet with a bond; the quorum is 3. One party with three wallets can decide a first count, and with more wallets a second vote. What stands against it is the dispute round (RES-4) and its doubled bond, not a registry |
| RES-4 | A dispute window on every market | Met for court markets | 24 hours after every count (`COURT_DISPUTE_WINDOW`; the contract refuses less than an hour). The dispute bond is twice what the voters bonded, at least twice a quorum's bonds and at most a ceiling of 1,000 USDC: `test_dispute_costsAtLeastAQuorum_andNeverMoreThanTheCeiling`. One dispute a question. Outcomes covered: confirmed, overturned, overturned with nobody right, no quorum in the second vote, a first count that decided nothing; each test ends by checking the court has paid out everything it took |
| RES-5 to RES-7, RES-10, RES-11 | Repeatable AI readings, stored inputs | Does not apply | No AI resolves a market here |
| RES-8 | The rules are readable without us | Met | The question and the rules are stored on chain, and an order names the hash of the rules its sender read: `test_order_isBoundToTheRulesTheTraderRead` |
| RES-9 | Every market ends without a privileged key | Met, with two differences | `cancelUnresolved` after the deadline, `voidStaleBatch`, sealing and clearing the last batch, all open to anyone and tested. A market does not end while a batch is on its way, so that ending it cannot hand a losing order back (`test_theEnd_waitsForBatchesOnTheirWay_thenTheirOrdersHaveTraded`, `test_fixed_F2_market_…`), and two days after the deadline it ends whatever is pending (`test_theEnd_isNotHeldUpForGood_twoDaysAfterTheDeadlineWhatIsPendingIsRefunded`). After the deadline a market takes its resolver's answer if there is one (`test_afterResolveBy_anAnswerThatIsThere_isTaken_notIgnored`); a resolver that reverts or answers nonsense cannot lock it (`test_aResolverThatRevertsOrAnswersNonsense_cannotKeepAMarketFromEnding`); a creator cannot set times under which a market must end INVALID (`test_create_refusesTimesItsResolverCannotMeet`). The differences: an undecided market is INVALID and pays shares at the last price, where the Solana standard asks for the principal back (returning what each trader paid needs an encrypted cost ledger per position, which this version does not keep); and the last order before the end sets that price at the cost of its fee only (`test_known_F1_…`; [why the rule was kept](DESIGN.md#resolution)) |
| — | A count that never comes back cannot lock bonds | Met | After a day anyone ends the vote as undecided and every bond and the reward go back: `test_aCountThatNeverComes_isVoidedAfterADay_andEverybodyIsRefunded`, `test_aSecondCountThatNeverComes_leavesTheFirstCount` |
| — | A market's times follow its resolver | Met, with two limits | Trading ends before the answer can be known and the market waits until a disputed count is final, with a day for each of the two counts: `test_market_mustStopTradingByTheResolveTime_andWaitForTheFeed`, `test_market_mustStopTradingBeforeVotingOpens_andWaitForADispute`, `test_cancelOrder_isRefusedOnceTradingHasEnded_andTheOrderTrades`, `test_fixed_F4_court_countsUpToADayLate_andALastSecondDispute_stillReachTheMarket`. The limits: a deadline cannot make anybody act. A price answer that is in the feed but was not submitted within two hours is lost, and a court whose counts nobody asks for, for more than two days in all, is overtaken by the deadline (`test_known_F4_…`, two tests). Both calls are open to anyone and the keeper makes them |
| RES-12 | A public record per voter | Part | Votes are events; only the counts are opened, so a voter's record is which markets they voted in and whether they were paid |

## Oracles

| ID | Requirement | Here | Evidence, or what is missing |
|---|---|---|---|
| ORC-1 | One settlement price, proven by the program | Met, except at a change of aggregator | `ChainlinkResolver.settle` accepts only the round that was the latest at the resolve time (it reads the next round and checks it is later): `test_settle_takesTheLastRoundBeforeTheTime`. When a feed changes its aggregator around that time, two rounds can qualify or none can (`test_known_F8_chainlink_…`); not closed, see [the design](DESIGN.md#resolution). A strike of zero takes the feed's latest answer with no age check |
| ORC-2 | A feed is offered only if it updates often enough, measured | Part | Measured on BSC testnet on 22 Dec 2026: gaps of 30 s to 60 min. Price rounds were made hourly for that reason. A price market waits two hours for its round (`ANSWER_GRACE`), which fits a feed that reports at least hourly; a slower feed must not be allowed without a longer grace, and the contract does not check a feed's pace. Mainnet feeds are not measured |
| ORC-3 | A second source must agree | Open | One feed per question |
| ORC-4 | A feed changes only under the timelock | Met | `setFeed` belongs to the governor and waits 7 days, as long as a resolver, because an allowed feed decides every new price market that names it: `test_theFeedAllowlist_waitsSevenDays_likeTheResolverAllowlist`, `test_fixed_F8_governor_…`. It cannot touch a question already open |

## Evidence

The Solana build pays agents for evidence: an AI judge reads each item and moves a public forecast, and the program
pays each item by how far it moved the forecast toward the outcome. Its standard lists what is wrong with that for
real money: one judge, run by the operator (EVD-1); a verdict nobody can appeal (EVD-2); an operator that can read an
item before it is public (EVD-5); forfeits that reach the party that runs the judge (EVD-7).

This build keeps the pot, the stake, the scoring rule and the subsidy cap, and removes the judge instead of
multiplying it (`contracts/src/EvidencePots.sol`, [the design](DESIGN.md#evidence-pots)): an item is a sealed forecast
with the hash of its reasons, the outcome scores it against the pot's prior (a probability fixed when the pot opens,
the same for every item), and only sums are ever opened.

| ID | Requirement | Here | Evidence, or what is missing |
|---|---|---|---|
| C6 | Payments are computed by the program; nobody can void, redirect or delay one | Met | The payment is a formula over two opened sums and the item's own ciphertext; no function changes it. `test_yes_paysEachItemByTheScoringRule`, `test_no_isTheMirrorImage`, `test_scores_needTheSignedSums` |
| EVD-1, EVD-2, EVD-4, EVD-8 | Three judges, an appeal, a judging fee, a queue that keeps up | Does not apply | There is no judge, so no verdict to appeal and no queue |
| EVD-3 | Good evidence pays more than it costs; anyone can fund | Met | A stake per pot between 1 and 500 USDC, a fee between 1% and 10% of it, and a subsidy anyone can add to: `test_open_takesTheSubsidy_andAnyoneCanAddToIt`, `test_open_refusesBadParams`. Gains never exceed it: `test_gainsNeverExceedTheSubsidy` |
| — | The subsidy cannot be taken without knowing anything | Met | Every item of a pot is scored against the same prior, so no set of forecasts gains whatever the answer is: `testFuzz_noPairOfForecasts_comesOutAheadWhateverWins`. The first version scored against the market's price when the item was sent, which one order sets; our second review took the subsidy that way, and `test_fixed_F1_pots_…` runs the same trades against the fix |
| EVD-5 | Nobody at an operator can read an item before it is public | Met, with a limit | The forecast is readable by its sender alone; the reasons are a hash until the cutoff; a pot with fewer than three items opens no sum at all: `test_commit_takesStakeAndFee_andOnlyTheSenderCanReadTheForecast`, `test_forecast_opensOnlyTheMean_ofAtLeastThreeNewItems`, `test_fixed_F5_pots_…`. The limit: whoever pays for every other item of an opening can subtract their own and read the one left, for a fee per item (`test_known_F7_pots_…`) |
| EVD-6 | Items are kept without us | Met | Reasons are published in a transaction and checked against their hash: `test_reasons_arePublishedAfterTheCutoff_andAnItemWithReasonsWaitsForThem`. An item whose reasons can never be published is paid thirty days after scoring instead of being locked: `test_fixed_F6_pots_…`. Text on a chain cannot be removed; an interface can decline to show it |
| EVD-7 | A forfeit never reaches a party that runs a judge | Met | Forfeits go to the seed, which can only be put into a pot: `test_funders_getBackWhatTheItemsDidNotGain_andForfeitsGoToTheSeed`, `test_seed_canOnlyGoIntoAPot_andOnlyTheOwnerDirectsIt` |
| EVD-9 | Anyone can open a pot | Met | `open` is permissionless, and a market can have several |
| EVD-10 | Records are public | Part | A sender can open their own forecast after the cutoff: `test_aSenderCanOpenTheirOwnForecast_afterTheCutoff`. The market page lists, per pot, the forecasts and reasons their senders made public. There is no record per sender across markets |
| — | The pot always covers what it owes | Met | `testFuzz_thePotCoversEveryClaim`: random forecasts, priors, outcomes and subsidies; every item and funder is paid and the seed is still covered |
| — | A pot always ends | Met | An INVALID market, a pot with fewer than three items, and a pot whose score sums never come back from the KMS (after a day, by anyone) all return every stake and the whole subsidy: `test_invalid_returnsEveryStake_andTheWholeSubsidy`, `test_fixed_F5_pots_…`, `test_fixed_F3_pots_…`, `test_C_pots_everyPotEnds_andTheContractKeepsOnlyTheSeedAndDust` |

What the removal costs: a forecast is a number, so a fact has to be turned into a probability by its sender, and the
public sees the crowd's number during the market and the written reasons only after the cutoff. Limits are listed in
the design.

## Markets and economics

| ID | Requirement | Here | Evidence, or what is missing |
|---|---|---|---|
| MKT-1 | An independent watcher reconciles the vault with the books | Part | `testFuzz_collateralCoversEveryClaim` checks it over random sequences in tests. On a live chain the contract's balance is encrypted, so an outside watcher cannot read it. A proof of solvency the contract opens itself is the design that fits; not built |
| MKT-2 | Every fee, window and cap has bounds in the program | Met | Constants in `VeiledMarkets.sol`: fee at most 2 %, batches 10 s to 1 h, blur 2^20 to 2^40, liquidity at least 10 USDC, opening price 5 % to 95 %; `test_create_refusesBadParams` |
| MKT-6 | A market gate that refuses | Open | Anyone can create any market. The app lists what the chain holds |
| MKT-8 | A liquidity provider is told the money is locked | Part | The create page states the funding and when it returns |
| — | Launch caps (the standard's guarded stage) | Open | No cap on a market's size or on the contract's total. The core contract has 0.7 KB of code size left, so a cap needs room made first |

## Relayers

Does not apply: a trader signs and sends every transaction. There is no relayer to pay, to trust or to lose.

## Security

| ID | Requirement | Here | Evidence, or what is missing |
|---|---|---|---|
| SEC-1 | External audits | Open | None. Tested, fuzzed and reviewed by us only, in two passes: [the design](DESIGN.md#review) lists what each found, what was fixed and what stays open, and `contracts/test/Review.t.sol` and `Review2.t.sol` hold their tests |
| SEC-2 | The audited scope is a commit hash | Open | — |
| SEC-3 | A bug bounty | Open | — |
| SEC-4 | Fuzzing and invariant tests in CI | Met | A stateful solvency fuzz and the pricing fuzz tests run in CI on every push (`.github/workflows/ci.yml`) |
| SEC-7 | A static site with a strict content policy and no third-party script | Met | The app is a static bundle; fonts are bundled, no third-party script. Its content security policy is one list (`app/csp.mjs`): scripts from the site and WebAssembly only, connections to the chain's RPC endpoints and Zama's relayer only. `app/server.mjs` and `vercel.json` send it, and `app/src/csp.test.ts` fails if either drifts |
| SEC-8 | Dependencies pinned | Met | A lockfile in each of the three packages; the contracts' dependencies are exact versions |
| SEC-10 | The launch gate is in the program | Part | The guardian's pause stops new markets, orders and forecasts (`test_pause_stopsNewPotsSubsidyAndForecasts_butNotPayments`); the contracts do not start paused |
| SEC-12 | An outflow limit | Open | All markets share one contract balance. A bug in one market could reach the others' collateral |

## Operations and releases

| ID | Requirement | Here | Evidence, or what is missing |
|---|---|---|---|
| OPS-1 | Published service targets | Open | The keeper serves `/health`; nothing is measured over time |
| OPS-3 | More than one RPC provider | Met | The app and the keeper each fall back over three public endpoints, after an own one if it is set (`keeper/src/chain.ts`; checked with a dead first endpoint) |
| OPS-7 | Every keeper action stays open to anyone; a second keeper runs | Part | All public and tested; the app has a button for each. One keeper |
| REL-1 | Releases are built by CI from a tagged commit | Part | CI builds and tests every push. Deployments are made from a working copy |
| REL-3 | Every user action has an end-to-end run on record | Part | On a local chain: `keeper/src/e2e.ts`. On BSC testnet: after deployment |

## Compliance and transparency

| ID | Requirement | Here | Evidence, or what is missing |
|---|---|---|---|
| CMP-1 to CMP-4 | Legal opinion, screening, terms | Open | Testnet only |
| TRN-1 | Every key, its holder and its power on one page | Met | The table below, and the app's Governance page, which reads the owners, the two keys, the delays and the queue from the chain |

### Keys and what they can do

| Key | Held by | Can | Cannot |
|---|---|---|---|
| Governor admin | The deployer on testnet; a multisig on mainnet | Queue a call to a contract the governor owns: put the pots' seed into a pot (72 hours); allow or remove a resolver or a price feed, replace the admin or guardian, move ownership (7 days). Lift a pause | Run a call before its delay; name a winner; touch a running market, an open question, a pot's stakes or scores; pause an exit; move collateral; decrypt anything |
| Governor guardian | The deployer on testnet; a separate key on mainnet | Pause new markets, orders and forecasts; cancel a queued call | Queue or run a call; lift a pause; cancel its own replacement; anything the admin cannot |
| Keeper | A server | Nothing an anonymous wallet cannot | — |
| `SealedCourt`, `VeiledLens` | No key | — | They have no owner and no setting that can change |
| A trader, a voter, a forecaster | Themselves | Decrypt their own balances, orders, ballot and forecast | Anybody else's |
| A market's creator | Whoever created it | Receive the pool and the noise fund back at the end | Decrypt the noise fund's orders; resolve; change anything after creation |
| Zama's KMS | Zama's threshold network | Open values a contract marked as public; decrypt for a user who is allowed | Open a value the contract did not allow, short of a threshold of its parties colluding |
| Chainlink | The feed's operators | Report prices | — |

The deployer's key has no power once the deploy script has run: it hands the three owned contracts to the governor in
the same broadcast.

## What is being worked on, in order

1. Deployment to BSC testnet with verified sources (GOV-3) and an end-to-end run on record (REL-3).
2. A record per forecaster across markets (EVD-10).

Done since the first version of this document (22 December 2026): evidence pots, the governor with its delays and
pause-only guardian, the court's dispute round, our own review of the contracts with its fixes, a market's times tied
to its resolver, fallback RPC endpoints for the keeper, a deploy script that verifies sources, and a second review
pass (pots, governor, dispute round, time rules) with its fixes: a pot's prior, the end of a market waiting for its
last batch, ways out for a pot, the feed list's delay. In the web app: disputes, evidence pots, the governance page.

Not planned for this version, and said so: an external audit, a bug bounty, a multisig of outside signers, launch
caps, a cost ledger for refunds at cost, legal work. Each needs people or money a hackathon build does not have, and
none should be claimed without them.
