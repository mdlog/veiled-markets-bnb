// Clients, contracts and the Zama SDK for one wallet on one network.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  fallback,
  getContract,
  http,
  type Address,
  type Hex,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { bscTestnet as viemBscTestnet } from 'viem/chains'
import { ZamaSDK, MemoryStorage, cleartext } from '@zama-fhe/sdk'
import { createConfig } from '@zama-fhe/sdk/viem'
import { node } from '@zama-fhe/sdk/node'
import { anvil as fheAnvil, bscTestnet as fheBscTestnet, type FheChain } from '@zama-fhe/sdk/chains'
import {
  veiledMarketsAbi,
  veiledLensAbi,
  chainlinkResolverAbi,
  sealedCourtAbi,
  evidencePotsAbi,
  confidentialTokenAbi,
  usdcAbi,
  priceFeedAbi,
} from '../../abi/abis.js'

const here = dirname(fileURLToPath(import.meta.url))

export type Network = 'local' | 'bsc-testnet'

export interface Deployment {
  chainId: number
  markets: Address
  lens: Address
  pots: Address
  chainlinkResolver: Address
  court: Address
  token: Address
  usdc: Address
  feedBtc: Address
  feedEth: Address
  feedBnb: Address
}

export const network: Network = process.env.NETWORK === 'bsc-testnet' ? 'bsc-testnet' : 'local'

const local = defineChain({
  id: 31337,
  name: 'Local',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['http://127.0.0.1:8545'] } },
})

/** Public endpoints of BNB Smart Chain testnet, the same the web app falls back over. */
const TESTNET_RPCS = [
  'https://bsc-testnet.bnbchain.org',
  'https://data-seed-prebsc-1-s1.bnbchain.org:8545',
  'https://bsc-testnet-rpc.publicnode.com',
]

/**
 * The endpoints the keeper uses, in order: `RPC_URL` (one, or several separated by commas), then on the test network
 * the public ones. A call that fails on one endpoint is tried on the next, so one provider going down does not stop
 * the keeper.
 */
export const rpcUrls: string[] = [
  ...(process.env.RPC_URL ?? '').split(',').map((u) => u.trim()).filter(Boolean),
  ...(network === 'local' ? (process.env.RPC_URL ? [] : ['http://127.0.0.1:8545']) : TESTNET_RPCS),
].filter((u, i, all) => all.indexOf(u) === i)
/** The first endpoint: what the logs name and what the Zama SDK reads the chain through. */
export const rpcUrl = rpcUrls[0]!

export function loadDeployment(): Deployment {
  const chainId = network === 'local' ? 31337 : 97
  const file = process.env.DEPLOYMENT ?? resolve(here, `../../contracts/deployments/${chainId}.json`)
  return JSON.parse(readFileSync(file, 'utf8')) as Deployment
}

/**
 * The cleartext stack that @fhevm/forge installs on a local node signs with these EIP-712 domains (read them back
 * with `cast call <verifier> "eip712Domain()"`); the SDK's own local preset assumes Hardhat's.
 */
export const LOCAL_STACK = {
  gatewayChainId: 100733346448153,
  verifyingContractAddressDecryption: '0xEaaA2FC6BC259dF015Aa7Dc8e59e0B67df622721',
  verifyingContractAddressInputVerification: '0x6189F6c0c3E40B4a3c72ec86262295D78d845297',
} as const

/** Anvil's well-known first accounts. They hold nothing of value and work only on a local node. */
export const LOCAL_KEYS: Hex[] = [
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
]

/** The keeper's key: KEEPER_KEY, or the file KEEPER_KEY_FILE (default ~/.veiled-markets-bnb/keeper.key). */
export function loadKey(): Hex {
  if (network === 'local' && !process.env.KEEPER_KEY && !process.env.KEEPER_KEY_FILE) return LOCAL_KEYS[0]!
  const raw =
    process.env.KEEPER_KEY ??
    readFileSync(process.env.KEEPER_KEY_FILE ?? resolve(homedir(), '.veiled-markets-bnb/keeper.key'), 'utf8')
  const key = raw.trim()
  return (key.startsWith('0x') ? key : `0x${key}`) as Hex
}

