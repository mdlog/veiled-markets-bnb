// End-to-end run on a local node: two markets (a price question and a court question), three wallets, real
// ciphertexts through the SDK, the keeper doing every step. Exits non-zero if any amount is off.
//   anvil  +  LOCAL_STACK=1 forge test --match-path test/local/LocalStack.t.sol  +  forge script script/Deploy.s.sol
//   npm run e2e
import { keccak256, parseAbi, toHex } from 'viem'
import assert from 'node:assert/strict'
import { chainNow, connect, fundWithCusdc, LOCAL_KEYS, log, mined, network, ONE, placeOrder, reveal, type Ctx } from './chain.js'
import { tick } from './keeper.js'
import { createMarket } from './markets.js'
import { openPot, reasonsText, sendForecast } from './pots.js'

if (network !== 'local') throw new Error('the end-to-end run moves the clock: local node only')

const keeper = connect(LOCAL_KEYS[0]!)
const alice = connect(LOCAL_KEYS[1]!)
const bob = connect(LOCAL_KEYS[2]!)
const feedAbi = parseAbi(['function push(int256 answer, uint256 updatedAt)'])
// three more wallets for the evidence pot, so that its payments do not mix with the traders' balances
const [carol, dave, erin] = ['carol', 'dave', 'erin'].map((name) => connect(keccak256(toHex(`veiled-e2e-${name}`)))) as [Ctx, Ctx, Ctx]
for (const c of [carol, dave, erin]) {
  await keeper.publicClient.request({ method: 'anvil_setBalance' as never, params: [c.address, '0x56BC75E2D63100000'] as never })
}

async function warp(seconds: number) {
  await keeper.publicClient.request({ method: 'evm_increaseTime' as never, params: [seconds] as never })
  await keeper.publicClient.request({ method: 'evm_mine' as never, params: [] as never })
}
const cusdc = async (c: Ctx) =>
  (await reveal(c, c.deployment.token, [await c.token.read.confidentialBalanceOf([c.address])]))[0]!
const shares = async (c: Ctx, id: bigint) => {
  const [yes, no] = await c.markets.read.positionOf([id, c.address])
  const [y, n] = await reveal(c, c.deployment.markets, [yes, no])
  return { yes: y!, no: n! }
}
/** Runs the keeper until a batch that was open has been sealed, cleared and filled. */
async function runBatch(seconds: number) {
  await warp(seconds + 1)
  await tick(keeper) // seals
  await tick(keeper) // clears and fills
}

// ---------------------------------------------------------------- price question
const now = await chainNow(keeper)
const feed = keeper.deployment.feedBtc
const id = await createMarket(keeper, {
  question: 'Will BTC be above $88,000 five minutes from now?',
  rules: 'Resolves YES if the BTC / USD feed is strictly above $88,000 at the resolve time, NO otherwise.',
  resolver: { kind: 'chainlink', feed, strike: 88_000n * 10n ** 8n, resolveTime: now + 300 },
  tradingEnds: now + 240,
  resolveBy: now + 3 * 3600,
  batchSeconds: 10,
})

// an evidence pot on the market: three sealed forecasts against a prior of 50%, one of them with written reasons
const potId = await openPot(keeper, { market: id, cutoff: now + 200, epochSeconds: 60 })
const reasons = reasonsText('The feed printed 88,400 a minute ago and has not been below the line today.', ['https://data.chain.link/'])
const items = [await sendForecast(carol, potId, 80, reasons), await sendForecast(dave, potId, 20), await sendForecast(erin, potId, 60)]
assert.deepEqual(items, [0, 1, 2])
const sealed = await keeper.pots.read.getItems([potId, 0, 3])
assert.equal((await keeper.pots.read.getPot([potId])).prior, 5000, "every item is scored against the pot's prior: the market's price when the pot opened")
assert.equal((await reveal(carol, carol.deployment.pots, [sealed[0]!.forecast]))[0], 8000n, 'a sender can read back their own forecast')
await assert.rejects(reveal(dave, dave.deployment.pots, [sealed[0]!.forecast]), 'nobody else can')

await fundWithCusdc(alice, 1000n * ONE)
await fundWithCusdc(bob, 1000n * ONE)
const start = { alice: await cusdc(alice), bob: await cusdc(bob) }
assert.ok(start.alice >= 1000n * ONE && start.bob >= 1000n * ONE, 'shielded balances can be read back')

await placeOrder(alice, id, [50n * ONE, 0n, 0n, 0n]) // alice buys YES with 50
await placeOrder(bob, id, [0n, 30n * ONE, 0n, 0n]) // bob buys NO with 30
assert.equal(await cusdc(alice), start.alice - 50n * ONE, 'the order takes the cash at once')
await runBatch(10)

