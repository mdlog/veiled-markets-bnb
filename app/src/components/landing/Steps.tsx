import { motion, useReducedMotion } from 'framer-motion'
import { ArrowDownToLine, Coins, Layers, Lock } from 'lucide-react'
import { TRADE_STEPS } from '@/content/protocol'
import { cn } from '@/lib/cn'
import { Container, EASE, IN_VIEW, Reveal, Rule, SectionHeading, Stagger, StaggerItem, Tag } from './shared'

const ICONS = [ArrowDownToLine, Lock, Layers, Coins]
/** What the tag on each step says: the first and third steps leave something public, and the tag names it. */
const TAGS = ['Amount is public', 'Sealed', 'Totals are public', 'Sealed']

export function Steps() {
  const reduce = useReducedMotion()
  return (
    <section id="how" aria-labelledby="how-title" className="relative py-24 sm:py-32">
      <Rule />
      <Container>
        <SectionHeading
          id="how-title"
          index="01"
          eyebrow="How it works"
          title="Four steps. Two of them leave nothing to read."
          lead="You put money in and take money out in the open, like on any chain. What you order in between, and what you are paid, stays encrypted."
        />

        <div className="relative mt-14">
          {/* The path from the first step to the last: it is drawn across as the steps arrive. */}
          <motion.div
            aria-hidden
            className="absolute left-[12%] right-[12%] top-[50px] hidden h-px origin-left bg-gradient-to-r from-white/10 via-brand-400/50 to-white/10 lg:block"
            initial={reduce ? false : { scaleX: 0 }}
            whileInView={{ scaleX: 1 }}
            viewport={IN_VIEW}
            transition={{ duration: 1.5, ease: EASE, delay: 0.2 }}
          />
          <Stagger as="ol" gap={0.18} delay={0.15} className="relative grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {TRADE_STEPS.map((s, i) => {
              const Icon = ICONS[i]
              const sealed = s.visibility === 'private'
              return (
                <StaggerItem as="li" key={s.title}>
                  <div
                    className={cn(
                      'relative flex h-full flex-col rounded-2xl border p-6',
                      sealed ? 'border-brand-400/30 bg-[linear-gradient(180deg,rgb(var(--vl-warm)),rgb(var(--vl-panel))_60%)]' : 'border-white/[0.08] bg-vl-panel',
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <motion.span
                        variants={{
                          hidden: { scale: 0.5, opacity: 0 },
                          show: { scale: 1, opacity: 1, transition: { type: 'spring', stiffness: 260, damping: 18, delay: 0.15 } },
                        }}
                        className={cn('flex h-11 w-11 shrink-0 items-center justify-center rounded-full border bg-vl-ink', sealed ? 'border-brand-400/50 text-brand-300' : 'border-white/15 text-vl-text')}
                      >
                        <Icon className="h-5 w-5" aria-hidden />
                      </motion.span>
                      <Tag tone={s.visibility}>{TAGS[i]}</Tag>
                    </div>
                    <p className="mt-6 font-mono text-[11px] uppercase tracking-[0.2em] text-vl-muted">Step 0{i + 1}</p>
                    <h3 className="mt-2 font-display text-[25px] leading-tight text-vl-ivory">{s.title}</h3>
                    <p className="mt-3 text-[15px] leading-relaxed text-vl-text">{s.body}</p>
                  </div>
                </StaggerItem>
              )
            })}
          </Stagger>
        </div>

        <Reveal from="fade" delay={0.2}>
          <p className="mt-8 font-mono text-[12px] leading-relaxed text-vl-muted">
            Under the hood: cUSDC is an ERC-7984 confidential token · an order is four ciphertexts · the noise order is drawn on chain with FHE.randEuint64 · batch totals are
            opened by Zama’s threshold key network, with signatures the contract checks
          </p>
        </Reveal>
      </Container>
    </section>
  )
}
