import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The in-memory API with its real timing: a reveal takes a signature (0.9 s) and a decryption (about 1.2 s).
vi.mock('@/lib/api', async () => (await import('@/test/mock-api')).mockApiModule({ delays: true }))

import { api, NO_HANDLE } from '@/lib/api'
import type { MockApi } from '@/lib/api/mock'
import { resetReveals } from '@/lib/reveal'
import { SealedValue, sealedState } from './SealedValue'
import { TooltipProvider } from './ui/Tooltip'

const HANDLE = `0x${'ab'.repeat(32)}`

describe('sealedState', () => {
  it('is empty when nothing is stored', () => {
    expect(sealedState(NO_HANDLE, undefined, false, false)).toBe('empty')
    expect(sealedState(NO_HANDLE, 5n, true, false)).toBe('empty')
  })
  it('is sealed until the value is known', () => {
    expect(sealedState(HANDLE, undefined, false, false)).toBe('sealed')
  })
  it('is revealing while the value is being decrypted', () => {
    expect(sealedState(HANDLE, undefined, true, false)).toBe('revealing')
  })
  it('is revealed once the value is known, zero included', () => {
    expect(sealedState(HANDLE, 42n, false, false)).toBe('revealed')
    expect(sealedState(HANDLE, 0n, false, false)).toBe('revealed')
  })
  it('goes back to sealed when the user hides a known value', () => {
    expect(sealedState(HANDLE, 42n, false, true)).toBe('sealed')
  })
})

/** The wallet's cUSDC balance, as the portfolio shows it. */
function Balance() {
  const balances = api.useBalances().data
  if (!balances) return <p>Loading</p>
  return <SealedValue sealed={balances.cusdc} contract="token" label="cUSDC balance" unit="cUSDC" caption />
}

const state = () => document.querySelector('[data-state]')?.getAttribute('data-state')
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

describe('SealedValue', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    resetReveals()
    vi.useRealTimers()
  })

  it('walks from sealed to revealing to revealed, and hides again', async () => {
    const reveal = vi.spyOn(api, 'reveal')
    render(
      <TooltipProvider>
        <Balance />
      </TooltipProvider>,
    )
    // The first read from the chain takes a moment.
    expect(screen.getByText('Loading')).toBeTruthy()
    await advance(500)

    // Sealed: a veil, the handle's short form, the promise, and the way to read it. No number anywhere.
    expect(state()).toBe('sealed')
    expect(screen.getByRole('img', { name: 'cUSDC balance: sealed' })).toBeTruthy()
    expect(screen.getByText('Only you can decrypt this.')).toBeTruthy()
    expect(screen.getByText(/^0x[0-9a-f]{4}…[0-9a-f]{4}$/)).toBeTruthy()
    expect(screen.queryByText('180.00')).toBeNull()

    // Revealing: the button gives way to a status while the wallet signs and the value is decrypted.
    fireEvent.click(screen.getByRole('button', { name: 'Reveal cUSDC balance' }))
    expect(state()).toBe('revealing')
    expect(screen.getByRole('status').textContent).toContain('Decrypting')
    expect(screen.queryByRole('button', { name: 'Reveal cUSDC balance' })).toBeNull()
    await advance(1000)
    expect(state()).toBe('revealing')

    // Revealed: the demo wallet holds 180 cUSDC.
    await advance(2500)
    expect(state()).toBe('revealed')
    expect(screen.getByLabelText('cUSDC balance, revealed').textContent).toBe('180.00')
    expect((api as MockApi).mock.cusdc()).toBe(180_000_000n)
    expect(reveal).toHaveBeenCalledTimes(1)
    expect(reveal).toHaveBeenCalledWith([expect.stringMatching(/^0x[0-9a-f]{64}$/)], 'token')

    // Hidden again: back to the veil, and showing it once more needs no second decryption.
    fireEvent.click(screen.getByRole('button', { name: 'Hide cUSDC balance' }))
    expect(state()).toBe('sealed')
    expect(screen.queryByText('180.00')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reveal cUSDC balance' }))
    expect(state()).toBe('revealed')
    expect(reveal).toHaveBeenCalledTimes(1)
  })

  it('shows zero, not a veil, where nothing is stored', () => {
    render(
      <TooltipProvider>
        <SealedValue sealed={{ handle: NO_HANDLE }} contract="markets" label="Yes shares" unit="shares" />
      </TooltipProvider>,
    )
    expect(state()).toBe('empty')
    expect(screen.getByText('0.00')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('says why when a value cannot be decrypted, and offers to try again', async () => {
    render(
      <TooltipProvider>
        <SealedValue sealed={{ handle: HANDLE as `0x${string}` }} contract="markets" label="Yes shares" />
      </TooltipProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Reveal Yes shares' }))
    expect(state()).toBe('revealing')
    await advance(3000)
    expect(state()).toBe('sealed')
    expect(screen.getByRole('alert').textContent).toBe('This value cannot be decrypted by your wallet.')
    expect(screen.getByRole('button', { name: 'Reveal Yes shares' })).toBeTruthy()
  })
})
