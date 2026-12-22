// Evidence pots on the in-memory chain, from a forecast to its payment, and the steps anyone may run around a market:
// refunding a stuck batch, paying the creator, topping up the noise fund, and the pause.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forecastPayout, itemStep } from '../pots'
import { packReasons, reasonsStore, unpackReasons } from '../reasons'
import { DEMO_WALLET } from './demo'
import { createMockApi, type MockApi } from './mock'
import { ActionError, type Market } from './types'

const USDC = 1_000_000n
const DAY = 86_400
const START = new Date('2027-01-10T12:00:00Z')

const quiet = () => createMockApi({ delays: false, bots: false, connected: true, clock: false })
const resolveTimeOf = (m: Market) => (m.resolver.kind === 'chainlink' ? m.resolver.resolveTime : m.resolveBy)

function watch(api: MockApi, marketId: number, potId: number) {
  return renderHook(() => ({
    market: api.useMarket(marketId).data!,
    pot: api.usePots(marketId).data!.find((p) => p.id === potId)!,
    items: api.usePotItems(potId).data!,
    board: api.usePotBoard(potId).data!,
    mine: api.useMyForecasts().data!,
  }))
}

function pass(api: MockApi, seconds: number) {
  act(() => {
    vi.advanceTimersByTime(seconds * 1000)
    api.mock.tick()
  })
}

