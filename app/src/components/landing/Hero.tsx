import { useMemo, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { motion, useReducedMotion } from 'framer-motion'
import { Activity, ArrowRight, ArrowUpRight, Boxes, Lock, ShieldCheck } from 'lucide-react'
import { api, apiKind, type Market } from '@/lib/api'
import { cn } from '@/lib/cn'
import { LIMITS } from '@/lib/create-form'
import { addressUrl } from '@/lib/explorer'
import { formatPct } from '@/lib/format'
import { clearedOnly } from '@/lib/market'
import { BatchStream } from './BatchStream'
import { btnLg, btnPrimary, btnSecondary, Container, CountUp, EASE, Stagger, StaggerItem } from './shared'

const BUILT_WITH = [
  { icon: Lock, text: 'Zama FHEVM' },
  { icon: Activity, text: 'Chainlink price feeds' },
  { icon: ShieldCheck, text: 'OpenZeppelin Confidential Contracts' },
  { icon: Boxes, text: 'BNB Chain' },
]

/** How many of a market's last cleared batches the stage cycles through. */
const STAGE_BATCHES = 8

export function Hero({ markets, loading }: { markets: Market[]; loading: boolean }) {
  const reduce = useReducedMotion()
  const rise = (delay: number, y = 22) => (reduce ? {} : { initial: { opacity: 0, y }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.8, ease: EASE, delay } })

  // The market on the stage: the open one with the most cleared batches, so its prices are real ones.
  const featured = useMemo(() => [...markets].filter((m) => m.outcome === 'open').sort((a, b) => b.clearedBatches - a.clearedBatches)[0], [markets])
  const batches = api.useBatches(featured?.id ?? 0).data
  const prices = useMemo(
    () =>
      clearedOnly(batches ?? [])
        .slice(-STAGE_BATCHES)
        .map((b) => ({ id: b.id, price: b.price as number })),
    [batches],
  )
  const live = !!featured && prices.length > 0
  const demoData = apiKind === 'mock'

  const pill = (
    <>
      <span className="relative flex h-1.5 w-1.5">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-yes-400 opacity-60" />
        <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-yes-400" />
      </span>
      {demoData ? `Demo data · built for ${api.chainName}` : api.unavailable ? `Not deployed on ${api.chainName} yet` : `Live on ${api.chainName}`}
    </>
  )
  const pillClass =
    'inline-flex items-center gap-2.5 rounded-full border border-white/[0.1] bg-white/[0.03] py-1.5 pl-3 pr-3.5 text-[13px] text-vl-text backdrop-blur-sm transition-colors'

  return (
    <section aria-labelledby="hero-title" className="relative overflow-hidden pb-16 pt-32 sm:pb-20 sm:pt-40">
      <div aria-hidden className="vl-hero-light">
        <div className="vl-hero-glow" />
        <div className="vl-hero-beams" />
      </div>

      {/* On large screens the stream fills the right of the hero to the window's edge, behind the copy's column. */}
      <div className="relative">
        <Container className="grid items-center gap-10 lg:min-h-[620px] lg:grid-cols-12 lg:gap-10">
          <div className="relative z-10 lg:col-span-6">
            {demoData || api.unavailable || !api.explorer ? (
              <motion.p {...rise(0)} className={pillClass}>
                {pill}
              </motion.p>
            ) : (
              <motion.a {...rise(0)} href={addressUrl(api.explorer, api.addresses.markets)} target="_blank" rel="noreferrer" className={cn(pillClass, 'hover:border-brand-400/40 hover:text-vl-ivory')}>
                {pill}
                <ArrowUpRight className="h-3.5 w-3.5 text-vl-muted" aria-hidden />
                <span className="sr-only">(opens the markets contract on the block explorer in a new tab)</span>
              </motion.a>
            )}

            <h1 id="hero-title" className="mt-8 font-display text-[clamp(3rem,7.2vw,5.6rem)] leading-[1] tracking-[-0.03em] text-vl-ivory">
              <HeadlineLine delay={0.08}>Public prices.</HeadlineLine>
              <HeadlineLine delay={0.2}>
                Sealed{' '}
                <span className="relative inline-block">
                  <em className="text-brand-300">orders.</em>
                  {!reduce && (
                    <motion.span aria-hidden className="vl-veil-cover" initial={{ scaleX: 1 }} animate={{ scaleX: 0 }} transition={{ duration: 0.95, ease: [0.65, 0, 0.35, 1], delay: 1.05 }} />
                  )}
                </span>
              </HeadlineLine>
            </h1>

            <motion.p {...rise(0.34)} className="mt-7 max-w-[34rem] text-[18px] leading-[1.65] text-vl-text">
              Veiled Markets is a prediction market on BNB Chain where everyone sees the price and nobody sees your order. Its side, its size and whether it buys or sells
              are encrypted in your browser and stay encrypted on chain. Your wallet address stays public.
            </motion.p>

            <motion.div {...rise(0.44)} className="mt-9 flex flex-col gap-3 sm:flex-row sm:items-center">
              <Link to="/markets" className={cn(btnPrimary, btnLg)}>
                Launch app
                <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
              <a href="#how" className={cn(btnSecondary, btnLg)}>
                See how it works
              </a>
            </motion.div>

            <motion.p {...rise(0.52)} className="mt-5 text-[14px] text-vl-muted">
              New here?{' '}
              <Link to="/docs" className="font-medium text-vl-ivory underline decoration-brand-400/50 underline-offset-4 hover:decoration-brand-300">
                Read what is hidden and what is not
              </Link>
              , in plain words.
            </motion.p>

            <motion.ul {...rise(0.6)} aria-label="Built with" className="mt-10 flex flex-wrap items-center gap-x-7 gap-y-3 text-[14px] text-vl-muted">
              {BUILT_WITH.map((p) => (
                <li key={p.text} className="inline-flex items-center gap-2">
                  <p.icon className="h-4 w-4 text-brand-300" strokeWidth={1.7} aria-hidden />
                  {p.text}
                </li>
              ))}
            </motion.ul>
          </div>

          <motion.div
            className="relative -mx-5 h-[560px] sm:-mx-8 sm:h-[600px] lg:absolute lg:-bottom-4 lg:-top-20 lg:right-0 lg:mx-0 lg:h-auto lg:w-[56vw]"
            {...(reduce ? {} : { initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { duration: 1.4, ease: EASE, delay: 0.35 } })}
          >
            <BatchStream question={featured?.question} prices={prices} className="vl-stream-stage absolute inset-x-0 bottom-10 top-0 h-auto" />
            <p className="absolute bottom-0 right-5 max-w-[26rem] text-right text-[12px] leading-snug text-vl-muted sm:right-8 lg:right-10">
              {live
                ? `The prices are this market’s last cleared batches${demoData ? ', from the demo data' : ''}. Wallets, sides and sizes are examples.`
                : 'An example: wallets, orders and prices are made up.'}
            </p>
          </motion.div>
        </Container>
      </div>

      <Container className="relative mt-20 sm:mt-24">
        <FactsStrip markets={loading ? null : markets} />
      </Container>
    </section>
  )
}

