import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import { api, apiKind } from '@/lib/api'
import { cn } from '@/lib/cn'
import { btnLg, btnPrimary, btnSecondary, Container, Eyebrow, Reveal, Stagger, StaggerItem } from './shared'

export function FinalCta() {
  return (
    <section aria-labelledby="cta-title" className="relative py-24 sm:py-32">
      <Container>
        <Reveal from="scale">
          <div className="relative overflow-hidden rounded-[28px] border border-brand-400/20 bg-vl-raised px-6 py-16 text-center sm:px-12 sm:py-20">
            <div aria-hidden className="absolute inset-x-0 -top-1/2 mx-auto h-[140%] max-w-[900px] bg-[radial-gradient(closest-side,rgba(201,168,76,0.16),transparent)]" />
            <div aria-hidden className="vl-hero-beams opacity-70" />
            <Stagger gap={0.12} delay={0.2} className="relative">
              <StaggerItem from="fade">
                <Eyebrow>Ready when you are</Eyebrow>
              </StaggerItem>
              <StaggerItem>
                <h2 id="cta-title" className="mx-auto mt-5 max-w-3xl font-display text-[clamp(2.3rem,5.2vw,4.2rem)] leading-[1.02] tracking-[-0.025em] text-vl-ivory">
                  The price is everyone’s. The order is <em className="text-brand-300">yours.</em>
                </h2>
              </StaggerItem>
              <StaggerItem>
                <p className="mx-auto mt-6 max-w-xl text-[17px] leading-relaxed text-vl-text">
                  {apiKind === 'mock'
                    ? 'Connect the demo wallet, shield some test USDC and send a sealed order. It takes about a minute, and nothing leaves this browser.'
                    : `Connect a wallet on ${api.chainName}, get test USDC, shield it and send a sealed order. It takes a few minutes.`}
                </p>
              </StaggerItem>
              <StaggerItem>
                <div className="mt-9 flex flex-col justify-center gap-3 sm:flex-row">
                  <Link to="/markets" className={cn(btnPrimary, btnLg)}>
                    Launch app
                    <ArrowRight className="h-4 w-4" aria-hidden />
                  </Link>
                  <Link to="/docs" className={cn(btnSecondary, btnLg)}>
                    Read the docs
                  </Link>
                </div>
              </StaggerItem>
            </Stagger>
          </div>
        </Reveal>
      </Container>
    </section>
  )
}