const b1 = await keeper.markets.read.getBatch([id, 1])
assert.equal(b1.state, 2, 'batch 1 cleared')
const crowd = await keeper.pots.read.getPot([potId])
assert.deepEqual([crowd.forecast, crowd.forecastItems], [5333, 3], 'the keeper opened the mean of the three forecasts, and only the mean')
log(`crowd forecast opened: ${(crowd.forecast / 100).toFixed(1)}% from ${crowd.forecastItems} sealed forecasts`)
const price1 = Number(b1.price) / 1e18
const a1 = await shares(alice, id)
const o1 = await shares(bob, id)
log(`batch 1 cleared at ${price1.toFixed(4)}; opened totals: buy YES ${b1.totalBuyYes}, buy NO ${b1.totalBuyNo} (orders were 50 and 30 USDC)`)
log(`alice holds ${a1.yes} YES, bob holds ${o1.no} NO`)
assert.ok(b1.totalBuyYes > 50n * ONE && b1.totalBuyNo > 30n * ONE, 'the opened totals include the noise order')
// 1% fee, one price for everybody
const expectYes = Number(50n * ONE) * 0.99 / price1
const expectNo = Number(30n * ONE) * 0.99 / (1 - price1)
assert.ok(Math.abs(Number(a1.yes) - expectYes) < 5, `alice's fill ${a1.yes} vs ${expectYes}`)
assert.ok(Math.abs(Number(o1.no) - expectNo) < 5, `bob's fill ${o1.no} vs ${expectNo}`)

// alice sells half, bob cancels an order
await placeOrder(alice, id, [0n, 0n, a1.yes / 2n, 0n])
await placeOrder(bob, id, [0n, 5n * ONE, 0n, 0n])
await mined(bob, 'bob cancels', bob.markets.write.cancelOrder([id]))
assert.equal(await cusdc(bob), start.bob - 30n * ONE, 'a cancelled order returns the cash')
await runBatch(10)
const b2 = await keeper.markets.read.getBatch([id, 2])
assert.equal(b2.state, 2, 'batch 2 cleared')
const a2 = await shares(alice, id)
const aliceCash = await cusdc(alice)
const sold = Number(a1.yes / 2n) * (Number(b2.price) / 1e18) // the fee is charged on buys only
log(`batch 2 cleared at ${(Number(b2.price) / 1e18).toFixed(4)}; alice sold ${a1.yes / 2n} YES for ${aliceCash - (start.alice - 50n * ONE)}`)
assert.equal(a2.yes, a1.yes - a1.yes / 2n)
assert.ok(Math.abs(Number(aliceCash - (start.alice - 50n * ONE)) - sold) < 5, `sale proceeds vs ${sold}`)

// the feed moves above the strike before the time, and reports once more after it
await mined(keeper, 'feed 89,000', keeper.walletClient.writeContract({ address: feed, abi: feedAbi, functionName: 'push', args: [89_000n * 10n ** 8n, BigInt(await chainNow(keeper))] }))
await warp(310)
await mined(keeper, 'feed 89,500', keeper.walletClient.writeContract({ address: feed, abi: feedAbi, functionName: 'push', args: [89_500n * 10n ** 8n, BigInt(await chainNow(keeper))] }))
await tick(keeper) // settles the question and resolves the market
await tick(keeper) // pays everybody
const k = await keeper.markets.read.getMarket([id])
assert.equal(k.outcome, 1, 'the market resolved YES')
assert.equal(await cusdc(alice), aliceCash + a2.yes, 'each YES share paid 1 USDC')
assert.equal(await cusdc(bob), start.bob - 30n * ONE, 'NO shares paid nothing')
assert.equal(k.creatorPaid, true)
log(`price market resolved YES: alice ${await cusdc(alice)}, bob ${await cusdc(bob)}`)

// the pot: by now the keeper has taken the outcome and fixed the scores; the next pass pays
const paidOf = async (c: Ctx, index: number) => {
  const item = (await keeper.pots.read.getItems([potId, index, 1]))[0]!
  return item.claimed ? (await reveal(c, c.deployment.pots, [item.paid]))[0]! : null
}
await tick(keeper)
const scored = await keeper.pots.read.getPot([potId])
assert.equal(scored.scored, true, 'the pot was scored')
assert.deepEqual([scored.pos, scored.neg], [30_000_000n, 39_000_000n], 'credits: +0.21 and +0.09 against -0.39')
assert.equal(await paidOf(carol, 0), null, 'an item with reasons waits until they are published')
const near = (got: bigint | null, want: bigint, what: string) => assert.ok(got !== null && got - want <= 2n && want - got <= 2n, `${what}: ${got} vs ${want}`)
near(await paidOf(dave, 1), (5n * ONE * 61n) / 100n, 'a forecast of 20% lost 39% of its stake')
near(await paidOf(erin, 2), (5n * ONE * 109n) / 100n, 'a forecast of 60% gained 9% of its stake')
await mined(carol, 'carol publishes her reasons', carol.pots.write.publishReasons([potId, 0, reasons]))
await tick(keeper)
near(await paidOf(carol, 0), (5n * ONE * 121n) / 100n, 'a forecast of 80% gained 21% of its stake')
assert.equal(await keeper.pots.read.fundedBy([potId, keeper.address]), 0n, 'the opener got the unspent subsidy back')
assert.ok((await keeper.pots.read.seed()) > 19n * ONE / 10n, 'what the losing forecast forfeited is in the seed')
log(`evidence pot paid: carol ${await paidOf(carol, 0)}, dave ${await paidOf(dave, 1)}, erin ${await paidOf(erin, 2)}; seed ${await keeper.pots.read.seed()}`)

