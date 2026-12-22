// Types for csp.mjs (plain JS so server.mjs can import it without a build).
export interface BuildSettings {
  /** VITE_API */
  api?: string
  /** VITE_NETWORK */
  network?: string
  /** VITE_RPC_URL */
  rpcUrl?: string
  /** VITE_FAUCET_URL */
  faucetUrl?: string
}
export const TESTNET_RPCS: string[]
export const FHE_ENDPOINTS: string[]
export const LOCAL_RPC: string
export function connectSources(build?: BuildSettings): string[]
export function contentSecurityPolicy(build?: BuildSettings): string
export function buildFromEnv(env: Record<string, string | undefined>): BuildSettings
