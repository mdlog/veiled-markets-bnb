// Drives the app's chain core against a local node, with no browser and no keeper: every button's transaction and
// every read the screens make. Run scripts/local.sh first.   npx tsx test/core.local.ts
import assert from 'node:assert/strict'
import { createPublicClient, createWalletClient, defineChain, encodeFunctionData, http, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { ZamaSDK, MemoryStorage, cleartext } from '@zama-fhe/sdk'
import { createConfig } from '@zama-fhe/sdk/viem'
import { anvil as fheAnvil, type FheChain } from '@zama-fhe/sdk/chains'
import { createCore, type ChainConfig, type Session } from '../src/lib/chain/core'
import { evidencePotsAbi, sealedCourtAbi, veiledGovernorAbi, veiledMarketsAbi } from '../src/lib/chain/generated/abis'
import { deployments } from '../src/lib/chain/generated/deployments'
import { LOCAL_STACK } from '../src/lib/chain/local-stack'
import { courtClaims, courtStage, verdictOf } from '../src/lib/court'
import { forecastPayout, itemStep } from '../src/lib/pots'
import { packReasons, unpackReasons } from '../src/lib/reasons'

const rpc = 'http://127.0.0.1:8545'
const chain = defineChain({ id: 31337, name: 'Local', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpc] } } })
const cfg: ChainConfig = { name: 'local', chain, label: 'Local node', explorer: '', addresses: deployments[31337]! }
const client = createPublicClient({ chain, transport: http(rpc), pollingInterval: 100 })
const core = createCore(cfg, client)

function session(key: Hex): Session {
  const account = privateKeyToAccount(key)
  const wallet = createWalletClient({ account, chain, transport: http(rpc) })
  let sdk: ZamaSDK | undefined
  return {
    address: account.address,
    account,
    wallet,
    sdk: async () =>
      (sdk ??= new ZamaSDK(
        createConfig({
          chains: [{ ...fheAnvil, ...LOCAL_STACK, network: rpc } as FheChain],
          publicClient: client,
          walletClient: wallet,
          storage: new MemoryStorage(),
          relayers: { [31337]: cleartext() },
        }),
      )),
  }
}
const alice = session('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d')
const bob = session('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a')
const ONE = 1_000_000n
const steps: string[] = []
const onStep = (s: string) => void steps.push(s)
const warp = async (seconds: number) => {
  await client.request({ method: 'evm_increaseTime' as never, params: [seconds] as never })
  await client.request({ method: 'evm_mine' as never, params: [] as never })
}
const now = async () => Number((await client.getBlock()).timestamp)
const say = (...a: unknown[]) => console.log('·', ...a)

// feeds, and a price market created from the form's shape
const feeds = await core.readFeeds()
assert.equal(feeds.length, 3)
assert.equal(feeds[0]!.price, 88_000)
await core.mintTestUsdc(alice, 5000n * ONE)
let t = await now()
const { id } = await core.createMarket(alice, {
  question: 'Will BTC close above its price now?',
  rules: 'YES if the feed is strictly above the strike at the resolve time.',
  tradingEnds: t + 600,
  resolveBy: t + 3 * 3600,
  batchSeconds: 10,
  feeBps: 100,
  liquidity: 500n * ONE,
  blurBits: 24,
  openingPrice: 0.4,
  resolver: { kind: 'chainlink', feedAddress: feeds[0]!.address, strike: 'now', resolveTime: t + 900 },
})
let m = await core.readMarket(id)
assert.equal(m.question, 'Will BTC close above its price now?')
assert.ok(Math.abs(m.price - 0.4) < 1e-6, `opening price ${m.price}`)
assert.equal(m.resolver.kind, 'chainlink')
assert.equal(m.resolver.kind === 'chainlink' && m.resolver.strike, 88_000, '"now" became the feed price')
assert.equal(m.blur, 1n << 24n)
assert.equal((await core.readMarkets())[0]!.id, id, 'newest first')
assert.equal((await core.readLiveMarkets())[0]!.id, id, 'and it is running')
say('market', id, 'created; strike', m.resolver.kind === 'chainlink' && m.resolver.strike)

// wallet: shield, allow, read the sealed balance
await core.shield(alice, 1000n * ONE, onStep)
let bal = await core.readBalances(alice.address)
assert.equal(bal.operatorApproved, false)
await core.approveMarkets(alice)
bal = await core.readBalances(alice.address)
assert.equal(bal.operatorApproved, true)
const before = (await core.reveal(alice, [bal.cusdc.handle], 'token'))[bal.cusdc.handle]!
assert.ok(before >= 1000n * ONE)
say('alice shielded; cUSDC', before, 'steps', [...new Set(steps)].join(' → '))