// ---------------------------------------------------------------- court question, disputed
const DAY = 86_400
const t = await chainNow(keeper)
const cid = await createMarket(keeper, {
  question: 'Did the demo go well?',
  rules: 'Voters decide. YES if the demo went well.',
  resolver: { kind: 'court', opens: t + 60, closes: t + 120 },
  tradingEnds: t + 60,
  resolveBy: t + 5 * DAY,
  batchSeconds: 10,
  openingPercent: 30,
})
await placeOrder(alice, cid, [20n * ONE, 0n, 0n, 0n])
await runBatch(10)
const c1 = await shares(alice, cid)
assert.ok(c1.yes > 0n)
await warp(60)
const question = (await keeper.markets.read.getMarket([cid])).questionId
const bond = await keeper.court.read.bond()
const window = Number(await keeper.court.read.disputeWindow())
const vote = async (c: Ctx, id: `0x${string}`, choice: bigint, amount: bigint) => {
  await mined(c, 'mint bond', c.usdc.write.mint([c.address, amount]))
  await mined(c, 'approve court', c.usdc.write.approve([c.deployment.court, amount]))
  const { encryptedValues, inputProof } = await c.sdk.encrypt({
    values: [{ value: choice, type: 'euint8' }],
    contractAddress: c.deployment.court,
    userAddress: c.address,
  })
  await mined(c, 'vote', c.court.write.vote([id, encryptedValues[0] as `0x${string}`, inputProof as `0x${string}`]))
}
await vote(keeper, question, 1n, bond)
await vote(alice, question, 1n, bond)
await vote(bob, question, 2n, bond)
const [aliceVote] = await reveal(alice, alice.deployment.court, [await alice.court.read.voteOf([question, alice.address])])
assert.equal(aliceVote, 1n, 'a voter can read back their own ballot')
const before = { alice: await cusdc(alice), bob: await cusdc(bob) }
await warp(61)
await tick(keeper) // counts: YES 2, NO 1
let q = await keeper.court.read.questions([question])
assert.deepEqual([q[3], q[8], q[9]], [1, 2, 1], 'the count says YES by two votes to one')
assert.deepEqual(await keeper.court.read.resultOf([question]), [false, 0], 'a count can be disputed, so it is not the answer yet')
assert.equal((await keeper.markets.read.getMarket([cid])).outcome, 0, 'and the market waits')

// bob disputes: twice what the three voters bonded. A second vote opens, at twice the bond.
const disputeBond = await bob.court.read.disputeBondOf([question])
assert.equal(disputeBond, 6n * bond)
await mined(bob, 'mint the dispute bond', bob.usdc.write.mint([bob.address, disputeBond]))
await mined(bob, 'approve court', bob.usdc.write.approve([bob.deployment.court, disputeBond]))
await mined(bob, 'bob disputes the count', bob.court.write.dispute([question]))
const second = (await keeper.court.read.questions([question]))[16]
await vote(keeper, second, 1n, 2n * bond)
await vote(alice, second, 1n, 2n * bond)
await vote(carol, second, 1n, 2n * bond)
await vote(bob, second, 2n, 2n * bond)
await tick(keeper)
assert.equal((await keeper.markets.read.getMarket([cid])).outcome, 0, 'the market waits for the second vote')
await warp(window + 1)
await tick(keeper) // counts the second vote, pays the voters of both, resolves
await tick(keeper) // pays traders
q = await keeper.court.read.questions([question])
assert.deepEqual(await keeper.court.read.resultOf([question]), [true, 1], 'the second vote confirmed YES')
assert.equal(q[19], 4, "the disputer's bond went to the second vote's winners")
assert.equal((await keeper.markets.read.getMarket([cid])).outcome, 1)
// alice: half of the first vote's three bonds, a third of the second vote's four double bonds and the dispute
// bond, and 1 USDC per YES share
const firstShare = (3n * bond) / 2n
const secondShare = (4n * 2n * bond + disputeBond) / 3n
assert.equal((await cusdc(alice)) - before.alice, firstShare + secondShare + c1.yes, 'alice: both winning shares and her YES shares')
assert.equal((await cusdc(bob)) - before.bob, 0n, 'the voter who lost twice gets nothing back')
log(`court market resolved YES after a dispute; alice received ${(await cusdc(alice)) - before.alice}`)

for (const c of [keeper, alice, bob, carol, dave, erin]) c.sdk.terminate?.()
log('END-TO-END OK')
process.exit(0)
