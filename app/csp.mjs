// The content security policy of the built site, in one place: server.mjs sends it, the build records the policy of
// the bundle it made (dist/csp.json, see vite.config.ts), and vercel.json carries a copy of the testnet one
// (src/csp.test.ts fails if that copy, or the list of RPC endpoints in src/lib/chain/config.ts, drifts from this file).
//
// What the app needs beyond its own files:
//   script-src 'wasm-unsafe-eval'   the encryption runtime is WebAssembly; nothing else is evaluated
//   worker-src blob:                the runtime's worker starts its thread pool from blob: URLs
//   style-src 'unsafe-inline'       React and the animation library set style attributes; index.html has one <style>
//   connect-src                     the chain's RPC endpoints, Zama's relayer, the bucket the relayer names for the
//                                   network's public key, the Sepolia RPC the SDK checks that key against, the faucet
//   connect-src data:               the runtime reads its WASM, which ships inside its script as base64, with
//                                   fetch("data:…"). Blocked, it falls back to decoding by hand and still works, but
//                                   every load logs a policy violation. A data: URL reaches no server.

/** Public RPC endpoints of BNB Smart Chain testnet: the same list as TESTNET_RPCS in src/lib/chain/config.ts. */
export const TESTNET_RPCS = [
  'https://bsc-testnet.bnbchain.org',
  'https://data-seed-prebsc-1-s1.bnbchain.org:8545',
  'https://bsc-testnet-rpc.publicnode.com',
]

/** What the Zama SDK talks to on the testnet (its `bscTestnet` preset). */
export const FHE_ENDPOINTS = [
  // the relayer: public key location, input proofs, decryptions
  'https://relayer.testnet.zama.org',
  // where the relayer's /keyurl points for the network's public key and CRS
  'https://zama-mpc-testnet-public-efd88e2b.s3.eu-west-1.amazonaws.com',
  // the preset verifies that key against a contract on Sepolia, through this RPC
  'https://ethereum-sepolia-rpc.publicnode.com',
]

export const LOCAL_RPC = 'http://127.0.0.1:8545'

const origin = (url) => {
  try {
    return new URL(url).origin
  } catch {
    return undefined
  }
}

/**
 * @param {{ api?: string, network?: string, rpcUrl?: string, faucetUrl?: string }} [build] the VITE_* values the bundle
 *   was built with. A mock build connects to nothing.
 */
export function connectSources(build = {}) {
  if (build.api !== 'chain') return []
  const own = [build.rpcUrl, build.faucetUrl].map((u) => u && origin(u)).filter(Boolean)
  const fixed = build.network === 'local' ? (build.rpcUrl ? [] : [LOCAL_RPC]) : [...TESTNET_RPCS, ...FHE_ENDPOINTS]
  return [...new Set(['data:', ...fixed, ...own])]
}

/** The policy as one header value. */
export function contentSecurityPolicy(build = {}) {
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    ["connect-src 'self'", ...connectSources(build)].join(' '),
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
}

/** The build settings as the environment gives them (the names Vite reads). */
export const buildFromEnv = (env) => ({ api: env.VITE_API, network: env.VITE_NETWORK, rpcUrl: env.VITE_RPC_URL, faucetUrl: env.VITE_FAUCET_URL })