// a sealed order: the chain shows handles, the owner reads the amounts back
steps.length = 0
const placed = await core.placeOrder(alice, { marketId: id, buyYes: 40n * ONE, buyNo: 0n, sellYes: 0n, sellNo: 0n }, onStep)
assert.equal(placed.batch, 1)
assert.deepEqual(steps, ['encrypting', 'wallet', 'pending', 'done'])
let [pos] = await core.readPositions([id], alice.address)
assert.equal(pos!.order?.batch, 1)
const order = pos!.order!
const mine = await core.reveal(alice, [order.buyYes.handle, order.buyNo.handle], 'markets')
assert.equal(mine[order.buyYes.handle], 40n * ONE)
assert.equal(mine[order.buyNo.handle], 0n)
await assert.rejects(core.reveal(bob, [order.buyYes.handle], 'markets'), 'nobody else can decrypt an order')
say('order sealed in batch', placed.batch, '- alice reads 40 USDC back, bob cannot')

// refusals are explained before a wallet would open
await assert.rejects(core.sealBatch(bob, id), /cannot be sealed yet/)
await assert.rejects(core.cancelOrder(bob, id), /no open order/)

// the steps anyone may run, done here by bob with no keeper around
await warp(11)
await core.sealBatch(bob, id)
m = await core.readMarket(id)
assert.equal(m.sealedBatch?.id, 1)
assert.equal(m.openBatch.id, 2)
steps.length = 0
await core.clearBatch(bob, id, onStep)
assert.equal(steps[0], 'decrypting')
await core.settleOrders(bob, id)
m = await core.readMarket(id)
assert.equal(m.sealedBatch, undefined)
assert.equal(m.clearedBatches, 1)
const history = await core.readBatches(id)
assert.equal(history.length, 1)
assert.equal(history[0]!.state, 'cleared')
assert.equal(m.volume, history[0]!.buyYes! + history[0]!.buyNo!)
;[pos] = await core.readPositions([id], alice.address)
assert.equal(pos!.order, undefined)
const yes = (await core.reveal(alice, [pos!.yes.handle], 'markets'))[pos!.yes.handle]!
assert.ok(Math.abs(Number(yes) - (40e6 * 0.99) / history[0]!.price!) < 5, `fill ${yes}`)
say('batch 1 cleared at', history[0]!.price!.toFixed(4), '- alice holds', yes, 'YES; opened buy YES total', history[0]!.buyYes)

// sharing a position with one address
await assert.rejects(core.readShared(bob, id, alice.address), /not been shared/)
await core.grantView(alice, id, bob.address)
assert.equal((await core.readShared(bob, id, alice.address)).yes, yes)
say('bob reads alice\'s shares only after she shares them')

// unshield: two transactions with a public decryption in between
steps.length = 0
const usdcBefore = (await core.readBalances(alice.address)).usdc
await core.unshield(alice, 100n * ONE, onStep)
assert.equal((await core.readBalances(alice.address)).usdc - usdcBefore, 100n * ONE)
say('unshielded 100 USDC; steps', steps.join(' → '))

// resolve by hand: the feed reports after the time, anyone submits the round
const feed = { address: feeds[0]!.address, abi: [{ type: 'function', name: 'push', stateMutability: 'nonpayable', inputs: [{ name: 'answer', type: 'int256' }, { name: 'updatedAt', type: 'uint256' }], outputs: [] }] as const }
await assert.rejects(core.resolve(bob, id), /has not come yet/)
await bob.wallet.writeContract({ ...feed, functionName: 'push', args: [90_000n * 10n ** 8n, BigInt(await now())], account: bob.account as never, chain })
await warp(1000)
await bob.wallet.writeContract({ ...feed, functionName: 'push', args: [91_000n * 10n ** 8n, BigInt(await now())], account: bob.account as never, chain })
await warp(2)
await core.resolve(bob, id)
m = await core.readMarket(id)
assert.equal(m.outcome, 'yes')
assert.equal(m.resolver.kind === 'chainlink' && m.resolver.answer, 90_000)
const cash = async () => {
  const b = await core.readBalances(alice.address)
  return (await core.reveal(alice, [b.cusdc.handle], 'token'))[b.cusdc.handle]!
}
const beforeRedeem = await cash()
await core.redeem(alice, id)
assert.equal((await cash()) - beforeRedeem, yes, 'each YES share paid 1 USDC')
assert.equal((await core.readLiveMarkets()).length, 0, 'a resolved market is no longer running')
say('resolved YES at 90,000; alice redeemed', yes)