describe('the mock evidence pots', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(START)
    window.localStorage.clear()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens the crowd forecast only when three forecasts have joined, and never a single forecast', async () => {
    const api = quiet()
    const view = watch(api, 3, 2)
    expect(view.result.current.pot.items).toBe(2)
    expect(view.result.current.pot.crowd).toBeUndefined()
    await expect(api.openCrowdForecast(2)).rejects.toThrow(/three forecasts/)

    // The third forecast, with reasons: only their hash is on the item, the text is kept in this browser.
    const text = packReasons('The busiest day so far was far below ten million.', ['https://opbnbscan.com/charts'])
    const plain = api.mock.usdc()
    let sent = { index: -1 }
    await act(async () => {
      sent = await api.sendForecast({ potId: 2, percent: 30, reasons: text })
    })
    expect(sent.index).toBe(2)
    // the stake and the fee
    expect(plain - api.mock.usdc()).toBe(5_100_000n)
    const item = view.result.current.items[2]
    expect(item.reasonsHash).toMatch(/^0x[0-9a-f]{64}$/)
    expect(item.reasonsPublished).toBe(false)
    expect(item.reasonsHere).toBe(text)
    expect(reasonsStore.get(item.reasonsHash)).toBe(text)
    expect(unpackReasons(text)).toEqual({ note: 'The busiest day so far was far below ten million.', links: ['https://opbnbscan.com/charts'] })
    // sealed: the view carries a handle, and only a reveal gives the number
    expect(item.forecast.value).toBeUndefined()
    await act(() => api.reveal([item.forecast.handle], 'pots'))
    expect(view.result.current.items[2].forecast.value).toBe(3000n)

    // The keeper asks for the sum, and posts the mean a few seconds later.
    pass(api, 1)
    expect(view.result.current.pot.opening).toBe(true)
    pass(api, 6)
    const pot = view.result.current.pot
    expect(pot.opening).toBe(false)
    expect(pot.crowd?.items).toBe(3)
    expect(pot.crowd?.mean).toBeCloseTo((0.22 + 0.35 + 0.3) / 3, 4)
    expect(pot.unopened).toBe(0)

    // Before the cutoff nothing about an item can be published.
    await expect(api.publishReasons(2, 2, text)).rejects.toThrow(/cutoff/)
    await expect(api.openMyForecast(2, 2)).rejects.toThrow(/cutoff/)
    expect(view.result.current.board).toEqual([])
    expect(view.result.current.mine.some((f) => f.pot.id === 2 && f.item.index === 2)).toBe(true)
  })

  it('pays a forecast only once its reasons are published with the exact text, and returns unspent subsidy', async () => {
    const api = quiet()
    const view = watch(api, 6, 5)
    const pot = view.result.current.pot
    expect(pot.scored).toBe(true)
    expect(pot.outcome).toBe('yes')
    expect(pot.crowd).toEqual({ mean: 0.69, items: 5, asOf: expect.any(Number) })
    const mine = view.result.current.items.find((it) => it.sender === DEMO_WALLET)!
    expect(mine.reasonsHere).toBeDefined()
    expect(mine.index).toBe(3)
    expect(mine.claimed).toBe(false)

    // The others are paid and their reasons are on the board; one of them opened a forecast.
    const board = view.result.current.board
    expect(board.map((e) => e.index)).toEqual([0, 1, 2])
    expect(board[2]).toMatchObject({ forecastOpened: true, forecast: 0.9, reasons: undefined })
    expect(unpackReasons(board[0].reasons!).note).toMatch(/BTC has closed above/)
    expect(board.every((e) => e.forecast === undefined || e.forecastOpened)).toBe(true)

    await expect(api.claimForecast(5, 3)).rejects.toThrow(/published/)
    await expect(api.publishReasons(5, 3, `${mine.reasonsHere} `)).rejects.toThrow(/not the text/)
    await act(() => api.publishReasons(5, 3, mine.reasonsHere!))
    expect(view.result.current.items[3].reasonsPublished).toBe(true)
    expect(view.result.current.board.map((e) => e.index)).toEqual([0, 1, 2, 3])

    // 80% against the pot's prior of 58%, and the answer was YES.
    expect(pot.prior).toBe(0.58)
    const cash = api.mock.cusdc()
    await act(() => api.claimForecast(5, 3))
    const paid = api.mock.cusdc() - cash
    expect(paid).toBe(forecastPayout(10n * USDC, 80, 0.58).ifYes)
    expect(Number(paid)).toBeGreaterThan(11_363_000)
    expect(Number(paid)).toBeLessThanOrEqual(11_364_000)
    await act(() => api.reveal([view.result.current.items[3].paid.handle], 'pots'))
    expect(view.result.current.items[3].paid.value).toBe(paid)
    await expect(api.claimForecast(5, 3)).rejects.toBeInstanceOf(ActionError)

    // The wallet put 20 of the 102.5 USDC subsidy in; the forecasts gained 4.056 of it.
    expect(pot.fundedByMe).toBe(20n * USDC)
    expect(pot.subsidy).toBe(102_500_000n)
    expect(pot.gains).toBe(4_056_000n)
    expect(pot.returned).toBeUndefined()
    const before = api.mock.cusdc()
    await act(() => api.refundPot(5))
    expect(api.mock.cusdc() - before).toBe((20n * USDC * (102_500_000n - 4_056_000n)) / 102_500_000n)
    expect(view.result.current.pot.fundedByMe).toBe(0n)
  })

  it('lets a sender open their own forecast after the cutoff, and nobody else’s', async () => {
    const api = quiet()
    const view = watch(api, 5, 4)
    const mine = view.result.current.mine.find((f) => f.pot.id === 4)!
    expect(mine.item.index).toBe(2)
    expect(view.result.current.board.find((e) => e.index === 2)).toBeUndefined()
    await expect(api.openMyForecast(4, 0)).rejects.toThrow(/Only its sender/)
    await act(() => api.openMyForecast(4, 2))
    expect(view.result.current.board.find((e) => e.index === 2)).toMatchObject({ forecastOpened: true, forecast: 0.78 })
    // past the cutoff the pot takes nothing more
    await expect(api.sendForecast({ potId: 4, percent: 50 })).rejects.toThrow(/cutoff/)
    await expect(api.fundPot(4, USDC)).rejects.toThrow(/cutoff/)
  })

  it('leaves the keeper’s steps to anyone: the crowd forecast and the score of a pot whose keeper is off', async () => {
    const api = quiet()
    const view = watch(api, 4, 3)
    pass(api, 30)
    expect(view.result.current.pot.crowd).toBeUndefined()
    expect(view.result.current.pot.unopened).toBe(3)
    await act(() => api.openCrowdForecast(3))
    expect(view.result.current.pot.crowd?.items).toBe(3)
    expect(view.result.current.pot.crowd?.mean).toBeCloseTo(0.6066, 4)

    await expect(api.scorePot(3)).rejects.toThrow(/not resolved/)
    // after the market's time the price is read by hand, then the pot is scored by hand
    act(() => vi.advanceTimersByTime((view.result.current.market.resolver.kind === 'chainlink' ? view.result.current.market.resolver.resolveTime - Math.floor(Date.now() / 1000) + 5 : 0) * 1000))
    await act(() => api.resolve(4))
    expect(view.result.current.market.outcome).not.toBe('open')
    act(() => api.mock.setKeeper(4, false))
    await act(() => api.scorePot(3))
    expect(view.result.current.pot.scored).toBe(true)
    expect(view.result.current.pot.outcome).toBe(view.result.current.market.outcome)
    await expect(api.scorePot(3)).rejects.toBeInstanceOf(ActionError)
  })

  it('opens a pot within the contract’s limits, and takes subsidy until the cutoff', async () => {
    const api = quiet()
    const view = renderHook(() => ({ market: api.useMarket(2).data!, pots: api.usePots(2).data! }))
    const m = view.result.current.market
    const base = { marketId: 2, stake: 5n * USDC, fee: USDC / 4n, cutoff: m.tradingEnds, epochSeconds: 3600, prior: 0.44, subsidy: 25n * USDC }
    await expect(api.openPot({ ...base, fee: USDC })).rejects.toThrow(/between 1% and 10%/)
    await expect(api.openPot({ ...base, fee: 0n })).rejects.toThrow(/between 1% and 10%/)
    await expect(api.openPot({ ...base, prior: 0.995 })).rejects.toThrow(/between 1% and 99%/)
    await expect(api.openPot({ ...base, prior: 0 })).rejects.toThrow(/between 1% and 99%/)
    await expect(api.openPot({ ...base, subsidy: USDC })).rejects.toThrow(/at least one stake/)
    await expect(api.openPot({ ...base, cutoff: m.tradingEnds + 60 })).rejects.toThrow(/end of trading/)
    await expect(api.openPot({ ...base, marketId: 6 })).rejects.toThrow(/resolved/)
    const plain = api.mock.usdc()
    let opened = { id: 0 }
    await act(async () => {
      opened = await api.openPot(base)
    })
    expect(plain - api.mock.usdc()).toBe(25n * USDC)
    const pot = view.result.current.pots.find((p) => p.id === opened.id)!
    expect(pot).toMatchObject({ stake: 5n * USDC, prior: 0.44, subsidy: 25n * USDC, items: 0, fundedByMe: 25n * USDC, scored: false })
    await act(() => api.fundPot(opened.id, 10n * USDC))
    expect(view.result.current.pots.find((p) => p.id === opened.id)!.subsidy).toBe(35n * USDC)
  })
  it('scores every forecast against the pot’s prior, whatever the market’s price was when it was sent', async () => {
    const api = quiet()
    const view = renderHook(() => ({ market: api.useMarket(2).data!, pots: api.usePots(2).data!, mine: api.useMyForecasts().data! }))
    const m = view.result.current.market
    let opened = { id: 0 }
    await act(async () => {
      opened = await api.openPot({ marketId: 2, stake: 10n * USDC, fee: USDC / 2n, cutoff: m.tradingEnds, epochSeconds: 600, prior: 0.3, subsidy: 40n * USDC })
    })
    // the market trades well above 30%; the pot's prior is 30%, and that is what a forecast has to beat
    expect(m.price).toBeGreaterThan(0.4)
    await act(() => api.sendForecast({ potId: opened.id, percent: 40 }))
    act(() => api.mock.otherForecasts(opened.id, [20, 65]))
    const pot = () => view.result.current.pots.find((p) => p.id === opened.id)!
    expect(pot().prior).toBe(0.3)
    expect(pot().items).toBe(3)
    // Trading ends, the feed answers above the strike, and the pot is scored.
    act(() => api.mock.setKeeper(2, false))
    act(() => vi.advanceTimersByTime((resolveTimeOf(m) - Math.floor(Date.now() / 1000) + 5) * 1000))
    act(() => m.resolver.kind === 'chainlink' && api.mock.setFeedPrice(m.resolver.feedAddress, m.resolver.strike * 1.1))
    await act(() => api.resolve(2))
    expect(view.result.current.market.outcome).toBe('yes')
    await act(() => api.scorePot(opened.id))
    expect(pot().scored).toBe(true)
    expect(pot().returned).toBeUndefined()
    // 40% and 65% were above the prior and gained; 20% was below it and lost
    const want = forecastPayout(10n * USDC, 40, 0.3).ifYes
    // 10 × (0.7² − 0.6²) = 1.30 gained, less a unit of rounding in the fixed-point rule
    expect(want).toBe(10n * USDC + 1_299_999n)
    expect(pot().gains).toBe(1_300_000n + 3_675_000n)
    const cash = api.mock.cusdc()
    await act(() => api.claimForecast(opened.id, 0))
    expect(api.mock.cusdc() - cash).toBe(want)
  })

  it('does not score a pot that fewer than three forecasts joined: stakes and subsidy go back', async () => {
    const api = quiet()
    const view = renderHook(() => ({ market: api.useMarket(2).data!, pots: api.usePots(2).data! }))
    const m = view.result.current.market
    let opened = { id: 0 }
    await act(async () => {
      opened = await api.openPot({ marketId: 2, stake: 10n * USDC, fee: USDC / 2n, cutoff: m.tradingEnds, epochSeconds: 600, prior: 0.5, subsidy: 40n * USDC })
    })
    await act(() => api.sendForecast({ potId: opened.id, percent: 90 }))
    act(() => api.mock.otherForecasts(opened.id, [10]))
    act(() => api.mock.setKeeper(2, false))
    act(() => vi.advanceTimersByTime((resolveTimeOf(m) - Math.floor(Date.now() / 1000) + 5) * 1000))
    await act(() => api.resolve(2))
    await act(() => api.scorePot(opened.id))
    const pot = view.result.current.pots.find((p) => p.id === opened.id)!
    expect(pot).toMatchObject({ scored: true, returned: 'few', gains: 0n, crowd: undefined })
    // whatever the outcome and the forecast, the stake comes back and nothing more
    const cash = api.mock.cusdc()
    await act(() => api.claimForecast(opened.id, 0))
    expect(api.mock.cusdc() - cash).toBe(10n * USDC)
    await act(() => api.refundPot(opened.id))
    expect(api.mock.cusdc() - cash).toBe(10n * USDC + 40n * USDC)
  })

  it('lets anyone return a pot whose two sums never came back, a day after they were asked for', async () => {
    const api = quiet()
    const view = renderHook(() => ({ market: api.useMarket(4).data!, pot: api.usePots(4).data![0], items: api.usePotItems(3).data! }))
    act(() => vi.advanceTimersByTime((resolveTimeOf(view.result.current.market) - Math.floor(Date.now() / 1000) + 5) * 1000))
    await act(() => api.resolve(4))
    act(() => api.mock.askScores(3))
    expect(view.result.current.pot).toMatchObject({ scoring: true, scored: false, scoresAskedAt: Math.floor(Date.now() / 1000) })
    await expect(api.voidStaleScores(3)).rejects.toThrow(/missing for a day/)
    act(() => vi.advanceTimersByTime(DAY * 1000))
    await act(() => api.voidStaleScores(3))
    expect(view.result.current.pot).toMatchObject({ scoring: false, scored: true, returned: 'stale', gains: 0n })
    await expect(api.voidStaleScores(3)).rejects.toBeInstanceOf(ActionError)
    await expect(api.scorePot(3)).rejects.toBeInstanceOf(ActionError)
    // every stake goes back: anyone can send the claim for an item, and it pays its sender
    await act(() => api.claimForecast(3, 0))
    expect(view.result.current.items[0].claimed).toBe(true)
  })

  it('pays a forecast whose reasons were never published 30 days after its pot was scored', async () => {
    const api = quiet()
    const view = watch(api, 6, 5)
    const item = () => view.result.current.items[3]
    expect(itemStep(item(), view.result.current.pot, Math.floor(Date.now() / 1000))).toBe('publish')
    await expect(api.claimForecast(5, 3)).rejects.toThrow(/30 days after the pot was scored/)
    const scoredAt = view.result.current.pot.scoredAt!
    act(() => vi.advanceTimersByTime((scoredAt + 30 * DAY - Math.floor(Date.now() / 1000) - 60) * 1000))
    await expect(api.claimForecast(5, 3)).rejects.toThrow(/30 days/)
    act(() => vi.advanceTimersByTime(61_000))
    expect(itemStep(item(), view.result.current.pot, Math.floor(Date.now() / 1000))).toBe('claim')
    const cash = api.mock.cusdc()
    await act(() => api.claimForecast(5, 3))
    expect(api.mock.cusdc() - cash).toBe(forecastPayout(10n * USDC, 80, 0.58).ifYes)
    expect(item().reasonsPublished).toBe(false)
  })

  it('refuses reasons that would not fit in the transaction that publishes them, before anything is sent', async () => {
    const api = quiet()
    const plain = api.mock.usdc()
    const long = packReasons('x'.repeat(8000))
    await expect(api.sendForecast({ potId: 1, percent: 40, reasons: long })).rejects.toThrow(/too long/)
    expect(reasonsStore.get(undefined)).toBeUndefined()
    expect(api.mock.usdc()).toBe(plain)
  })
})

