// Which chain this build talks to. Set at build time:
//   VITE_NETWORK=bsc-testnet (default) | local      VITE_RPC_URL=<your own RPC, optional>
//   VITE_FAUCET_URL=<the keeper's /faucet endpoint, optional: gas for burner wallets>
//
// The public endpoints below are also named in the content security policy of the built site (server.mjs and
// vercel.json, `connect-src`): an endpoint added here has to be added there, or the browser refuses it.
import { createPublicClient, defineChain, fallback, http, type Chain, type PublicClient } from 'viem'
import { bscTestnet } from 'viem/chains'
import { deployments, type Deployment } from './generated/deployments'
import type { ChainConfig } from './core'

const env = import.meta.env
const local = env.VITE_NETWORK === 'local'
const ownRpc: string | undefined = env.VITE_RPC_URL || undefined

const localChain = defineChain({
  id: 31337,
  name: 'Local node',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [ownRpc ?? 'http://127.0.0.1:8545'] } },
})

/** Public endpoints, tried in order. A build for real use should set VITE_RPC_URL to its own. */
const TESTNET_RPCS = [
  ...(ownRpc ? [ownRpc] : []),
  'https://bsc-testnet.bnbchain.org',
  'https://data-seed-prebsc-1-s1.bnbchain.org:8545',
  'https://bsc-testnet-rpc.publicnode.com',
]

const chain: Chain = local ? localChain : bscTestnet

/** The network, whether or not the contracts are on it. */
export const network = {
  name: local ? 'local' : 'bsc-testnet',
  chain,
  label: local ? 'Local node' : 'BNB Smart Chain Testnet',
  explorer: local ? '' : 'https://testnet.bscscan.com',
} as const satisfies Omit<ChainConfig, 'addresses'>

const addresses: Deployment | null = deployments[local ? 31337 : 97]

/** The network with the deployed contracts, or undefined while there is no deployment on it (see `notDeployed`). */
export const chainConfig: ChainConfig | undefined = addresses ? { ...network, addresses } : undefined

/** Why there is nothing to show, in words for the page; undefined when the contracts are deployed. */
export const notDeployed: string | undefined = addresses
  ? undefined
  : local
    ? 'There is no local deployment. Run scripts/local.sh, then restart the dev server.'
    : `Veiled Markets is not deployed on ${network.label} yet.`

export const rpcUrl = local ? localChain.rpcUrls.default.http[0] : TESTNET_RPCS[0]!
export const transport = local ? http(rpcUrl) : fallback(TESTNET_RPCS.map((url) => http(url, { batch: true })))
export const publicClient: PublicClient = createPublicClient({ chain, transport, pollingInterval: local ? 250 : 1000 })
export const faucetUrl: string | undefined = env.VITE_FAUCET_URL || undefined
export const isLocal = local