// a court market: sealed ballots, own ballot readable, count opened by anyone, final once the dispute window is over
const disputeWindow = Number(await client.readContract({ address: cfg.addresses.court, abi: sealedCourtAbi, functionName: 'disputeWindow' }))
t = await now()
const court = await core.createMarket(alice, {
  question: 'Was the launch on time?',
  rules: 'Voters decide.',
  tradingEnds: t + 100,
  resolveBy: t + 200 + 2 * disputeWindow + 2 * 86_400, // voting, a dispute window, a second vote, and a day for each of the two counts
  batchSeconds: 10,
  feeBps: 0,
  liquidity: 100n * ONE,
  blurBits: 22,
  openingPrice: 0.5,
  resolver: { kind: 'court', votingOpens: t + 100, votingCloses: t + 200 },
})
let cm = await core.readMarket(court.id)
assert.equal(cm.resolver.kind, 'court')
await assert.rejects(core.vote(alice, cm, 'yes'), /not open/)
await warp(101)
await core.mintTestUsdc(bob, 100n * ONE)
const keeper = session('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80')
await core.mintTestUsdc(keeper, 100n * ONE)
await core.vote(alice, cm, 'no')
await core.vote(bob, cm, 'no')
await core.vote(keeper, cm, 'yes')
const myVote = await core.readVote(cm, alice.address)
assert.equal(myVote.voted, true)
assert.equal((await core.reveal(alice, [myVote.choice.handle], 'court'))[myVote.choice.handle], 2n)
await warp(101)
// The count is opened, but it is not the answer yet: it can be disputed, and nobody is paid before it is final.
await assert.rejects(core.resolve(keeper, court.id), /can be disputed until/)
cm = await core.readMarket(court.id)
assert.equal(cm.outcome, 'open')
assert.deepEqual(cm.resolver.kind === 'court' && cm.resolver.tally, { yes: 1, no: 2, invalid: 0, refunded: false })
await assert.rejects(core.claimVote(alice, cm))
await warp(disputeWindow + 1)
await core.resolve(keeper, court.id)
cm = await core.readMarket(court.id)
assert.equal(cm.outcome, 'no')
assert.deepEqual(cm.resolver.kind === 'court' && cm.resolver.tally, { yes: 1, no: 2, invalid: 0, refunded: false })
await core.claimVote(alice, cm)
assert.equal((await core.readVote(cm, alice.address)).claimed, true)
say(`court market counted NO by 2 to 1, final ${disputeWindow / 3600} h later; alice claimed`)

// ---------------------------------------------------------------------------------------------------------------
// A count that is disputed and overturned: the second vote, claims of both votes, and the disputer's bond.
// ---------------------------------------------------------------------------------------------------------------
type CourtView = Extract<Awaited<ReturnType<typeof core.readMarket>>['resolver'], { kind: 'court' }>
const courtOf = (market: Awaited<ReturnType<typeof core.readMarket>>) => market.resolver as CourtView
const usdcOf = async (who: Session) => (await core.readBalances(who.address)).usdc
const cashOf = async (who: Session) => {
  const b = await core.readBalances(who.address)
  return (await core.reveal(who, [b.cusdc.handle], 'token'))[b.cusdc.handle]!
}
const courtMarket = async (question: string) => {
  const at = await now()
  const made = await core.createMarket(alice, {
    question,
    rules: 'Voters decide.',
    tradingEnds: at + 100,
    resolveBy: at + 200 + 2 * disputeWindow + 2 * 86_400,
    batchSeconds: 10,
    feeBps: 0,
    liquidity: 100n * ONE,
    blurBits: 22,
    openingPrice: 0.5,
    resolver: { kind: 'court', votingOpens: at + 100, votingCloses: at + 200 },
  })
  return made.id
}
await core.mintTestUsdc(alice, 2000n * ONE)
await core.mintTestUsdc(bob, 2000n * ONE)
await core.mintTestUsdc(keeper, 2000n * ONE)

const disputedId = await courtMarket('Did the bridge reopen in March?')
let dm = await core.readMarket(disputedId)
const rewardBefore = courtOf(dm).reward
await warp(101)
await core.addCourtReward(bob, dm, 6n * ONE)
dm = await core.readMarket(disputedId)
assert.equal(courtOf(dm).reward - rewardBefore, 6n * ONE, 'the reward grew by what bob added')
assert.equal((await core.readVote(dm, bob.address)).rewardGiven, 6n * ONE)
await core.vote(alice, dm, 'no')
await core.vote(bob, dm, 'yes')
await core.vote(keeper, dm, 'yes')
await warp(101)
await assert.rejects(core.resolve(bob, disputedId), /can be disputed until/)
dm = await core.readMarket(disputedId)
assert.equal(dm.outcome, 'open', 'a count is not the answer')
assert.deepEqual(courtOf(dm).tally, { yes: 2, no: 1, invalid: 0, refunded: false })
assert.equal(courtStage(courtOf(dm), await now()), 'provisional')
assert.equal(courtOf(dm).disputeUntil! - (await now()) > disputeWindow - 60, true)
assert.equal(courtOf(dm).disputeBond, 2n * 3n * courtOf(dm).bond, 'twice what the three voters bonded')
await assert.rejects(core.claimVote(alice, dm), 'nobody is paid before the last word')
await assert.rejects(core.reclaimDispute(alice, dm))