describe('the steps around a market', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(START)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('refunds a batch whose totals have not come back for a day', async () => {
    const api = quiet()
    const view = renderHook(() => ({ market: api.useMarket(4).data!, batches: api.useBatches(4).data!, position: api.usePositions([4]).data![0] }))
    const stuck = view.result.current.market.sealedBatch!
    await expect(api.voidStaleBatch(4)).rejects.toThrow(/day/)
    act(() => vi.advanceTimersByTime(DAY * 1000))
    const cash = api.mock.cusdc()
    await act(() => api.voidStaleBatch(4))
    expect(view.result.current.market.sealedBatch).toBeUndefined()
    expect(view.result.current.batches.find((b) => b.id === stuck.id)).toMatchObject({ state: 'voided', voidReason: 'stale' })
    // the wallet's order of 40 USDC in it comes back
    await act(() => api.settleOrders(4))
    expect(api.mock.cusdc() - cash).toBe(40n * USDC)
  })

  it('pays the creator once after the outcome, and tops up the noise fund of an open market', async () => {
    const api = quiet()
    const view = renderHook(() => ({ done: api.useMarket(6).data!, open: api.useMarket(2).data! }))
    expect(view.result.current.done.creatorPaid).toBe(false)
    await expect(api.payCreator(2)).rejects.toThrow(/not resolved/)
    await act(() => api.payCreator(6))
    expect(view.result.current.done.creatorPaid).toBe(true)
    await expect(api.payCreator(6)).rejects.toThrow(/already/)

    const plain = api.mock.usdc()
    await act(() => api.topUpFund(2, 30n * USDC))
    expect(plain - api.mock.usdc()).toBe(30n * USDC)
    await expect(api.topUpFund(6, USDC)).rejects.toThrow(/resolved/)
    expect(view.result.current.open.blurBits).toBe(28)
    expect(view.result.current.open.blur).toBe(1n << 28n)
  })

  it('stops new orders and forecasts while paused, and nothing else', async () => {
    const api = quiet()
    const view = renderHook(() => api.useMarket(2).data!)
    await act(() => api.approveMarkets())
    act(() => api.mock.setPaused(true))
    expect(view.result.current.paused).toBe(true)
    await expect(api.placeOrder({ marketId: 2, buyYes: USDC, buyNo: 0n, sellYes: 0n, sellNo: 0n })).rejects.toThrow(/paused/)
    await expect(api.sendForecast({ potId: 1, percent: 40 })).rejects.toThrow(/paused/)
    // leaving is never paused: a resolved market still redeems
    await act(() => api.redeem(6))
    act(() => api.mock.setPaused(false))
    await act(() => api.placeOrder({ marketId: 2, buyYes: USDC, buyNo: 0n, sellYes: 0n, sellNo: 0n }))
  })

  it('never ends a market over orders: the last batch is sealed and cleared before it resolves', async () => {
    const api = quiet()
    const view = renderHook(() => ({ market: api.useMarket(2).data!, batches: api.useBatches(2).data!, position: api.usePositions([2]).data![0] }))
    await act(() => api.approveMarkets())
    const before = view.result.current.batches.length
    await act(() => api.placeOrder({ marketId: 2, buyYes: 30n * USDC, buyNo: 0n, sellYes: 0n, sellNo: 0n }))
    act(() => api.mock.setKeeper(2, false))
    const m = view.result.current.market
    act(() => vi.advanceTimersByTime((resolveTimeOf(m) - Math.floor(Date.now() / 1000) + 5) * 1000))
    // trading is over and the order still sits in the open batch
    expect(view.result.current.market.openBatch.traders).toBeGreaterThan(0)
    const steps: string[] = []
    await act(() => api.resolve(2, (_step, detail) => void (detail && steps.push(detail))))
    expect(steps.join(' | ')).toMatch(/Seal the last batch.*Clear the last batch.*Resolve the market/)
    expect(view.result.current.market.outcome).not.toBe('open')
    const last = view.result.current.batches.at(-1)!
    expect(view.result.current.batches.length).toBe(before + 1)
    expect(last.state).toBe('cleared')
    // the order traded: the wallet holds the shares it bought
    await act(() => api.settleOrders(2).catch(() => undefined))
    expect(view.result.current.position.order).toBeUndefined()
  })

  it('does not let an order be cancelled once trading has ended', async () => {
    const api = quiet()
    const view = renderHook(() => api.useMarket(2).data!)
    await act(() => api.approveMarkets())
    await act(() => api.placeOrder({ marketId: 2, buyYes: 3n * USDC, buyNo: 0n, sellYes: 0n, sellNo: 0n }))
    act(() => api.mock.setKeeper(2, false))
    act(() => vi.advanceTimersByTime((view.result.current.tradingEnds - Math.floor(Date.now() / 1000) + 1) * 1000))
    await expect(api.cancelOrder(2)).rejects.toThrow(/Trading has ended/)
  })
})
