// The governance page against the in-memory governor: the owner of the contracts, the two keys, the queue, and
// running a call whose wait is over.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api', async () => (await import('@/test/mock-api')).mockApiModule({ delays: false }))

import App from '@/App'
import { TooltipProvider } from '@/components/ui/Tooltip'
import { createMockGovernance } from '@/lib/api/mock-governance'
import { ROUTER_FUTURE } from '@/lib/nav'

function open(path: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[path]} future={ROUTER_FUTURE}>
        <TooltipProvider>
          <App />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const text = () => document.body.textContent ?? ''
const calls = (status?: string) => screen.getAllByTestId('scheduled-call').filter((el) => !status || el.getAttribute('data-status') === status)

describe('/governance', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('shows the governor as the owner of the three contracts, and the court without one', async () => {
    open('/governance')
    const owned = await screen.findByTestId('governance-owned')
    const rows = within(owned).getAllByTestId('owned-contract')
    expect(rows.map((r) => r.querySelector('p')?.textContent)).toEqual(['Markets', 'Price resolver', 'Evidence pots'])
    for (const row of rows) {
      expect(row.getAttribute('data-governed')).toBe('true')
      expect(row.textContent).toContain('Owned by the governor')
      expect(row.textContent).not.toContain('NOT owned')
    }
    expect(owned.textContent).toContain('Sealed court')
    expect(owned.textContent).toContain('No owner at all')
  })

  it('says plainly that one key is both admin and guardian, with the delays and the pause', async () => {
    open('/governance')
    const keys = await screen.findByTestId('governance-keys')
    expect(within(keys).getByTestId('governance-one-key').textContent).toBe(
      "On this test network the admin and the guardian are one key, the deployer's. On mainnet the admin is meant to be a multisig and the guardian a separate key.",
    )
    expect(keys.textContent).toContain('Wait for a change of resolvers, price feeds, keys or owners7 days')
    expect(keys.textContent).toContain('Wait for any other call: the pots’ seed into a pot72 hours')
    expect(keys.textContent).toContain('14 days')
    expect(within(keys).getByTestId('governance-paused').textContent).toBe('Open')
    expect(keys.textContent).toContain('It never stops cancelling an order, filling, resolving, redeeming, claiming or refunding')
    expect(screen.getByTestId('governance-roles').textContent).toContain('The guardian')
  })

  it('lists the queue with every state, decoded, and lets a connected wallet run only the call that is ready', async () => {
    open('/governance')
    await screen.findByTestId('governance-queue')
    expect(calls().map((el) => el.getAttribute('data-status'))).toEqual(['waiting', 'cancelled', 'ready', 'executed', 'expired'])

    const [ready] = calls('ready')
    expect(ready.textContent).toContain('Price resolver')
    expect(within(ready).getByTestId('call-function').textContent).toBe('setFeed(feed, allowed)')
    expect(ready.textContent).toContain('LINK / USD')
    const run = within(ready).getByTestId('run-call') as HTMLButtonElement
    expect(run.disabled).toBe(false)

    const [waiting] = calls('waiting')
    expect(waiting.textContent).toContain('Markets')
    expect(within(waiting).getByTestId('call-function').textContent).toBe('setResolver(resolver, allowed)')
    expect(waiting.textContent).toMatch(/in 5d 23h|in 6d 0h/)
    expect((within(waiting).getByTestId('run-call') as HTMLButtonElement).disabled).toBe(true)

    // the one call with the short wait: the pots' seed into a pot
    const [seed] = calls('cancelled')
    expect(seed.textContent).toContain('Evidence pots')
    expect(within(seed).getByTestId('call-function').textContent).toBe('seedPot(potId, amount)')
    expect(seed.textContent).toContain('25.00 USDC')

    // a closed or expired call has no button at all
    for (const status of ['cancelled', 'executed', 'expired']) expect(within(calls(status)[0]).queryByTestId('run-call')).toBeNull()

    fireEvent.click(run)
    await waitFor(() => expect(calls('ready')).toHaveLength(0))
    expect(calls().map((el) => el.getAttribute('data-status'))).toEqual(['waiting', 'cancelled', 'executed', 'executed', 'expired'])
    expect(calls('executed')[0].textContent).toContain('This call was run.')
  })

  it('gives a price feed the seven-day wait of a resolver, and only the pots’ seed the 72 hours', () => {
    const zero = `0x${'00'.repeat(20)}` as const
    const g = createMockGovernance({ now: () => 1_800_000_000, addresses: { markets: zero, chainlinkResolver: zero, pots: zero, governor: zero }, feeds: [] }).read()
    expect(g.delaySeconds).toBe(72 * 3600)
    expect(g.registryDelaySeconds).toBe(7 * 86_400)
    const names = g.queue.map((c) => c.decoded?.name)
    expect(names).toEqual(['setResolver', 'seedPot', 'setFeed', 'setFeed', 'setFeed'])
    for (const call of g.queue) {
      expect(call.readyAt - (call.scheduledAt ?? 0), call.decoded?.name).toBe(call.decoded?.name === 'seedPot' ? g.delaySeconds : g.registryDelaySeconds)
      expect(call.expiresAt - call.readyAt).toBe(g.graceSeconds)
    }
  })

  it('keeps to the writing rules', async () => {
    open('/governance')
    await screen.findByTestId('governance-queue')
    const page = text()
    expect(page).not.toMatch(/audited|secure/i)
    expect(page).not.toMatch(/anonym/i)
    expect(page).not.toMatch(/address(es)? (is|are|stays?) (hidden|private|secret)/i)
    expect(page.match(/Solana/g) ?? []).toHaveLength(1)
    expect(document.title).toContain('Who can change what')
  })

  it('is linked from the Verify page', async () => {
    open('/verify')
    const link = await screen.findByTestId('governance-link')
    expect(link.getAttribute('href')).toBe('/governance')
    expect(link.textContent).toContain('Who can change what')
  })
})