let plain = await usdcOf(alice)
await core.disputeCount(alice, dm)
assert.equal(plain - (await usdcOf(alice)), courtOf(dm).disputeBond, 'the disputer posted the bond')
dm = await core.readMarket(disputedId)
const second = courtOf(dm).second!
assert.ok(second, 'a second vote is open')
assert.equal(second.bond, 2n * courtOf(dm).bond)
assert.equal(second.votingCloses - second.votingOpens, Math.max(100, disputeWindow))
assert.equal(courtOf(dm).disputer?.toLowerCase(), alice.address.toLowerCase())
assert.equal(courtOf(dm).disputeBondState, 'held')
assert.equal(courtStage(courtOf(dm), await now()), 'second-voting')
assert.equal(dm.outcome, 'open')
await assert.rejects(core.disputeCount(bob, dm), 'one dispute a question')
await core.vote(alice, dm, 'no', undefined, 'second')
await core.vote(bob, dm, 'no', undefined, 'second')
await core.vote(keeper, dm, 'yes', undefined, 'second')
let av = await core.readVote(dm, alice.address)
assert.equal(av.second?.voted, true)
assert.equal((await core.reveal(alice, [av.second!.choice.handle], 'court'))[av.second!.choice.handle], 2n, 'alice reads her second ballot')
await assert.rejects(core.reveal(bob, [av.second!.choice.handle], 'court'), 'and bob cannot')
await assert.rejects(core.resolve(bob, disputedId), /second vote is open until/)
await assert.rejects(core.claimVote(alice, dm, undefined, 'second'))
await warp(second.votingCloses - (await now()) + 1)
await core.resolve(bob, disputedId)
dm = await core.readMarket(disputedId)
assert.equal(dm.outcome, 'no', 'the second count is the last word')
assert.equal(courtOf(dm).final, 'no')
assert.deepEqual(courtOf(dm).tally, { yes: 2, no: 1, invalid: 0, refunded: false }, 'the first count keeps its numbers')
assert.deepEqual(courtOf(dm).second?.tally, { yes: 1, no: 2, invalid: 0, refunded: false })
assert.equal(verdictOf(courtOf(dm), await now()), 'overturned')
assert.equal(courtOf(dm).disputeBondState, 'owed')
av = await core.readVote(dm, alice.address)
const owedToAlice = courtClaims(dm, av, alice.address, await now())
assert.deepEqual(owedToAlice.claims, ['first', 'second'], 'the screens offer a claim for each vote')
assert.equal(owedToAlice.disputeBond, true)

// Alice was the only first voter who agrees with the last word: she takes the first pot. The second pot is split in two.
let held = await cashOf(alice)
await core.claimVote(alice, dm, undefined, 'first')
assert.equal((await cashOf(alice)) - held, 3n * courtOf(dm).bond + courtOf(dm).reward)
held = await cashOf(alice)
await core.claimVote(alice, dm, undefined, 'second')
assert.equal((await cashOf(alice)) - held, (3n * second.bond) / 2n)
// A voter who lost makes the same call and receives an encrypted zero.
held = await cashOf(bob)
await core.claimVote(bob, dm, undefined, 'first')
assert.equal((await cashOf(bob)) - held, 0n)
await core.claimVote(bob, dm, undefined, 'second')
assert.equal((await cashOf(bob)) - held, (3n * second.bond) / 2n)
plain = await usdcOf(alice)
await core.reclaimDispute(bob, dm) // anyone may send it; it goes to the disputer
assert.equal((await usdcOf(alice)) - plain, courtOf(dm).disputeBond)
dm = await core.readMarket(disputedId)
assert.equal(courtOf(dm).disputeBondState, 'returned')
await assert.rejects(core.reclaimDispute(alice, dm))
av = await core.readVote(dm, alice.address)
assert.equal(av.claimed && av.second?.claimed, true)
await assert.rejects(core.reclaimCourtReward(bob, dm), 'a reward comes back only after a refund')
say('count YES 2:1 disputed by alice, second vote NO 2:1: overturned; both votes claimed, bond of', courtOf(dm).disputeBond, 'returned')

// ---------------------------------------------------------------------------------------------------------------
// A vote whose counts never come back: anyone ends it after a day, bonds and reward go back.
// ---------------------------------------------------------------------------------------------------------------
const staleId = await courtMarket('Did the committee publish its minutes?')
let sm = await core.readMarket(staleId)
await warp(101)
await core.addCourtReward(bob, sm, 4n * ONE)
await core.vote(alice, sm, 'yes')
await core.vote(bob, sm, 'no')
await core.vote(keeper, sm, 'yes')
await warp(101)
// the vote is closed and its counts are asked for, and then nobody posts them
await keeper.wallet.writeContract({ address: cfg.addresses.court, abi: sealedCourtAbi, functionName: 'sealTally', args: [courtOf(sm).questionId], account: keeper.account as never, chain })
await warp(2)
sm = await core.readMarket(staleId)
assert.equal(courtStage(courtOf(sm), await now()), 'counting')
assert.ok(courtOf(sm).countAskedAt, 'the screens know when the count was asked for')
await assert.rejects(core.voidStaleTally(bob, sm))
await warp(86_400)
await core.voidStaleTally(bob, sm)
sm = await core.readMarket(staleId)
assert.equal(courtOf(sm).tally?.refunded, true)
assert.equal(courtOf(sm).tally?.refundReason, 'stale')
assert.equal(sm.outcome, 'open', 'undecided is provisional too')
await warp(disputeWindow + 1)
await core.resolve(bob, staleId)
sm = await core.readMarket(staleId)
assert.equal(sm.outcome, 'invalid')
plain = await usdcOf(alice)
await core.claimVote(alice, sm)
assert.equal((await usdcOf(alice)) - plain, courtOf(sm).bond, 'the bond comes back as plain USDC')
plain = await usdcOf(bob)
await core.reclaimCourtReward(bob, sm)
assert.equal((await usdcOf(bob)) - plain, 4n * ONE)
assert.equal((await core.readVote(sm, bob.address)).rewardGiven, 0n)
say('a count that never came back was ended after a day: INVALID, bond and reward returned')

