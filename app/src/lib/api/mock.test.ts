import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockApi, type MockApi } from './mock'
import { ActionError, NO_HANDLE, type Step } from './types'

const USDC = 1_000_000n
const START = new Date('2027-01-10T12:00:00Z')

/** The mock with nothing happening unless the test makes it happen: no other traders, no clock, no waiting. */
const quiet = () => createMockApi({ delays: false, bots: false, connected: true, clock: false })

/** What the pages read about one market. */
function watch(api: MockApi, id: number) {
  return renderHook(() => ({
    market: api.useMarket(id).data,
    batches: api.useBatches(id).data ?? [],
    position: api.usePositions([id]).data?.[0],
    balances: api.useBalances().data,
  }))
}

/** Moves the clock forward and lets the chain take one step, as its once-a-second clock would. */
function pass(api: MockApi, seconds: number) {
  act(() => {
    vi.advanceTimersByTime(seconds * 1000)
    api.mock.tick()
  })
}

describe('the mock chain', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(START)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('starts with markets of both resolver kinds in every state the pages have to show', () => {
    const api = quiet()
    const { result } = renderHook(() => api.useMarkets().data ?? [])
    const markets = result.current
    expect(markets.length).toBeGreaterThanOrEqual(6)
    expect(markets.length).toBeLessThanOrEqual(11)
    expect(new Set(markets.map((m) => m.resolver.kind))).toEqual(new Set(['chainlink', 'court']))
    expect(new Set(markets.map((m) => m.outcome))).toEqual(new Set(['open', 'yes', 'no', 'invalid']))
    expect(markets.some((m) => m.sealedBatch !== undefined)).toBe(true)
    for (const m of markets) {
      expect(m.price).toBeGreaterThan(0)
      expect(m.price).toBeLessThan(1)
      expect(m.rulesHash).toMatch(/^0x[0-9a-f]{64}$/)
    }
  })

  it('takes a batch from open to sealed to cleared, and fills the order in it', async () => {
    const api = quiet()
    const view = watch(api, 2)
    const market = () => view.result.current.market!
    const position = () => view.result.current.position!
    const batch = (id: number) => view.result.current.batches.find((b) => b.id === id)

    expect(market().outcome).toBe('open')
    expect(market().sealedBatch).toBeUndefined()
    const cleared = market().clearedBatches
    const yesBefore = api.mock.peek(position().yes.handle) ?? 0n
    const cashBefore = api.mock.cusdc()
    const handleBefore = view.result.current.balances!.cusdc.handle

    // An order needs the one-time approval first.
    await expect(api.placeOrder({ marketId: 2, buyYes: 10n * USDC, buyNo: 0n, sellYes: 0n, sellNo: 0n })).rejects.toBeInstanceOf(ActionError)
    await act(() => api.approveMarkets())
    expect(view.result.current.balances!.operatorApproved).toBe(true)

    // Open: the order joins the open batch and its clock starts. The money leaves the encrypted balance at once.
    const steps: Step[] = []
    let placed = { batch: 0, txHash: '0x' as `0x${string}` }
    await act(async () => {
      placed = await api.placeOrder({ marketId: 2, buyYes: 10n * USDC, buyNo: 0n, sellYes: 0n, sellNo: 0n }, (s) => steps.push(s))
    })
    expect(steps).toEqual(['encrypting', 'wallet', 'pending', 'done'])
    expect(placed.txHash).toMatch(/^0x[0-9a-f]{64}$/)
    expect(market().openBatch.id).toBe(placed.batch)
    expect(market().openBatch.state).toBe('open')
    expect(market().openBatch.traders).toBe(1)
    expect(market().openBatch.openedAt).toBe(Math.floor(START.getTime() / 1000))
    expect(position().order?.batch).toBe(placed.batch)
    expect(position().order?.batchState).toBe('open')
    expect(api.mock.peek(position().order!.buyYes.handle)).toBe(10n * USDC)
    expect(api.mock.peek(position().order!.buyNo.handle)).toBe(0n)
    expect(api.mock.cusdc()).toBe(cashBefore - 10n * USDC)
    // A changed balance is a new ciphertext: its handle changes.
    expect(view.result.current.balances!.cusdc.handle).not.toBe(handleBefore)

    // Too early: the batch stays open until it is old enough.
    pass(api, market().batchSeconds - 2)
    expect(market().openBatch.id).toBe(placed.batch)
    expect(market().sealedBatch).toBeUndefined()

    // Sealed: the batch closes, its totals go off to be decrypted, and the next batch opens empty.
    pass(api, 3)
    expect(market().sealedBatch?.id).toBe(placed.batch)
    expect(batch(placed.batch)?.state).toBe('sealed')
    expect(batch(placed.batch)?.price).toBeUndefined()
    expect(batch(placed.batch)?.buyYes).toBeUndefined()
    expect(market().openBatch.id).toBe(placed.batch + 1)
    expect(market().openBatch.traders).toBe(0)
    expect(position().order?.batchState).toBe('sealed')
    // A sealed order can no longer be cancelled, and the next order has to wait for this one.
    await expect(api.cancelOrder(2)).rejects.toBeInstanceOf(ActionError)
    await expect(api.placeOrder({ marketId: 2, buyYes: 1n * USDC, buyNo: 0n, sellYes: 0n, sellNo: 0n })).rejects.toBeInstanceOf(ActionError)

    // Cleared: the totals are public (noise included, so at least the order itself), and they give one price.
    pass(api, 10)
    const done = batch(placed.batch)!
    expect(done.state).toBe('cleared')
    expect(done.price).toBeGreaterThan(0)
    expect(done.price).toBeLessThan(1)
    expect(done.buyYes!).toBeGreaterThanOrEqual(10n * USDC)
    expect(done.buyNo!).toBeGreaterThanOrEqual(0n)
    expect(done.clearedAt).toBeGreaterThan(done.sealedAt)
    expect(market().sealedBatch).toBeUndefined()
    expect(market().price).toBe(done.price)
    expect(market().clearedBatches).toBe(cleared + 1)

    // Filled: the order is gone and its shares are in the position, at the batch's price less the fee.
    pass(api, 3)
    expect(position().order).toBeUndefined()
    const got = (api.mock.peek(position().yes.handle) ?? 0n) - yesBefore
    const expected = (10 * (1 - market().feeBps / 10_000)) / done.price!
    expect(Number(got) / 1e6).toBeCloseTo(expected, 3)
    expect(api.mock.cusdc()).toBe(cashBefore - 10n * USDC)
  })

  it('gives everything back when an order is cancelled while its batch is open', async () => {
    const api = quiet()
    const view = watch(api, 3)
    const cash = api.mock.cusdc()
    await act(() => api.approveMarkets())
    await act(async () => {
      await api.placeOrder({ marketId: 3, buyYes: 0n, buyNo: 25n * USDC, sellYes: 0n, sellNo: 0n })
    })
    expect(view.result.current.position?.order?.batchState).toBe('open')
    expect(api.mock.cusdc()).toBe(cash - 25n * USDC)

    await act(() => api.cancelOrder(3))
    expect(view.result.current.position?.order).toBeUndefined()
    expect(view.result.current.market?.openBatch.traders).toBe(0)
    expect(api.mock.cusdc()).toBe(cash)

    // With no order in it, the batch never seals.
    pass(api, 3600)
    expect(view.result.current.market?.sealedBatch).toBeUndefined()
  })

  it('records an order the wallet cannot pay for as zero, without failing', async () => {
    const api = quiet()
    const view = watch(api, 2)
    await act(() => api.approveMarkets())
    await act(async () => {
      await api.placeOrder({ marketId: 2, buyYes: 5_000n * USDC, buyNo: 0n, sellYes: 0n, sellNo: 0n })
    })
    const order = view.result.current.position!.order!
    expect(api.mock.peek(order.buyYes.handle)).toBe(0n)
    expect(api.mock.cusdc()).toBe(180n * USDC)
  })

  it('leaves a sealed batch waiting while the keeper is off, until somebody clears it by hand', async () => {
    const api = quiet()
    const view = watch(api, 4)
    const market = () => view.result.current.market!
    const stuck = market().sealedBatch
    expect(stuck).toBeDefined()
    expect(view.result.current.position?.order?.batch).toBe(stuck!.id)
    expect(view.result.current.position?.order?.batchState).toBe('sealed')

    pass(api, 600)
    expect(market().sealedBatch?.id).toBe(stuck!.id)

    const steps: Step[] = []
    await act(() => api.clearBatch(4, (s) => steps.push(s)))
    expect(steps).toEqual(['decrypting', 'wallet', 'pending', 'done'])
    expect(market().sealedBatch?.id).not.toBe(stuck!.id)
    const done = view.result.current.batches.find((b) => b.id === stuck!.id)!
    expect(['cleared', 'voided']).toContain(done.state)

    // Running a step by hand brings the keeper back: the order is settled on the next steps.
    pass(api, 3)
    expect(view.result.current.position?.order).toBeUndefined()
  })

  it('reveals a sealed value only when asked, and keeps it for the session', async () => {
    const api = quiet()
    const { result } = renderHook(() => {
      const cusdc = api.useBalances().data?.cusdc
      return { cusdc, revealed: api.useRevealed(cusdc?.handle ?? NO_HANDLE) }
    })
    expect(result.current.cusdc?.handle).toMatch(/^0x[0-9a-f]{64}$/)
    expect(result.current.cusdc?.value).toBeUndefined()

    let out: Record<string, bigint> = {}
    await act(async () => {
      out = await api.reveal([result.current.cusdc!.handle], 'token')
    })
    expect(out[result.current.cusdc!.handle]).toBe(180n * USDC)
    expect(result.current.revealed).toBe(180n * USDC)
    expect(result.current.cusdc?.value).toBe(180n * USDC)

    // A handle the wallet has no right to read is refused.
    await expect(api.reveal([`0x${'11'.repeat(32)}`], 'markets')).rejects.toBeInstanceOf(ActionError)
  })

  it('runs its clock only while somebody is reading', () => {
    const api = createMockApi({ delays: false, bots: false, connected: true })
    expect(api.mock.running()).toBe(false)
    const view = renderHook(() => api.useMarkets())
    expect(api.mock.running()).toBe(true)
    view.unmount()
    expect(api.mock.running()).toBe(false)
  })
})
