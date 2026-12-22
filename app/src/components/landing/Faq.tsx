import { Link } from 'react-router-dom'
import { ArrowRight, Plus } from 'lucide-react'
import { FAQ } from '@/content/protocol'
import { Container, Eyebrow, Reveal, Rule, Stagger, StaggerItem } from './shared'

export function Faq() {
  return (
    <section id="faq" aria-labelledby="faq-title" className="relative py-24 sm:py-32">
      <Rule />
      <Container className="grid gap-12 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16">
        <Reveal from="left">
          <Eyebrow index="05">FAQ</Eyebrow>
          <h2 id="faq-title" className="mt-4 font-display text-[clamp(2.1rem,4.4vw,3.4rem)] leading-[1.04] tracking-[-0.02em] text-vl-ivory">
            Questions, answered.
          </h2>
          <p className="mt-5 max-w-sm text-[16px] leading-relaxed text-vl-muted">The docs go further: the price rule, every failure and its way out, and a glossary.</p>
          <Link to="/docs" className="mt-6 inline-flex items-center gap-1.5 text-[15px] font-medium text-brand-300 hover:text-brand-200">
            Read the docs <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        </Reveal>

        <Stagger gap={0.07} delay={0.1} className="vl-faq divide-y divide-white/[0.07] border-y border-white/[0.07]">
          {FAQ.map((item) => (
            <StaggerItem key={item.q}>
              <details className="group">
                <summary className="flex items-center justify-between gap-6 py-5 text-left text-[17px] font-medium text-vl-ivory transition-colors hover:text-brand-200">
                  {item.q}
                  <Plus className="vl-faq-icon h-5 w-5 shrink-0 text-brand-300" aria-hidden />
                </summary>
                <p className="max-w-[60ch] pb-6 pr-10 text-[15.5px] leading-relaxed text-vl-text">{item.a}</p>
              </details>
            </StaggerItem>
          ))}
        </Stagger>
      </Container>
    </section>
  )
}