// ---------------------------------------------------------------------------------------------------------------
// Evidence pots. One from open to claim: three sealed forecasts scored against the pot's prior, the mean opened,
// reasons published, scored, claimed. One that only two forecasts joined: not scored, everything back. One whose
// scoring sums never come back: returned by anyone after a day. And the market's last batch, which clears before
// the market resolves.
// ---------------------------------------------------------------------------------------------------------------
t = await now()
const strikeNow = (await core.readFeeds())[0]!.price
const pm = await core.createMarket(alice, {
  question: 'Will BTC close above its price now, again?',
  rules: 'YES if the feed is strictly above the strike at the resolve time.',
  tradingEnds: t + 600,
  resolveBy: t + 3 * 3600,
  batchSeconds: 10,
  feeBps: 100,
  liquidity: 500n * ONE,
  blurBits: 24,
  openingPrice: 0.4,
  resolver: { kind: 'chainlink', feedAddress: feeds[0]!.address, strike: 'now', resolveTime: t + 900 },
})
const newPot = { marketId: pm.id, stake: 10n * ONE, fee: ONE / 2n, cutoff: t + 500, epochSeconds: 60, prior: 0.3, subsidy: 50n * ONE }
await assert.rejects(core.openPot(alice, { ...newPot, fee: 2n * ONE }), 'a fee above a tenth of the stake is refused')
await assert.rejects(core.openPot(alice, { ...newPot, fee: 0n }), 'and one below a hundredth')
await assert.rejects(core.openPot(alice, { ...newPot, prior: 0.995 }), 'a prior outside 1% to 99% is refused')
plain = await usdcOf(alice)
const opened = await core.openPot(alice, newPot)
assert.equal(plain - (await usdcOf(alice)), 50n * ONE)
await core.fundPot(bob, opened.id, 10n * ONE)
let [pot] = await core.readPots(pm.id, alice.address)
assert.equal(pot!.id, opened.id)
assert.equal(pot!.prior, 0.3, 'the prior is fixed when the pot opens, and is not the market price (40%)')
assert.equal(pot!.subsidy, 60n * ONE)
assert.equal(pot!.fundedByMe, 50n * ONE)
assert.equal(pot!.crowd, undefined)
await assert.rejects(core.openCrowdForecast(bob, opened.id), 'no crowd forecast before three forecasts have joined')

const aliceReasons = packReasons('The feed has closed higher on nine of the last ten days.', ['https://data.chain.link/feeds'])
const keeperReasons = packReasons('Momentum is flat.')
await assert.rejects(core.sendForecast(alice, { potId: opened.id, percent: 70, reasons: packReasons('x'.repeat(8000)) }), /too long/)
plain = await usdcOf(alice)
const sentA = await core.sendForecast(alice, { potId: opened.id, percent: 70, reasons: aliceReasons })
assert.equal(plain - (await usdcOf(alice)), 10n * ONE + ONE / 2n, 'stake and fee, as plain USDC')
const sentB = await core.sendForecast(bob, { potId: opened.id, percent: 20 })
await assert.rejects(core.openCrowdForecast(bob, opened.id), 'two are not a crowd')
const sentK = await core.sendForecast(keeper, { potId: opened.id, percent: 55, reasons: keeperReasons })
assert.deepEqual([sentA.index, sentB.index, sentK.index], [0, 1, 2])
let items = await core.readPotItems(opened.id)
assert.equal(items.length, 3)
assert.equal(items[0]!.reasonsHere, aliceReasons, 'the text is kept here; only its hash is on chain')
assert.equal(items[0]!.reasonsPublished, false)
assert.equal(items[1]!.reasonsHash, undefined)
assert.equal((await core.reveal(alice, [items[0]!.forecast.handle], 'pots'))[items[0]!.forecast.handle], 7000n, 'alice reads her forecast back')
await assert.rejects(core.reveal(bob, [items[0]!.forecast.handle], 'pots'), 'nobody else can')

steps.length = 0
await core.openCrowdForecast(bob, opened.id, onStep)
assert.ok(steps.includes('decrypting'))
;[pot] = await core.readPots(pm.id)
assert.equal(pot!.crowd?.items, 3)
assert.ok(Math.abs(pot!.crowd!.mean - 0.4833) < 1e-4, `the mean of 70, 20 and 55: ${pot!.crowd!.mean}`)
assert.ok(pot!.crowd!.asOf)
assert.equal(pot!.unopened, 0)
await assert.rejects(core.publishReasons(alice, opened.id, 0, aliceReasons), 'not before the cutoff')
await assert.rejects(core.openMyForecast(alice, opened.id, 0), 'not before the cutoff')
assert.deepEqual(await core.readPotBoard(opened.id, bob), [])
await core.topUpFund(bob, pm.id, 5n * ONE)

