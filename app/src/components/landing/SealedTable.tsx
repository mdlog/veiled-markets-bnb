import { Eye, EyeOff, Info, Users } from 'lucide-react'
import { PUBLIC_BY_DESIGN, SEALED_ROWS, type SealedRow } from '@/content/protocol'
import { cn } from '@/lib/cn'
import { Container, Reveal, Rule, SectionHeading, Stagger, StaggerItem, Tag, VeilDraw } from './shared'

function State({ text, delay }: { text: string; delay: number }) {
  if (text === 'Public') return <Tag tone="public">Public</Tag>
  if (text === 'Sealed') return <VeilDraw label="Sealed" className="w-[4.5em]" delay={delay} />
  return <span className="text-[13.5px] leading-snug text-vl-text">{text}</span>
}

function Who({ row }: { row: SealedRow }) {
  const Icon = row.kind === 'opens' ? Users : row.kind === 'nobody' ? EyeOff : Eye
  return (
    <span className={cn('inline-flex items-start gap-2 text-[14.5px] leading-snug', row.kind === 'opens' ? 'text-vl-text' : 'font-medium text-vl-ivory')}>
      <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', row.kind === 'opens' ? 'text-vl-muted' : 'text-brand-300')} aria-hidden />
      {row.who}
    </span>
  )
}

const COLS = 'md:grid md:grid-cols-[minmax(0,5fr)_minmax(0,3fr)_minmax(0,2fr)_minmax(0,4fr)] md:items-center md:gap-6'

export function SealedTable() {
  return (
    <section id="sealed" aria-labelledby="sealed-title" className="relative py-24 sm:py-32">
      <Rule />
      <Container>
        <SectionHeading
          id="sealed-title"
          index="02"
          eyebrow="What stays sealed"
          title={
            <>
              <em className="text-brand-300">Sealed</em> where it counts.
              <br className="hidden sm:block" /> Public where it has to be.
            </>
          }
          lead="A market needs a public price. It does not need to know what you ordered. This is every value the market keeps, and who can decrypt it."
        />

        <Reveal className="mt-14">
          <div role="table" aria-label="What stays sealed, and who can decrypt it" className="overflow-hidden rounded-2xl border border-white/[0.08] bg-vl-panel">
            <div role="row" className={cn('hidden border-b border-white/[0.07] px-6 py-4 font-mono text-[10.5px] uppercase tracking-[0.18em] text-vl-muted sm:px-8', COLS)}>
              <span role="columnheader">Value</span>
              <span role="columnheader">While the market is open</span>
              <span role="columnheader">Afterwards</span>
              <span role="columnheader">Who can decrypt it</span>
            </div>
            <Stagger gap={0.06} delay={0.15} className="divide-y divide-white/[0.06]">
              {SEALED_ROWS.map((row, i) => (
                <StaggerItem from="fade" key={row.value}>
                  <div role="row" className={cn('space-y-3 px-6 py-5 sm:px-8 md:space-y-0', COLS)}>
                    <p role="cell" className="text-[15.5px] leading-snug text-vl-ivory">
                      {row.value}
                    </p>
                    <p role="cell" className="flex items-center gap-3">
                      <span className="w-24 shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] text-vl-muted md:hidden">While open</span>
                      <State text={row.whileOpen} delay={0.3 + i * 0.08} />
                    </p>
                    <p role="cell" className="flex items-center gap-3">
                      <span className="w-24 shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] text-vl-muted md:hidden">Afterwards</span>
                      <State text={row.after} delay={0.4 + i * 0.08} />
                    </p>
                    <p role="cell" className="flex items-start gap-3">
                      <span className="w-24 shrink-0 pt-0.5 font-mono text-[10px] uppercase tracking-[0.14em] text-vl-muted md:hidden">Who</span>
                      <Who row={row} />
                    </p>
                  </div>
                </StaggerItem>
              ))}
            </Stagger>
          </div>
        </Reveal>

        <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
          <Reveal from="left">
            <div className="h-full rounded-2xl border border-white/[0.08] bg-vl-panel p-6 sm:p-8">
              <div className="flex items-center gap-3">
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white/[0.05] text-vl-text">
                  <Eye className="h-[18px] w-[18px]" aria-hidden />
                </span>
                <h3 className="text-[18px] font-semibold text-vl-ivory">Public by design</h3>
              </div>
              <Stagger as="ul" gap={0.07} delay={0.2} className="mt-5 divide-y divide-white/[0.06]">
                {PUBLIC_BY_DESIGN.map((item) => (
                  <StaggerItem as="li" from="fade" key={item} className="py-3 text-[15px] text-vl-text">
                    {item}
                  </StaggerItem>
                ))}
              </Stagger>
            </div>
          </Reveal>

          <Reveal from="right" delay={0.08}>
            <div className="flex h-full flex-col justify-center gap-4 rounded-2xl border border-brand-400/25 bg-[linear-gradient(180deg,rgba(201,168,76,0.07),rgb(var(--vl-panel)/0.95)_55%)] p-6 text-[15px] leading-relaxed text-vl-text sm:p-8">
              <span className="flex h-9 w-9 items-center justify-center rounded-full border border-brand-400/30 bg-brand-400/10">
                <Info className="h-[18px] w-[18px] text-brand-300" aria-hidden />
              </span>
              <div className="space-y-3">
                <p>
                  <span className="font-semibold text-vl-ivory">Your wallet address is public.</span> Anyone can see that your wallet sent an order to a market, and when. They cannot
                  see which side you took, how much, or whether you bought or sold.
                </p>
                <p>This market hides what you trade. It does not hide that you trade.</p>
              </div>
            </div>
          </Reveal>
        </div>
      </Container>
    </section>
  )
}
