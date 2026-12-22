// Drives the app's chain core against a local node, with no browser and no keeper: every button's transaction and
// every read the screens make. Run scripts/local.sh first.   npx tsx test/core.local.ts
import assert from 'node:assert/strict'
import { createPublicClient, createWalletClient, defineChain, http, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { ZamaSDK, MemoryStorage, cleartext } from '@zama-fhe/sdk'
import { createConfig } from '@zama-fhe/sdk/viem'
import { anvil as fheAnvil, type FheChain } from '@zama-fhe/sdk/chains'
import { createCore, type ChainConfig, type Session } from '../src/lib/chain/core'
import { sealedCourtAbi } from '../src/lib/chain/generated/abis'
import { deployments } from '../src/lib/chain/generated/deployments'
import { LOCAL_STACK } from '../src/lib/chain/local-stack'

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
  resolveBy: t + 200 + 2 * disputeWindow + 7200, // voting, a dispute window, a second vote, two hours for the counts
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

for (const s of [alice, bob, keeper]) (await s.sdk()).terminate?.()
console.log('CORE OK')
process.exit(0)
