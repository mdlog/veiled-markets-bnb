import '@/styles/landing.css'
import { Faq } from '@/components/landing/Faq'
import { FinalCta } from '@/components/landing/FinalCta'
import { Hero } from '@/components/landing/Hero'
import { LandingFooter } from '@/components/landing/LandingFooter'
import { LandingNav } from '@/components/landing/LandingNav'
import { LiveMarkets } from '@/components/landing/LiveMarkets'
import { SealedTable } from '@/components/landing/SealedTable'
import { Steps } from '@/components/landing/Steps'
import { WhyBatches } from '@/components/landing/WhyBatches'
import { api } from '@/lib/api'
import { usePageTitle } from '@/lib/usePageTitle'

// The public landing page at "/": what the market is, what it hides and what it does not, before any wallet is asked for.
export default function Landing() {
  usePageTitle()
  const markets = api.useMarkets()
  const list = markets.data ?? []

  return (
    <div id="top" className="vl relative min-h-screen overflow-x-clip bg-vl-ink font-sans text-vl-text antialiased">
      <div aria-hidden className="vl-grain" />
      <LandingNav />
      <main id="main" tabIndex={-1} className="outline-none">
        <Hero markets={list} loading={markets.isLoading} />
        <Steps />
        <SealedTable />
        <WhyBatches />
        <LiveMarkets markets={list} loading={markets.isLoading} error={markets.error} retry={() => markets.refetch()} />
        <Faq />
        <FinalCta />
      </main>
      <LandingFooter />
    </div>
  )
}
