// The one door between the pages and the data. Pages and components import from '@/lib/api' and nothing below it.
//
//   VITE_API=mock   (default) the in-memory implementation: sample markets whose batches really advance.
//   VITE_API=chain  a real network (./chain, loaded only then): BNB Smart Chain testnet, or with VITE_NETWORK=local
//                   a node prepared by scripts/local.sh.
//
// The choice is made once, when the module loads. Both implementations are separate chunks, so a chain build does not
// ship the mock and a mock build does not ship the wallet and encryption libraries.
import type { ComponentType, ReactNode } from 'react'
import { DEMO_SHARED_MARKET, DEMO_SHARER } from './demo'
import type { Address, Api } from './types'

export * from './types'

export type ApiKind = 'mock' | 'chain'
export const apiKind: ApiKind = import.meta.env.VITE_API === 'chain' ? 'chain' : 'mock'

/**
 * What an implementation module exports: the `api`, and, if its hooks need React context (a wallet provider, say), a
 * `Provider` that main.tsx wraps the whole app in. The Provider is rendered inside the app's QueryClientProvider
 * (src/lib/query.ts), so an implementation can use TanStack Query with the app's client.
 */
export interface ApiModule {
  api: Api
  Provider?: ComponentType<{ children: ReactNode }>
}

const impl: ApiModule = apiKind === 'chain' ? await import('./chain') : await import('./mock')

export const api: Api = impl.api

/** The implementation's context provider, or nothing. */
export const ApiProvider: ComponentType<{ children: ReactNode }> = impl.Provider ?? (({ children }) => children)

/** Sample facts a page may point at while the data is the in-memory demo; undefined on chain. */
export const demo: { sharer: Address; sharedMarket: number } | undefined =
  apiKind === 'mock' ? { sharer: DEMO_SHARER, sharedMarket: DEMO_SHARED_MARKET } : undefined
