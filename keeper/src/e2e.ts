// End-to-end run on a local node: two markets (a price question and a court question), three wallets, real
// ciphertexts through the SDK, the keeper doing every step. Exits non-zero if any amount is off.
//   anvil  +  LOCAL_STACK=1 forge test --match-path test/local/LocalStack.t.sol  +  forge script script/Deploy.s.sol
//   npm run e2e
import { parseAbi } from 'viem'
import assert from 'node:assert/strict'
import { chainNow, connect, fundWithCusdc, LOCAL_KEYS, log, mined, network, ONE, placeOrder, reveal, type Ctx } from './chain.js'
import { tick } from './keeper.js'
import { createMarket } from './markets.js'

if (network !== 'local') throw new Error('the end-to-end run moves the clock: local node only')

const keeper = connect(LOCAL_KEYS[0]!)
const alice = connect(LOCAL_KEYS[1]!)
const bob = connect(LOCAL_KEYS[2]!)
const feedAbi = parseAbi(['function push(int256 answer, uint256 updatedAt)'])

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
  resolveBy: now + 3600,
  batchSeconds: 10,
})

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

// ---------------------------------------------------------------- court question
const t = await chainNow(keeper)
const cid = await createMarket(keeper, {
  question: 'Did the demo go well?',
  rules: 'Voters decide. YES if the demo went well.',
  resolver: { kind: 'court', opens: t + 60, closes: t + 120 },
  tradingEnds: t + 60,
  resolveBy: t + 3600,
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
const vote = async (c: Ctx, choice: bigint) => {
  await mined(c, 'mint bond', c.usdc.write.mint([c.address, bond]))
  await mined(c, 'approve court', c.usdc.write.approve([c.deployment.court, bond]))
  const { encryptedValues, inputProof } = await c.sdk.encrypt({
    values: [{ value: choice, type: 'euint8' }],
    contractAddress: c.deployment.court,
    userAddress: c.address,
  })
  await mined(c, 'vote', c.court.write.vote([question, encryptedValues[0] as `0x${string}`, inputProof as `0x${string}`]))
}
await vote(keeper, 1n)
await vote(alice, 1n)
await vote(bob, 2n)
const [aliceVote] = await reveal(alice, alice.deployment.court, [await alice.court.read.voteOf([question, alice.address])])
assert.equal(aliceVote, 1n, 'a voter can read back their own ballot')
const before = { alice: await cusdc(alice), bob: await cusdc(bob) }
await warp(61)
await tick(keeper) // counts, pays voters, resolves
await tick(keeper) // pays traders
const q = await keeper.court.read.questions([question])
assert.equal(q[3], 1, 'the court said YES')
assert.deepEqual([q[8], q[9]], [2, 1], 'two YES, one NO')
assert.equal((await keeper.markets.read.getMarket([cid])).outcome, 1)
// two winners split three bonds; alice also redeems her YES shares
assert.equal((await cusdc(alice)) - before.alice, (bond * 3n) / 2n + c1.yes, 'alice: 1.5 bonds + 1 USDC per share')
assert.equal((await cusdc(bob)) - before.bob, 0n, 'the losing voter gets nothing back')
log(`court market resolved YES by 2 votes to 1; alice received ${(await cusdc(alice)) - before.alice}`)

for (const c of [keeper, alice, bob]) c.sdk.terminate?.()
log('END-TO-END OK')
process.exit(0)