/** One line of the headline, rising from behind its own baseline. */
function HeadlineLine({ children, delay }: { children: ReactNode; delay: number }) {
  const reduce = useReducedMotion()
  if (reduce) return <span className="block">{children}</span>
  return (
    <span className="-mb-[0.14em] block overflow-hidden pb-[0.14em]">
      <motion.span className="block" initial={{ y: '112%' }} animate={{ y: 0 }} transition={{ duration: 0.95, ease: EASE, delay }}>
        {children}
      </motion.span>
    </span>
  )
}

function FactsStrip({ markets }: { markets: Market[] | null }) {
  const open = markets?.filter((m) => m.outcome === 'open').length ?? null
  const cleared = markets?.reduce((sum, m) => sum + m.clearedBatches, 0) ?? null
  const whole = (n: number) => Math.round(n).toLocaleString('en-US')
  const items: { value: ReactNode; label: string }[] = [
    { value: open === null ? '—' : <CountUp to={open} />, label: 'Markets open now' },
    { value: cleared === null ? '—' : <CountUp to={cleared} format={whole} />, label: 'Batches cleared, each at one price' },
    { value: <CountUp to={4} />, label: 'Encrypted amounts in every order, whatever it does' },
    { value: <CountUp to={LIMITS.maxFeeBps / 100} format={(n) => formatPct(Math.round(n) / 100)} />, label: 'The most a market may charge on a buy' },
  ]

  return (
    <Stagger as="dl" gap={0.1} className="grid grid-cols-2 gap-x-6 gap-y-10 lg:grid-cols-4">
      {items.map((f) => (
        <StaggerItem key={f.label} className="flex flex-col-reverse justify-end gap-2.5 border-l border-white/[0.1] pl-5 sm:pl-6">
          <dt className="text-[13.5px] leading-snug text-vl-muted">{f.label}</dt>
          <dd className="font-display text-[34px] leading-none text-vl-ivory tabular-nums sm:text-[42px]">{f.value}</dd>
        </StaggerItem>
      ))}
    </Stagger>
  )
}
