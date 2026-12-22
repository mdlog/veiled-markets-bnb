// Facts about the in-memory API's sample data that a page may mention in demo mode (see index.ts `demo`). Kept apart
// from mock.ts so naming them does not pull the whole mock into a chain build.
import type { Address } from './types'

export const DEMO_WALLET: Address = '0x71C7656EC7ab88b098defB751B7401B5f6d8976F'
/** A wallet that has shared its shares in DEMO_SHARED_MARKET with the demo wallet. */
export const DEMO_SHARER: Address = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
export const DEMO_SHARED_MARKET = 2
