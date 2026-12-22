// Placeholder for the BNB Smart Chain testnet implementation of the Api (wagmi, viem and the Zama SDK live here and
// nowhere else). index.ts loads this file only when VITE_API=chain.
//
// This module must export `api: Api`. It may also export `Provider`, a component that main.tsx wraps the app in (see
// ApiModule in index.ts): the place for a wallet provider. It is rendered inside the QueryClientProvider of
// src/lib/query.ts.
import type { Api } from './types'

function notWired(): never {
  throw new Error('The chain implementation is not wired yet. Run the app with VITE_API=mock (the default).')
}

export const api: Api = notWired()