export function connect(key: Hex, deployment = loadDeployment()) {
  const account = privateKeyToAccount(key)
  const chain = network === 'local' ? local : viemBscTestnet
  const transport = rpcUrls.length === 1 ? http(rpcUrl) : fallback(rpcUrls.map((url) => http(url)))
  const publicClient = createPublicClient({ chain, transport, pollingInterval: network === 'local' ? 100 : 1000 })
  const plain = createWalletClient({ account, chain, transport })
  // Half again as much gas as estimated: the estimate is made one block before the transaction runs, and what a
  // batch costs can differ between the two (on a local node, even with the random numbers drawn). Both ways of
  // sending are wrapped: a contract's `write.*` goes through `writeContract`, which does not pass through an
  // overridden `sendTransaction`.
  const padded = (estimate: bigint) => (estimate * 3n) / 2n
  const walletClient = plain.extend(() => ({
    sendTransaction: (async (args: Parameters<typeof plain.sendTransaction>[0]) => {
      if (args.gas !== undefined) return plain.sendTransaction(args)
      const estimate = await publicClient.estimateGas({ ...(args as object), account: account.address } as never)
      return plain.sendTransaction({ ...args, gas: padded(estimate) } as never)
    }) as typeof plain.sendTransaction,
    writeContract: (async (args: Parameters<typeof plain.writeContract>[0]) => {
      if (args.gas !== undefined) return plain.writeContract(args)
      const estimate = await publicClient.estimateContractGas({ ...(args as object), account: account.address } as never)
      return plain.writeContract({ ...args, gas: padded(estimate) } as never)
    }) as typeof plain.writeContract,
  }))

  const fheChain = (network === 'local' ? { ...fheAnvil, ...LOCAL_STACK, network: rpcUrl } : { ...fheBscTestnet, network: rpcUrl }) as FheChain
  const sdk = new ZamaSDK(
    createConfig({
      chains: [fheChain],
      publicClient,
      walletClient,
      storage: new MemoryStorage(),
      relayers: { [fheChain.id]: network === 'local' ? cleartext() : node() },
    }),
  )

  const client = { public: publicClient, wallet: walletClient }
  return {
    account,
    address: account.address,
    deployment,
    publicClient,
    walletClient,
    sdk,
    markets: getContract({ address: deployment.markets, abi: veiledMarketsAbi, client }),
    lens: getContract({ address: deployment.lens, abi: veiledLensAbi, client }),
    chainlink: getContract({ address: deployment.chainlinkResolver, abi: chainlinkResolverAbi, client }),
    court: getContract({ address: deployment.court, abi: sealedCourtAbi, client }),
    pots: getContract({ address: deployment.pots, abi: evidencePotsAbi, client }),
    token: getContract({ address: deployment.token, abi: confidentialTokenAbi, client }),
    usdc: getContract({ address: deployment.usdc, abi: usdcAbi, client }),
    feed: (address: Address) => getContract({ address, abi: priceFeedAbi, client }),
  }
}

export type Ctx = ReturnType<typeof connect>

export const ZERO_HANDLE = `0x${'00'.repeat(32)}` as Hex
export const ONE = 1_000_000n // 1 USDC
export const WAD = 10n ** 18n
export const MAX_UINT48 = 2 ** 48 - 1

/** Chain time in seconds. On a local node this can run ahead of the clock. */
export async function chainNow(ctx: Ctx): Promise<number> {
  return Number((await ctx.publicClient.getBlock({ blockTag: 'latest' })).timestamp)
}

/** Sends a transaction and waits for it. Throws if it reverts. */
export async function mined(ctx: Ctx, what: string, hash: Promise<Hex>): Promise<Hex> {
  const h = await hash
  const receipt = await ctx.publicClient.waitForTransactionReceipt({ hash: h })
  if (receipt.status !== 'success') throw new Error(`${what}: transaction ${h} reverted`)
  log(`${what} ✓ ${h} (gas ${receipt.gasUsed})`)
  return h
}

export function log(...args: unknown[]) {
  console.log(new Date().toISOString().slice(11, 19), ...args)
}

/** Encrypts an order's four amounts for the markets contract. */
export async function encryptOrder(ctx: Ctx, amounts: [bigint, bigint, bigint, bigint]) {
  const { encryptedValues, inputProof } = await ctx.sdk.encrypt({
    values: amounts.map((value) => ({ value, type: 'euint64' as const })),
    contractAddress: ctx.deployment.markets,
    userAddress: ctx.address,
  })
  return { handles: encryptedValues as [Hex, Hex, Hex, Hex], proof: inputProof as Hex }
}

export async function placeOrder(ctx: Ctx, id: bigint, amounts: [bigint, bigint, bigint, bigint]) {
  const market = await ctx.markets.read.getMarket([id])
  const { handles, proof } = await encryptOrder(ctx, amounts)
  return mined(
    ctx,
    `order in market ${id}`,
    ctx.markets.write.placeOrder([id, market.rulesHash, handles[0], handles[1], handles[2], handles[3], proof]),
  )
}

/** Makes sure the wallet holds `amount` of cUSDC and that the markets contract may take it: mint, shield, approve. */
export async function fundWithCusdc(ctx: Ctx, amount: bigint) {
  await mined(ctx, 'mint test USDC', ctx.usdc.write.mint([ctx.address, amount]))
  await mined(ctx, 'approve wrapper', ctx.usdc.write.approve([ctx.deployment.token, amount]))
  await mined(ctx, 'shield', ctx.token.write.wrap([ctx.address, amount]))
  if (!(await ctx.token.read.isOperator([ctx.address, ctx.deployment.markets]))) {
    await mined(ctx, 'allow markets', ctx.token.write.setOperator([ctx.deployment.markets, MAX_UINT48]))
  }
}

/** Decrypts values the wallet is allowed to read. */
export async function reveal(ctx: Ctx, contract: Address, handles: Hex[]): Promise<bigint[]> {
  const wanted = handles.filter((h) => h !== ZERO_HANDLE)
  const got = wanted.length
    ? await ctx.sdk.decryption.decryptValues(wanted.map((encryptedValue) => ({ encryptedValue, contractAddress: contract })))
    : {}
  return handles.map((h) => (h === ZERO_HANDLE ? 0n : BigInt((got as Record<string, bigint | boolean>)[h] ?? 0n)))
}