// a second pot that only two forecasts join, and a third whose scoring sums will never be posted
const small = await core.openPot(alice, { ...newPot, prior: 0.5, subsidy: 20n * ONE })
await core.sendForecast(bob, { potId: small.id, percent: 80 })
await core.sendForecast(keeper, { potId: small.id, percent: 30 })
const stale = await core.openPot(alice, { ...newPot, prior: 0.5, subsidy: 20n * ONE })
const lostReasons = packReasons('A text that is never published.')
await core.sendForecast(alice, { potId: stale.id, percent: 60, reasons: lostReasons })
await core.sendForecast(bob, { potId: stale.id, percent: 30 })
await core.sendForecast(keeper, { potId: stale.id, percent: 45 })
assert.equal((await core.readPots(pm.id)).length, 3)

// an order that is still in the open batch when trading ends
await core.placeOrder(alice, { marketId: pm.id, buyYes: 0n, buyNo: 20n * ONE, sellYes: 0n, sellNo: 0n })

await warp(501)
assert.equal(itemStep(items[0]!, pot!, await now()), 'publish')
await assert.rejects(core.sendForecast(bob, { potId: opened.id, percent: 50 }), 'closed at the cutoff')
await assert.rejects(core.publishReasons(alice, opened.id, 0, `${aliceReasons} `), 'not one character may differ')
await core.publishReasons(alice, opened.id, 0, aliceReasons)
await assert.rejects(core.openMyForecast(bob, opened.id, 0), 'only its sender opens a forecast')
await core.openMyForecast(alice, opened.id, 0)
let board = await core.readPotBoard(opened.id, bob)
assert.equal(board.length, 1)
assert.equal(board[0]!.reasons, aliceReasons)
assert.equal(unpackReasons(board[0]!.reasons!).note, 'The feed has closed higher on nine of the last ten days.')
assert.equal(board[0]!.forecastOpened, true)
assert.equal(board[0]!.forecast, 0.7, 'anyone reads a forecast its sender opened')
const boardNoWallet = await core.readPotBoard(opened.id)
assert.equal(boardNoWallet[0]!.reasons, aliceReasons, 'reasons are read from events, with no wallet')

// The feed answers YES. The market cannot end over alice's order: its batch is sealed and cleared first.
await bob.wallet.writeContract({ ...feed, functionName: 'push', args: [BigInt(strikeNow + 2000) * 10n ** 8n, BigInt(await now())], account: bob.account as never, chain })
await warp(500)
await bob.wallet.writeContract({ ...feed, functionName: 'push', args: [BigInt(strikeNow + 3000) * 10n ** 8n, BigInt(await now())], account: bob.account as never, chain })
await warp(2)
await assert.rejects(core.scorePot(bob, opened.id), 'not before the market has its outcome')
await assert.rejects(core.payCreator(bob, pm.id))
let pmNow = await core.readMarket(pm.id)
assert.equal(pmNow.openBatch.traders, 1, 'trading is over and the order still sits in the open batch')
steps.length = 0
await core.resolve(bob, pm.id, onStep)
assert.ok(steps.includes('decrypting'), 'the last batch was cleared on the way')
assert.equal(steps.filter((x) => x === 'done').length, 1)
pmNow = await core.readMarket(pm.id)
assert.equal(pmNow.outcome, 'yes')
assert.equal((await core.readBatches(pm.id))[0]!.state, 'cleared', 'an order sent before the end of trading trades')
await core.settleOrders(bob, pm.id)
;[pos] = await core.readPositions([pm.id], alice.address)
assert.equal(pos!.order, undefined)
assert.ok((await core.reveal(alice, [pos!.no.handle], 'markets'))[pos!.no.handle]! > 20n * ONE, 'alice holds the NO shares she bought')

await assert.rejects(core.claimForecast(alice, opened.id, 0), 'not before the pot is scored')
steps.length = 0
await core.scorePot(bob, opened.id, onStep)
assert.ok(steps.includes('decrypting'))
;[pot] = await core.readPots(pm.id, alice.address)
assert.equal(pot!.scored, true)
assert.equal(pot!.returned, undefined)
assert.ok(pot!.scoredAt)
assert.equal(pot!.outcome, 'yes')
assert.equal(pot!.subsidy, 60n * ONE + 3n * (ONE / 2n), 'the fees joined the subsidy')
// 70% and 55% against the prior of 30% gained, 20% lost
const want = { a: forecastPayout(10n * ONE, 70, pot!.prior).ifYes, b: forecastPayout(10n * ONE, 20, pot!.prior).ifYes, k: forecastPayout(10n * ONE, 55, pot!.prior).ifYes }
assert.ok(want.a > 10n * ONE && want.k > 10n * ONE && want.b < 10n * ONE)
const near = (got: bigint, exp: bigint, what: string) => assert.ok(got - exp <= 2n && exp - got <= 2n, `${what}: ${got} against ${exp}`)
near(pot!.gains!, want.a - 10n * ONE + (want.k - 10n * ONE), 'the gains the pot paid for')

