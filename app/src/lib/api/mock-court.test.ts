// A court question on the in-memory chain, from a provisional count to the last word: a dispute that is confirmed, one
// that overturns, a count that never comes back, and the money of everyone involved.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { courtStage, lastWord } from '../court'
import { createMockApi, type MockApi } from './mock'
import { ActionError, type Resolver } from './types'

const USDC = 1_000_000n
const DAY = 86_400
const START = new Date('2027-01-10T12:00:00Z')
type Court = Extract<Resolver, { kind: 'court' }>

const quiet = () => createMockApi({ delays: false, bots: false, connected: true, clock: false })
const now = () => Math.floor(Date.now() / 1000)

function watch(api: MockApi, id: number) {
  return renderHook(() => {
    const market = api.useMarket(id).data!
    return { market, court: market.resolver as Court, mine: api.useMyVote(market).data! }
  })
}

function pass(api: MockApi, seconds: number) {
  act(() => {
    vi.advanceTimersByTime(seconds * 1000)
    api.mock.tick()
  })
}

describe('the mock court', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(START)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('holds a count open to dispute: no answer and no payment before the window has passed', async () => {
    const api = quiet()
    const view = watch(api, 9)
    const { market, court, mine } = view.result.current
    expect(court.tally).toEqual({ yes: 4, no: 2, invalid: 0, refunded: false })
    expect(market.outcome).toBe('open')
    expect(court.final).toBeUndefined()
    expect(courtStage(court, now())).toBe('provisional')
    expect(court.disputeUntil).toBe(now() - 3 * 3600 + 6 + DAY)
    // twice what the six voters bonded
    expect(court.disputeBond).toBe(60n * USDC)
    expect(mine.voted).toBe(true)
    await expect(api.claimVote(market)).rejects.toBeInstanceOf(ActionError)

    // Nobody disputes: after the window the count is the last word, the market takes it and the claim pays.
    pass(api, 21 * 3600 + 10)
    expect(view.result.current.market.outcome).toBe('yes')
    expect(view.result.current.court.final).toBe('yes')
    const before = api.mock.cusdc()
    await act(() => api.claimVote(view.result.current.market))
    // six bonds and the reward of 30, between the four who voted YES
    expect(api.mock.cusdc() - before).toBe(15n * USDC)
    expect(view.result.current.mine.claimed).toBe(true)
    await expect(api.disputeCount(view.result.current.market)).rejects.toBeInstanceOf(ActionError)
  })

  it('takes a disputed count to a second vote that confirms it, and gives the disputer’s bond to the winners', async () => {
    const api = quiet()
    const view = watch(api, 9)
    const usdcBefore = api.mock.usdc()
    await act(() => api.disputeCount(view.result.current.market))
    expect(usdcBefore - api.mock.usdc()).toBe(60n * USDC)

    let court = view.result.current.court
    expect(court.second).toBeDefined()
    expect(court.second!.bond).toBe(10n * USDC)
    expect(court.second!.votingOpens).toBe(now())
    // at least as long as the dispute window, and as long as the first vote ran
    expect(court.second!.votingCloses - court.second!.votingOpens).toBe(court.votingCloses - court.votingOpens)
    expect(court.disputeBondState).toBe('held')
    expect(courtStage(court, now())).toBe('second-voting')
    // one dispute a question
    await expect(api.disputeCount(view.result.current.market)).rejects.toBeInstanceOf(ActionError)

    // The second vote: the wallet and two others say YES again.
    await act(() => api.vote(view.result.current.market, 'yes', undefined, 'second'))
    expect(usdcBefore - api.mock.usdc()).toBe(70n * USDC)
    act(() => api.mock.otherVotes(9, ['yes', 'yes'], 'second'))
    expect(view.result.current.mine.second?.voted).toBe(true)
    await expect(api.claimVote(view.result.current.market, undefined, 'second')).rejects.toBeInstanceOf(ActionError)

    // Voting closes, the counts are asked for, they come back, and the market takes the last word.
    pass(api, court.second!.votingCloses - now() + 1)
    expect(view.result.current.court.second!.countAskedAt).toBeDefined()
    expect(view.result.current.market.outcome).toBe('open')
    pass(api, 10)
    court = view.result.current.court
    expect(court.second!.tally).toEqual({ yes: 3, no: 0, invalid: 0, refunded: false })
    expect(court.final).toBe('yes')
    expect(view.result.current.market.outcome).toBe('yes')
    expect(court.disputeBondState).toBe('forfeited')
    await expect(api.reclaimDispute(view.result.current.market)).rejects.toBeInstanceOf(ActionError)

    // Both votes pay: the first its own pot, the second its bonds and the disputer's bond.
    const cash = api.mock.cusdc()
    await act(() => api.claimVote(view.result.current.market, undefined, 'first'))
    expect(api.mock.cusdc() - cash).toBe(15n * USDC)
    await act(() => api.claimVote(view.result.current.market, undefined, 'second'))
    expect(api.mock.cusdc() - cash).toBe(15n * USDC + 30n * USDC)
  })

  it('pays the voters of both votes and returns the bond when a dispute overturned the count', async () => {
    const api = quiet()
    const view = watch(api, 11)
    const { market, court, mine } = view.result.current
    expect(market.outcome).toBe('no')
    expect(court.final).toBe('no')
    // the first count said YES, the second NO
    expect(court.tally).toEqual({ yes: 3, no: 2, invalid: 0, refunded: false })
    expect(court.second?.tally).toEqual({ yes: 1, no: 4, invalid: 0, refunded: false })
    expect(court.disputeBondState).toBe('owed')
    expect(mine.voted && mine.second?.voted).toBe(true)

    const cash = api.mock.cusdc()
    await act(() => api.claimVote(market, undefined, 'first'))
    // five bonds and the reward of 20, between the two first voters who agree with the last word
    expect(api.mock.cusdc() - cash).toBe(22_500_000n)
    await act(() => api.claimVote(market, undefined, 'second'))
    // five doubled bonds between the four who voted NO
    expect(api.mock.cusdc() - cash).toBe(22_500_000n + 12_500_000n)

    const plain = api.mock.usdc()
    await act(() => api.reclaimDispute(market))
    expect(api.mock.usdc() - plain).toBe(50n * USDC)
    expect(view.result.current.court.disputeBondState).toBe('returned')
    await expect(api.reclaimDispute(market)).rejects.toBeInstanceOf(ActionError)
  })

  it('lets anyone end a vote whose counts never came back, and gives bonds and reward back', async () => {
    const api = quiet()
    const view = watch(api, 5)
    // The wallet adds to the reward and votes while voting is open.
    await act(() => api.addCourtReward(view.result.current.market, 8n * USDC))
    await act(() => api.vote(view.result.current.market, 'yes'))
    expect(view.result.current.court.reward).toBe(58n * USDC)
    expect(view.result.current.mine.rewardGiven).toBe(8n * USDC)

    // Voting closes and the counts are asked for, but nobody ever posts them.
    act(() => vi.advanceTimersByTime((view.result.current.court.votingCloses - now() + 5) * 1000))
    act(() => api.mock.askCount(5))
    const asked = view.result.current.court.countAskedAt
    expect(asked).toBe(now())
    expect(courtStage(view.result.current.court, now())).toBe('counting')
    await expect(api.voidStaleTally(view.result.current.market)).rejects.toBeInstanceOf(ActionError)

    pass(api, DAY)
    await act(() => api.voidStaleTally(view.result.current.market))
    let court = view.result.current.court
    expect(court.tally).toEqual({ yes: 0, no: 0, invalid: 0, refunded: true, refundReason: 'stale' })
    // undecided is still only provisional: somebody could dispute it
    expect(lastWord(court, now())).toBeUndefined()

    act(() => api.mock.setKeeper(5, true))
    pass(api, DAY + 1)
    court = view.result.current.court
    expect(court.final).toBe('invalid')
    expect(view.result.current.market.outcome).toBe('invalid')
    const plain = api.mock.usdc()
    await act(() => api.claimVote(view.result.current.market))
    expect(api.mock.usdc() - plain).toBe(5n * USDC)
    await act(() => api.reclaimCourtReward(view.result.current.market))
    expect(api.mock.usdc() - plain).toBe(13n * USDC)
    await expect(api.reclaimCourtReward(view.result.current.market)).rejects.toBeInstanceOf(ActionError)
  })

  it('refunds a vote below its quorum without opening any count, and returns a reward the wallet had added', async () => {
    const api = quiet()
    const view = watch(api, 7)
    const { market, court, mine } = view.result.current
    expect(market.outcome).toBe('invalid')
    expect(court.tally).toEqual({ yes: 0, no: 0, invalid: 0, refunded: true, refundReason: 'quorum' })
    expect(court.voters).toBe(2)
    expect(mine.rewardGiven).toBe(10n * USDC)
    const plain = api.mock.usdc()
    await act(() => api.reclaimCourtReward(market))
    expect(api.mock.usdc() - plain).toBe(10n * USDC)
  })

  it('opens the second vote’s count by hand when the keeper is off, and says what the market waits for', async () => {
    const api = quiet()
    const view = watch(api, 10)
    act(() => api.mock.setKeeper(10, false))
    expect(courtStage(view.result.current.court, now())).toBe('second-voting')
    // too early: the second vote is still open
    await expect(api.resolve(10)).rejects.toThrow(/second vote is open/)
    await act(() => api.vote(view.result.current.market, 'no', undefined, 'second'))
    act(() => vi.advanceTimersByTime((view.result.current.court.second!.votingCloses - now() + 2) * 1000))
    expect(courtStage(view.result.current.court, now())).toBe('second-counting')
    await act(() => api.resolve(10))
    const court = view.result.current.court
    // YES 2, NO 2: a tie decides nothing, so the first count (NO) stands and the disputer loses the bond to its winners
    expect(court.second?.tally).toEqual({ yes: 2, no: 2, invalid: 0, refunded: true, refundReason: 'tie' })
    expect(court.final).toBe('no')
    expect(court.disputeBondState).toBe('forfeited')
    expect(view.result.current.market.outcome).toBe('no')
    // a refunded second vote gives the doubled bond back
    const plain = api.mock.usdc()
    await act(() => api.claimVote(view.result.current.market, undefined, 'second'))
    expect(api.mock.usdc() - plain).toBe(10n * USDC)
  })
})
