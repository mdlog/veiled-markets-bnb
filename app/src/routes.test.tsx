// Every route renders, with the demo wallet connected, and says what it has to say.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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
  // Nobody outside the team has reviewed the contracts, and a ballot can be shown by its voter: the pages never say otherwise.
  expect(page).not.toMatch(/\baudited\b|\bunaudited\b|\bsecure\b/i)
  expect(page).not.toMatch(/cannot be (shown|sold|bought)/i)
  // A forecast is scored against its pot's prior, not against a price.
  expect(page).not.toMatch(/price (when|at the moment) it (was|is) sent|baseline/i)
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
    expect(cards).toHaveLength(11)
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
    // its evidence pot: the crowd forecast next to the price, a forecast to send, and the wallet's own
    expect(screen.getByTestId('crowd-value').textContent).toMatch(/^41\.8%/)
    expect(screen.getByTestId('crowd-line').textContent).toContain('the mean of 5 sealed forecasts')
    expect(byId('evidence')).not.toBeNull()
    expect(screen.getByTestId('send-forecast')).toBeTruthy()
    expect(screen.getByTestId('my-forecast').getAttribute('data-step')).toBe('wait-cutoff')
    expect(screen.getByTestId('top-up-fund')).toBeTruthy()
    // what a forecast is scored against, and the limit of a small pot
    expect(screen.getByTestId('pot-prior').textContent).toBe('50.0%')
    expect(text()).toContain('Your forecast is scored against the pot’s prior, 50.0%')
    expect(screen.getByTestId('crowd-limit').textContent).toContain('With three forecasts they can pin down the three values, though not who sent which.')
    expectHonestCopy()
  })

  it('/market/:id shows an evidence pot before its first crowd forecast, and one that is scored', async () => {
    const young = open('/market/3')
    expect((await screen.findByTestId('crowd-empty')).textContent).toBe('Opens when three forecasts have joined. 2 so far.')
    expect(screen.getByTestId('crowd-waiting')).toBeTruthy()
    expect(screen.getByTestId('pot-small').textContent).toContain('If fewer than three forecasts join, the pot is not scored')
    young.unmount()

    // a pot that only two forecasts joined was not scored: everything goes back
    const small = open('/market/8')
    expect((await screen.findByTestId('pot')).getAttribute('data-phase')).toBe('returned')
    expect(screen.getByTestId('pot-returned').getAttribute('data-reason')).toBe('few')
    expect(screen.getByTestId('refund-pot').textContent).toContain('15.00 USDC')
    expect(screen.queryByTestId('crowd-mean')).toBeNull()
    small.unmount()

    open('/market/6')
    expect((await screen.findByTestId('pot')).getAttribute('data-phase')).toBe('scored')
    // the wallet's forecast came with reasons that are still only in this browser: publishing them comes before the claim
    expect(screen.getByTestId('my-forecast').getAttribute('data-step')).toBe('publish')
    expect(screen.getByTestId('publish-reasons')).toBeTruthy()
    expect(screen.queryByTestId('claim-forecast')).toBeNull()
    expect(screen.getAllByTestId('board-entry')).toHaveLength(3)
    expect(screen.getByTestId('board-forecast').textContent).toBe('Forecast 90.0%')
    expect(screen.getByTestId('refund-pot')).toBeTruthy()
    expect(screen.getByTestId('pay-creator')).toBeTruthy()
    expectHonestCopy()
  })

  it('/market/:id shows a court question in each state between the count and the last word', async () => {
    // counted, provisional: no answer on the market, the dispute and its bond
    const provisional = open('/market/9')
    expect((await screen.findByTestId('court-stage')).getAttribute('data-stage')).toBe('provisional')
    expect(screen.queryByTestId('outcome')).toBeNull()
    expect(screen.getByTestId('tally')).toBeTruthy()
    expect(screen.getByTestId('dispute-bond').textContent).toContain('60.00 USDC')
    expect(screen.getByTestId('dispute-until').textContent).toMatch(/Anyone can dispute it until/)
    expect(screen.getByTestId('dispute-count')).toBeTruthy()
    expect(screen.getByTestId('claim-waits').textContent).toContain('Nobody is paid before that')
    expect(text()).toContain('A ballot is secret, but its voter can read it and could show it to somebody else.')
    expectHonestCopy()
    provisional.unmount()

    // disputed: the second vote is open, with its own ballot
    const disputed = open('/market/10')
    expect((await screen.findByTestId('court-stage')).getAttribute('data-stage')).toBe('second-voting')
    expect(screen.queryByTestId('outcome')).toBeNull()
    expect(screen.getByTestId('dispute-record').getAttribute('data-bond')).toBe('held')
    expect(screen.getByTestId('second-vote')).toBeTruthy()
    expect(screen.getByTestId('ballot-second').textContent).toContain('bond 10.00 USDC')
    disputed.unmount()

    // final after an overturned count: claims for both votes, and the disputer's bond
    open('/market/11')
    expect((await screen.findByTestId('last-word')).getAttribute('data-verdict')).toBe('overturned')
    expect(screen.getByTestId('outcome').textContent).toMatch(/no/i)
    expect(screen.getByTestId('tally-second')).toBeTruthy()
    expect(screen.getByTestId('claim-vote')).toBeTruthy()
    expect(screen.getByTestId('claim-vote-second')).toBeTruthy()
    expect(screen.getByTestId('reclaim-dispute').textContent).toContain('50.00 USDC')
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
    // court votes of both votes of a question, the disputer's bond, a refunded reward; and the sealed forecasts
    const claims = screen.getAllByTestId('court-claim')
    expect(claims.filter((c) => c.getAttribute('data-round') === 'second')).toHaveLength(1)
    expect(claims.length).toBeGreaterThanOrEqual(4)
    expect(screen.getByTestId('court-bond').getAttribute('data-bond')).toBe('owed')
    expect(screen.getByTestId('court-reward')).toBeTruthy()
    expect(screen.getAllByTestId('forecast-row').map((r) => r.getAttribute('data-step')).sort()).toEqual(['publish', 'wait-cutoff', 'wait-score'])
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
    expect(screen.getByTestId('governance-link').getAttribute('href')).toBe('/governance')
    expectHonestCopy()
  })

  it('the wallet menu exports and deletes the wallet’s key, with a warning each', async () => {
    open('/markets')
    fireEvent.click(await screen.findByTestId('wallet-button'))
    fireEvent.click(screen.getByTestId('export-key'))
    const key = await screen.findByTestId('burner-key')
    expect(key.getAttribute('data-shown')).toBe('false')
    expect(key.textContent).not.toMatch(/0x/)
    expect(text()).toContain('Whoever has this key has the wallet')
    expect(text()).toContain('veiled-bnb.burner-key')
    fireEvent.click(screen.getByTestId('toggle-key'))
    expect(screen.getByTestId('burner-key').textContent).toMatch(/^0x[0-9a-f]{64}$/)
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByTestId('burner-key')).toBeNull())

    fireEvent.click(screen.getByTestId('wallet-button'))
    fireEvent.click(screen.getByTestId('delete-key'))
    const remove = (await screen.findByTestId('forget-key')) as HTMLButtonElement
    expect(text()).toContain('This cannot be undone')
    expect(remove.disabled).toBe(true)
    fireEvent.click(screen.getByTestId('forget-confirm'))
    fireEvent.click(remove)
    expect(await screen.findByTestId('connect-wallet')).toBeTruthy()
  })

  it('/docs has every section the footer links to, and the contract addresses', async () => {
    open('/docs')
    expect(await screen.findByRole('heading', { name: 'How Veiled Markets works' })).toBeTruthy()
    for (const id of ['how-it-works', 'privacy', 'blur', 'resolution', 'disputes', 'times', 'invalid', 'evidence', 'governance', 'failures', 'contracts', 'glossary']) expect(byId(id), `section #${id}`).not.toBeNull()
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