held = await cashOf(alice)
await core.claimForecast(alice, opened.id, 0)
near((await cashOf(alice)) - held, want.a, 'alice is paid her stake and her gain, as cUSDC')
held = await cashOf(bob)
await core.claimForecast(alice, opened.id, 1) // anyone may send a claim; it pays the sender of the item
near((await cashOf(bob)) - held, want.b, 'bob keeps his stake less his loss')
await assert.rejects(core.claimForecast(keeper, opened.id, 2), 'an item with reasons waits for them (or for 30 days)')
await core.publishReasons(bob, opened.id, 2, keeperReasons) // the text is what counts, not who sends it
held = await cashOf(keeper)
await core.claimForecast(keeper, opened.id, 2)
near((await cashOf(keeper)) - held, want.k, 'the keeper account is paid after its reasons were published')
await assert.rejects(core.claimForecast(alice, opened.id, 0), 'once')
items = await core.readPotItems(opened.id)
assert.ok(items.every((it) => it.claimed))
near((await core.reveal(alice, [items[0]!.paid.handle], 'pots'))[items[0]!.paid.handle]!, want.a, 'alice reads what her claim paid')
board = await core.readPotBoard(opened.id, bob)
assert.deepEqual(board.map((e) => e.index), [0, 2])

held = await cashOf(alice)
await core.refundPot(alice, opened.id)
assert.equal((await cashOf(alice)) - held, (50n * ONE * (pot!.subsidy - pot!.gains!)) / pot!.subsidy, 'the subsidy the forecasts did not gain comes back to its funder')
await assert.rejects(core.refundPot(alice, opened.id))
const mineAfter = await core.readMyForecasts(alice.address)
assert.ok(mineAfter.some((f) => f.pot.id === opened.id && f.item.index === 0 && f.item.claimed), 'the portfolio finds the forecast')
assert.equal(itemStep(mineAfter.find((f) => f.pot.id === opened.id)!.item, pot!, await now()), 'claimed')
say('pot', opened.id, '- prior', pot!.prior, ', mean', pot!.crowd?.mean, 'of 3 opened; reasons published; scored YES; paid', want.a, want.b, want.k, '; gains', pot!.gains)

// The small pot: taking the outcome settles it at once. No sum is opened, every stake and the whole subsidy go back.
steps.length = 0
await core.scorePot(bob, small.id, onStep)
assert.ok(!steps.includes('decrypting'), 'nothing was decrypted for it')
let smallPot = (await core.readPots(pm.id, alice.address)).find((x) => x.id === small.id)!
assert.equal(smallPot.scored, true)
assert.equal(smallPot.returned, 'few')
assert.equal(smallPot.crowd, undefined)
assert.equal(smallPot.gains, 0n)
held = await cashOf(bob)
await core.claimForecast(bob, small.id, 0)
assert.equal((await cashOf(bob)) - held, 10n * ONE, 'the stake, and nothing more or less, whatever the forecast was')
held = await cashOf(alice)
await core.refundPot(alice, small.id)
assert.equal((await cashOf(alice)) - held, 20n * ONE, 'the whole of what the funder put in')
say('pot', small.id, '- two forecasts only: not scored, stakes and subsidy returned')

// The third pot takes the outcome and asks for its two sums, and nobody ever posts them.
await keeper.wallet.writeContract({ address: cfg.addresses.pots, abi: evidencePotsAbi, functionName: 'sealScores', args: [BigInt(stale.id)], account: keeper.account as never, chain })
await warp(2)
let stalePot = (await core.readPots(pm.id, alice.address)).find((x) => x.id === stale.id)!
assert.equal(stalePot.scoring, true)
assert.ok(stalePot.scoresAskedAt, 'the screens know when the sums were asked for')
await assert.rejects(core.voidStaleScores(bob, stale.id), 'not before a day has passed')
await warp(86_400)
await core.voidStaleScores(bob, stale.id)
stalePot = (await core.readPots(pm.id, alice.address)).find((x) => x.id === stale.id)!
assert.equal(stalePot.scored, true)
assert.equal(stalePot.returned, 'stale')
held = await cashOf(bob)
await core.claimForecast(bob, stale.id, 1)
assert.equal((await cashOf(bob)) - held, 10n * ONE)
held = await cashOf(alice)
await core.refundPot(alice, stale.id)
assert.equal((await cashOf(alice)) - held, 20n * ONE)
// alice's forecast in it came with reasons she never publishes: it waits (30 days from the settling; see the end)
await assert.rejects(core.claimForecast(alice, stale.id, 0))
const lostItem = (await core.readPotItems(stale.id))[0]!
assert.equal(itemStep(lostItem, stalePot, await now()), 'publish')
assert.equal(itemStep(lostItem, stalePot, stalePot.scoredAt! + 30 * 86_400), 'claim')
say('pot', stale.id, '- sums never posted: returned by anyone a day later')

// the creator's payout, and a payout the markets contract may still owe
assert.equal((await core.readMarket(pm.id)).creatorPaid, false)
held = await cashOf(alice)
await core.payCreator(bob, pm.id)
assert.equal((await core.readMarket(pm.id)).creatorPaid, true)
assert.ok((await cashOf(alice)) - held >= 500n * ONE - 2n, `the creator got the pool and what was left of the noise fund: ${(await cashOf(alice)) - held}`)
await assert.rejects(core.payCreator(bob, pm.id))
await assert.rejects(core.topUpFund(bob, pm.id, ONE), 'not after the outcome')
bal = await core.readBalances(alice.address)
assert.equal((await core.reveal(alice, [bal.owed.handle], 'markets'))[bal.owed.handle], 0n, 'nothing was held back')
await core.claimOwed(alice)
say('creator paid by anyone; nothing owed to alice')

