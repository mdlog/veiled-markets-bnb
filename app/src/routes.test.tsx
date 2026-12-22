// Every route renders, with the demo wallet connected, and says what it has to say.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api', async () => (await import('@/test/mock-api')).mockApiModule({ delays: false }))

import App from './App'
import { TooltipProvider } from './components/ui/Tooltip'
import { ROUTER_FUTURE } from './lib/nav'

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
const byId = (id: string) => document.getElementById(id)

/** The writing rules that hold on every page. */
function expectHonestCopy() {
  const page = text()
  expect(page).not.toMatch(/anonym/i)
  expect(page).not.toMatch(/address(es)? (is|are|stays?) (hidden|private|secret)/i)
  // The design's origin is credited once, in the footer.
  expect(page.match(/Solana/g) ?? []).toHaveLength(1)
  expect(page).toContain('Interface adapted from Veiled Markets on Solana.')
}

describe('routes', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('/ is the landing page with every section', async () => {
    open('/')
    const title = byId('hero-title')
    expect(title?.textContent).toContain('Public prices.')
    expect(title?.textContent).toContain('Sealed orders.')
    for (const id of ['how', 'sealed', 'batches', 'markets', 'faq']) expect(byId(id), `section #${id}`).not.toBeNull()
    expect(text()).toContain('Your wallet address is public.')
    expect(text()).toContain('Built on BNB Chain with Zama FHEVM, Chainlink and OpenZeppelin Confidential Contracts.')
    // The blur table's real numbers.
    for (const figure of ['57%', '63%', '75%', '84%', '96%']) expect(text()).toContain(figure)
    // The markets strip shows markets from the API.
    expect(document.querySelectorAll('#markets a[href^="/market/"]').length).toBeGreaterThanOrEqual(4)
    expectHonestCopy()
  })

  it('/markets lists the markets with their filters', async () => {
    open('/markets')
    const cards = await screen.findAllByTestId('market-card')
    expect(cards).toHaveLength(8)
    for (const tab of ['All', 'Open', 'Price rounds', 'Court', 'Resolved']) expect(screen.getByRole('tab', { name: new RegExp(`^${tab}`) })).toBeTruthy()
    expect(screen.getByRole('searchbox', { name: 'Search markets' })).toBeTruthy()
    expect(text()).toContain('Chainlink price')
    expect(text()).toContain('Sealed court')
    expectHonestCopy()
  })

  it('/market/:id shows an open market: order form, batches, what the chain sees, rules, fallback', async () => {
    open('/market/2')
    expect((await screen.findByTestId('market-question')).textContent).toMatch(/^Will BNB be above \$700/)
    expect(byId('order')).not.toBeNull()
    expect(screen.getByTestId('approve-step')).toBeTruthy()
    expect(screen.getByTestId('chain-sees')).toBeTruthy()
    expect(screen.getByTestId('rules-hash').textContent).toMatch(/0x[0-9a-f]{6}/)
    expect(byId('resolution')).not.toBeNull()
    expect(screen.getByTestId('keeper-fallback')).toBeTruthy()
    expect(text()).toContain('What the chain sees')
    expectHonestCopy()
  })

  it('/market/:id shows a resolved market and a market that does not exist', async () => {
    const resolved = open('/market/6')
    expect((await screen.findByTestId('outcome')).textContent).toMatch(/yes/i)
    expect(screen.getByTestId('feed-answer')).toBeTruthy()
    resolved.unmount()

    const court = open('/market/8')
    expect(await screen.findByTestId('tally')).toBeTruthy()
    court.unmount()

    open('/market/999')
    expect(await screen.findByText('This market does not exist')).toBeTruthy()
  })

  it('/portfolio shows the wallet, sealed balances and positions', async () => {
    open('/portfolio')
    expect(await screen.findByRole('heading', { name: 'Your wallet' })).toBeTruthy()
    expect(screen.getByTestId('usdc-balance').textContent).toBe('250.00')
    expect(screen.getByRole('img', { name: 'cUSDC balance: sealed' })).toBeTruthy()
    expect(screen.getByTestId('reveal-all')).toBeTruthy()
    expect(screen.getAllByTestId('position-row').length).toBeGreaterThanOrEqual(4)
    expect(screen.getAllByTestId('pending-row').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByRole('heading', { name: 'Ready to redeem' })).toBeTruthy()
    for (const action of ['Get test USDC', 'Shield', 'Unshield']) expect(screen.getByRole('button', { name: action })).toBeTruthy()
    expectHonestCopy()
  })

  it('/create shows the form and what it costs', async () => {
    open('/create')
    // 100 USDC of liquidity and six times the default blur of 2^26 units (67.108864 USDC).
    await waitFor(() => expect(screen.getByTestId('create-total').textContent).toBe('502.65 USDC'))
    expect(screen.getByRole('radio', { name: /Chainlink price/ })).toBeTruthy()
    expect(screen.getByRole('radio', { name: /Sealed court/ })).toBeTruthy()
    expect(screen.getByLabelText('Question')).toBeTruthy()
    expect(screen.getByTestId('create-submit')).toBeTruthy()
    expectHonestCopy()
  })

  it('/verify offers to share shares and to read shared ones', async () => {
    open('/verify')
    expect(await screen.findByTestId('share-submit')).toBeTruthy()
    expect(screen.getByTestId('read-submit')).toBeTruthy()
    expect(text()).toContain('It cannot be taken back.')
    expectHonestCopy()
  })

  it('/docs has every section the footer links to, and the contract addresses', async () => {
    open('/docs')
    expect(await screen.findByRole('heading', { name: 'How Veiled Markets works' })).toBeTruthy()
    for (const id of ['how-it-works', 'privacy', 'blur', 'failures', 'contracts', 'glossary']) expect(byId(id), `section #${id}`).not.toBeNull()
    expect(text()).toContain('Your wallet address is public.')
    expect(text()).toContain('Ciphertext handle')
    expectHonestCopy()
  })

  it('an unknown path is a 404 page', async () => {
    open('/no/such/page')
    expect(await screen.findByText('This page does not exist')).toBeTruthy()
    expectHonestCopy()
  })
})
