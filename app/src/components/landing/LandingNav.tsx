import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { motion, useScroll } from 'framer-motion'
import { ArrowRight, Menu, X } from 'lucide-react'
import { ThemeToggle } from '@/components/ThemeToggle'
import { cn } from '@/lib/cn'
import { scrambled } from './batch-stream'
import { btnPrimary, btnSm, Container } from './shared'

const NAV: { label: string; href: string; route?: boolean }[] = [
  { label: 'How it works', href: '#how' },
  { label: 'What stays sealed', href: '#sealed' },
  { label: 'Why batches', href: '#batches' },
  { label: 'Markets', href: '#markets' },
  { label: 'FAQ', href: '#faq' },
  { label: 'Docs', href: '/docs', route: true },
]

const NAME = 'Veiled Markets'
const DECODE_MS = 1100

/**
 * The name decoding once as the page opens, from random characters into itself, left to right, as an order turns into
 * ciphertext in the hero. Not for reduced motion, and only where `on`.
 */
function useDecodedName(on: boolean): string {
  const [run] = useState(() => on && typeof window !== 'undefined' && !(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false))
  const [shown, setShown] = useState(() => (run ? scrambled(NAME, NAME, 0, 0, 3) : NAME))
  useEffect(() => {
    if (!run) return
    let raf = 0
    const t0 = performance.now() + 250
    const tick = (now: number) => {
      const p = Math.max(0, (now - t0) / DECODE_MS)
      setShown(scrambled(NAME, NAME, p, Math.floor(now / 60), 3))
      if (p < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      setShown(NAME)
    }
  }, [run])
  return shown
}

export function Wordmark({ className, decode = false }: { className?: string; decode?: boolean }) {
  const shown = useDecodedName(decode)
  const decoding = shown !== NAME
  return (
    <span className={cn('flex items-center gap-2.5', className)}>
      <img src="/logo.png" alt="" width={34} height={34} className="h-[34px] w-[34px] rounded-[10px] object-cover" />
      <span className="relative whitespace-nowrap font-display text-[19px] tracking-[-0.01em] text-vl-ivory">
        {/* The name itself holds the width while the decoding characters, of other widths, sit over it. */}
        <span className={decoding ? 'invisible' : undefined}>
          <span className="text-brand-300">Veiled</span> Markets
        </span>
        {decoding && (
          <span aria-hidden="true" className="absolute inset-0">
            <span className="text-brand-300">{shown.slice(0, 6)}</span>
            {shown.slice(6)}
          </span>
        )}
      </span>
    </span>
  )
}

function NavLink({ item, className, onClick }: { item: (typeof NAV)[number]; className: string; onClick?: () => void }) {
  return item.route ? (
    <Link to={item.href} className={className} onClick={onClick}>
      {item.label}
    </Link>
  ) : (
    <a href={item.href} className={className} onClick={onClick}>
      {item.label}
    </a>
  )
}

export function LandingNav() {
  const [scrolled, setScrolled] = useState(false)
  const [open, setOpen] = useState(false)
  const { scrollYProgress } = useScroll()

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  return (
    <header
      className={cn(
        'fixed inset-x-0 top-0 z-50 transition-[background-color,border-color] duration-300',
        scrolled || open ? 'border-b border-white/[0.06] bg-vl-ink/85 backdrop-blur-xl' : 'border-b border-transparent bg-transparent',
      )}
    >
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:rounded-full focus:bg-brand-400 focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-[#0b0b0d]"
      >
        Skip to content
      </a>
      <Container className="flex h-16 items-center justify-between gap-6">
        <a href="#top" aria-label="Veiled Markets, back to top">
          <Wordmark decode />
        </a>

        <nav aria-label="Primary" className="hidden items-center gap-7 lg:flex">
          {NAV.map((item) => (
            <NavLink key={item.label} item={item} className="text-[14px] text-vl-text transition-colors hover:text-vl-ivory" />
          ))}
        </nav>

        <div className="flex items-center gap-2">
          {/* The same light/dark switch as the app's top bar; the choice carries over to the app. */}
          <ThemeToggle className="inline-flex h-10 w-10 items-center justify-center rounded-full p-0 text-vl-text hover:bg-white/[0.06] hover:text-vl-ivory" />
          <Link to="/markets" className={cn(btnPrimary, btnSm, 'hidden sm:inline-flex')}>
            Launch app
            <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
          <button
            type="button"
            className="inline-flex h-10 w-10 items-center justify-center rounded-full text-vl-ivory hover:bg-white/[0.06] lg:hidden"
            aria-expanded={open}
            aria-controls="landing-menu"
            aria-label={open ? 'Close menu' : 'Open menu'}
            onClick={() => setOpen((o) => !o)}
          >
            {open ? <X className="h-5 w-5" aria-hidden /> : <Menu className="h-5 w-5" aria-hidden />}
          </button>
        </div>
      </Container>

      {/* How far down the page the reader is. */}
      <motion.div aria-hidden style={{ scaleX: scrollYProgress }} className="absolute inset-x-0 -bottom-px h-px origin-left bg-gradient-to-r from-brand-500 via-brand-300 to-brand-200" />

      {open && (
        <div id="landing-menu" className="border-t border-white/[0.06] lg:hidden">
          <Container className="flex flex-col py-3">
            {NAV.map((item) => (
              <NavLink key={item.label} item={item} onClick={() => setOpen(false)} className="rounded-lg px-2 py-3 text-[16px] text-vl-text hover:bg-white/[0.04] hover:text-vl-ivory" />
            ))}
            <Link to="/markets" onClick={() => setOpen(false)} className={cn(btnPrimary, btnSm, 'mt-3 w-full sm:hidden')}>
              Launch app
              <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
          </Container>
        </div>
      )}
    </header>
  )
}
