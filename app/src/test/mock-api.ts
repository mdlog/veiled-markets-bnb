// A replacement for '@/lib/api' in component tests: the in-memory API under the test's control (no once-a-second
// clock, no other traders), with the demo wallet connected. Use it through vi.mock:
//
//   vi.mock('@/lib/api', async () => (await import('@/test/mock-api')).mockApiModule({ delays: false }))
import type { ReactNode } from 'react'
import { DEMO_SHARED_MARKET, DEMO_SHARER } from '@/lib/api/demo'
import { createMockApi, type MockOptions } from '@/lib/api/mock'
import * as types from '@/lib/api/types'

export function mockApiModule(options: MockOptions = {}) {
  return {
    ...types,
    apiKind: 'mock' as const,
    api: createMockApi({ connected: true, clock: false, bots: false, ...options }),
    ApiProvider: ({ children }: { children: ReactNode }) => children,
    demo: { sharer: DEMO_SHARER, sharedMarket: DEMO_SHARED_MARKET },
  }
}