// ---------------------------------------------------------------------------------------------------------------
// A batch whose totals never come back: anyone refunds it after a day.
// ---------------------------------------------------------------------------------------------------------------
t = await now()
const stuck = await core.createMarket(alice, {
  question: 'Will ETH close above its price now?',
  rules: 'YES if the feed is strictly above the strike at the resolve time.',
  tradingEnds: t + 3 * 86_400,
  resolveBy: t + 5 * 86_400,
  batchSeconds: 10,
  feeBps: 100,
  liquidity: 100n * ONE,
  blurBits: 22,
  openingPrice: 0.5,
  resolver: { kind: 'chainlink', feedAddress: feeds[1]!.address, strike: 'now', resolveTime: t + 4 * 86_400 },
})
held = await cashOf(alice)
await core.placeOrder(alice, { marketId: stuck.id, buyYes: 25n * ONE, buyNo: 0n, sellYes: 0n, sellNo: 0n })
await warp(11)
await core.sealBatch(bob, stuck.id)
await assert.rejects(core.voidStaleBatch(bob, stuck.id))
await warp(86_400)
await core.voidStaleBatch(bob, stuck.id)
let sk = await core.readMarket(stuck.id)
assert.equal(sk.sealedBatch, undefined)
assert.equal((await core.readBatches(stuck.id))[0]!.state, 'voided')
await core.settleOrders(alice, stuck.id)
assert.equal(await cashOf(alice), held, 'the order came back whole')
say('a stuck batch was refunded after a day')

// ---------------------------------------------------------------------------------------------------------------
// Governance: who owns what, the queue rebuilt from events, and a scheduled call run by anyone after its delay.
// ---------------------------------------------------------------------------------------------------------------
let gov = await core.readGovernance()
assert.equal(gov.governor, cfg.addresses.governor)
assert.equal(gov.owned.length, 3)
assert.ok(gov.owned.every((c) => c.governed), 'the governor owns the markets, the price resolver and the pots')
assert.equal(gov.admin.toLowerCase(), keeper.address.toLowerCase())
assert.equal(gov.guardian.toLowerCase(), keeper.address.toLowerCase(), 'one key on a local node')
assert.equal(gov.paused, false)
assert.equal(gov.queueError, undefined)
assert.equal(gov.queue.length, 0)
const governor = { address: cfg.addresses.governor, abi: veiledGovernorAbi } as const
const pauseCall = encodeFunctionData({ abi: veiledMarketsAbi, functionName: 'setPaused', args: [true] })
const salt = `0x${'00'.repeat(31)}01` as Hex
await keeper.wallet.writeContract({ ...governor, functionName: 'schedule', args: [cfg.addresses.markets, pauseCall, salt], account: keeper.account as never, chain })
await warp(2)
gov = await core.readGovernance()
assert.equal(gov.queue.length, 1)
let call = gov.queue[0]!
assert.equal(call.status, 'waiting')
assert.equal(call.targetName, 'Markets')
assert.equal(call.decoded?.name, 'setPaused')
assert.deepEqual(call.decoded?.args, [{ name: 'paused', value: 'yes' }])
const waits = Number(await client.readContract({ ...governor, functionName: 'delayOf', args: [cfg.addresses.markets, pauseCall] }))
assert.equal(call.readyAt - call.scheduledAt!, waits)
await assert.rejects(core.runScheduled(bob, call), 'not before its delay')
await warp(waits)
gov = await core.readGovernance()
call = gov.queue[0]!
assert.equal(call.status, 'ready')
await core.runScheduled(bob, call) // bob holds no role
await warp(2)
gov = await core.readGovernance()
assert.equal(gov.queue[0]!.status, 'executed')
assert.equal(gov.paused, true)
sk = await core.readMarket(stuck.id)
assert.equal(sk.paused, true, 'every market shows the pause')
await assert.rejects(core.placeOrder(alice, { marketId: stuck.id, buyYes: ONE, buyNo: 0n, sellYes: 0n, sellNo: 0n }), /paused/)
await keeper.wallet.writeContract({ ...governor, functionName: 'unpause', args: [], account: keeper.account as never, chain })
await warp(2)
assert.equal((await core.readGovernance()).paused, false)
say(`governor: owns all three; setPaused(true) waited ${waits / 3600} h and was run by bob; unpaused by the admin`)

// Last, because it moves the clock a month: a forecast whose reasons were never published is paid 30 days after its
// pot was settled.
await warp(stalePot.scoredAt! + 30 * 86_400 - (await now()) + 1)
await core.claimForecast(bob, stale.id, 0)
assert.equal((await core.readPotItems(stale.id))[0]!.claimed, true)
assert.equal((await core.readPotItems(stale.id))[0]!.reasonsPublished, false)
say('a forecast with lost reasons was paid 30 days after its pot was settled')

for (const s of [alice, bob, keeper]) (await s.sdk()).terminate?.()
console.log('CORE OK')
process.exit(0)
