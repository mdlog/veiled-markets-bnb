/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Which implementation of src/lib/api to use: 'mock' (default) or 'chain'. */
  readonly VITE_API?: 'mock' | 'chain'
  /** With VITE_API=chain: 'bsc-testnet' (default) or 'local' (a node prepared by scripts/local.sh). */
  readonly VITE_NETWORK?: 'bsc-testnet' | 'local'
  /** With VITE_API=chain: your own RPC endpoint, tried before the public ones. */
  readonly VITE_RPC_URL?: string
  /** With VITE_API=chain: the keeper's /faucet endpoint, which sends a little test BNB to a wallet that has none. */
  readonly VITE_FAUCET_URL?: string
  /** The public source repository, linked from the footer when set. */
  readonly VITE_REPO_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
