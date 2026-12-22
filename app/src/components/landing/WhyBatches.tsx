import { motion } from 'framer-motion'
import { Activity, ShieldCheck, Waves, type LucideIcon } from 'lucide-react'
import { formatPct } from '@/lib/format'
import { BLUR_TABLE } from '@/lib/privacy'
import { Container, GrowBar, Reveal, Rule, SectionHeading, Stagger, StaggerItem } from './shared'

const REASONS: { icon: LucideIcon; title: string; text: string; spec: string }[] = [
  {
    icon: ShieldCheck,
    title: 'Nobody trades ahead of you',
    text: 'Everyone in a batch gets the same price, so the order in which transactions arrive is worth nothing. And nobody can read your order to react to it.',
    spec: 'One price per batch',
  },
  {
    icon: Activity,
    title: 'The price stays live',
    text: 'A market that hides everything has no price until it closes. Here each batch’s totals are opened, so the chart gets a new point after every batch.',
    spec: 'One point per cleared batch',
  },
  {
    icon: Waves,
    title: 'Small batches are blurred',
    text: 'The totals of a batch with one trader would give that trader away. So the contract adds a random order of its own to every batch. Nobody can decrypt it, and totals without it are never opened.',
    spec: 'Noise fund · 6 × the blur',
  },
]

export function WhyBatches() {
  return (
    <section id="batches" aria-labelledby="batches-title" className="relative py-24 sm:py-32">
      <Rule />
      <Container>
        <SectionHeading
          id="batches-title"
          index="03"
          eyebrow="Why batches"
          title="Orders wait a few seconds, then clear together."
          lead="A sealed order cannot move a price by itself: nobody may look inside it. So orders are gathered in short batches, and each batch is priced as a whole."
        />

        <Stagger as="ul" gap={0.08} className="mt-14 grid gap-px overflow-hidden rounded-2xl border border-white/[0.07] bg-white/[0.07] lg:grid-cols-3">
          {REASONS.map((f) => (
            <li key={f.title} className="bg-vl-tile">
              <StaggerItem className="flex h-full flex-col p-7 sm:p-8">
                <motion.span
                  className="inline-flex origin-bottom-left"
                  variants={{
                    hidden: { scale: 0.6, rotate: -12, opacity: 0 },
                    show: { scale: 1, rotate: 0, opacity: 1, transition: { type: 'spring', stiffness: 240, damping: 16, delay: 0.1 } },
                  }}
                >
                  <f.icon className="h-6 w-6 text-brand-300" strokeWidth={1.6} aria-hidden />
                </motion.span>
                <h3 className="mt-6 text-[18px] font-semibold text-vl-ivory">{f.title}</h3>
                <p className="mt-2.5 text-[15px] leading-relaxed text-vl-text">{f.text}</p>
                <p className="mt-auto pt-6 font-mono text-[11px] uppercase tracking-[0.16em] text-vl-muted">{f.spec}</p>
              </StaggerItem>
            </li>
          ))}
        </Stagger>

        <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <Reveal from="left">
            <div className="h-full rounded-2xl border border-brand-400/25 bg-[linear-gradient(180deg,rgba(201,168,76,0.07),rgb(var(--vl-panel)/0.95)_55%)] p-6 sm:p-8">
              <p className="font-mono text-[10.5px] uppercase tracking-[0.2em] text-brand-300">The blur, measured</p>
              <h3 className="mt-3 font-display text-[28px] leading-tight text-vl-ivory">It is a blur, not a guarantee.</h3>
              <p className="mt-4 text-[15px] leading-relaxed text-vl-text">
                Each market has a blur: the size of the random order added to each side of every batch. How well it hides you depends on how big your order is next to it.
              </p>
              <p className="mt-3 text-[15px] leading-relaxed text-vl-text">
                The figures are for one order alone in a batch, measured by simulation. A coin flip is right 50% of the time, so 57% is close to knowing nothing.
              </p>
              <p className="mt-3 text-[15px] leading-relaxed text-vl-text">The order form shows both figures for your order before you send it, and suggests a split when it is large.</p>
            </div>
          </Reveal>

          <Reveal from="right" delay={0.08}>
            <div className="h-full rounded-2xl border border-white/[0.08] bg-vl-panel p-6 sm:p-8">
              <div className="grid grid-cols-[5.5rem_minmax(0,1fr)_minmax(0,1fr)] items-end gap-x-5 border-b border-white/[0.07] pb-3 font-mono text-[10.5px] uppercase leading-snug tracking-[0.14em] text-vl-muted">
                <span>Order size, of the blur</span>
                <span>An observer’s best guess of your side is right</span>
                <span>The totals prove your side</span>
              </div>
              <ul className="divide-y divide-white/[0.06]">
                {BLUR_TABLE.map((row) => (
                  <li key={row.ratio} className="grid grid-cols-[5.5rem_minmax(0,1fr)_minmax(0,1fr)] items-center gap-x-5 py-3.5">
                    <span className="font-display text-[22px] leading-none text-vl-ivory tabular-nums">{formatPct(row.ratio)}</span>
                    <span className="flex items-center gap-3">
                      <span className="w-10 shrink-0 font-mono text-[13px] tabular-nums text-vl-ivory">{formatPct(row.guess)}</span>
                      {/* The bar starts at the coin flip: 50% is knowing nothing. */}
                      <span className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.06]">
                        <GrowBar pct={(row.guess - 0.5) * 200} className="bg-brand-400" />
                      </span>
                    </span>
                    <span className="flex items-center gap-3">
                      <span className="w-10 shrink-0 font-mono text-[13px] tabular-nums text-vl-ivory">{formatPct(row.proof)}</span>
                      <span className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.06]">
                        <GrowBar pct={row.proof * 100} className="bg-no-400" />
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-[13px] leading-relaxed text-vl-muted">The left bars start at 50%, the coin flip. A creator who wants large orders hidden picks a larger blur.</p>
            </div>
          </Reveal>
        </div>
      </Container>
    </section>
  )
}
