import { motion } from 'framer-motion'
import { Lock, Menu, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { api, apiKind } from '@/lib/api'
import { cn } from '@/lib/cn'
import { PAGE_CONTAINER } from '@/lib/layout'
import { isNavActive, NAV_ITEMS } from '@/lib/nav'
import { ThemeToggle } from './ThemeToggle'
import { Tooltip } from './ui/Tooltip'
import { WalletButton } from './WalletButton'

export function AppHeader() {
  const location = useLocation()
  const [menu, setMenu] = useState(false)
  const [scrolled, setScrolled] = useState(false)

  useEffect(() => setMenu(false), [location.pathname])
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 20)
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  return (
    <>
      <header
        className={cn(
          'fixed left-0 right-0 top-0 z-50 transition-all duration-500',
          scrolled ? 'border-b border-white/[0.04] bg-surface-950/90 backdrop-blur-xl' : 'border-b border-white/[0.02] bg-surface-950/70 backdrop-blur-xl',
        )}
      >
        <div className={PAGE_CONTAINER} data-testid="app-header-inner">
          <div className="flex h-16 items-center justify-between lg:h-[72px]">
            <Link to="/" className="group flex items-center gap-3" aria-label="Veiled Markets: home">
              <div className="relative h-10 w-10 overflow-hidden rounded-xl">
                <img src="/logo.png" alt="" className="h-10 w-10 rounded-xl object-cover" />
              </div>
              <div className="hidden sm:block">
                <p className="font-display text-lg font-bold tracking-tight">
                  <span className="gradient-text">Veiled</span>
                  <span className="text-white"> Markets</span>
                </p>
              </div>
            </Link>

            <nav className="hidden items-center gap-1 md:flex" aria-label="Main">
              {NAV_ITEMS.map((item) => {
                const active = isNavActive(item.href, location.pathname)
                return (
                  <Link
                    key={item.name}
                    to={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={cn('relative flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-all duration-200', active ? 'text-white' : 'text-muted hover:text-white')}
                  >
                    <span className="relative z-10">{item.name}</span>
                    {active && <motion.div layoutId="app-nav" className="absolute inset-0 rounded-lg bg-white/[0.06]" transition={{ type: 'spring', duration: 0.4, bounce: 0 }} />}
                  </Link>
                )
              })}
            </nav>

            <div className="flex items-center gap-2.5">
              {apiKind === 'mock' && (
                <Tooltip content="The markets, traders and balances you see are sample data kept in this browser. Nothing is sent to a chain.">
                  <span className="hidden cursor-help items-center gap-1.5 rounded-lg border border-warn/30 bg-warn/[0.06] px-2.5 py-1.5 text-xs font-semibold text-warn sm:flex" data-testid="demo-badge">
                    Demo data
                  </span>
                </Tooltip>
              )}
              <div className="hidden items-center gap-1.5 rounded-lg border border-white/[0.04] bg-white/[0.02] px-2.5 py-1.5 text-xs font-semibold text-muted lg:flex">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-400" />
                <span>{api.chainName.replace('Smart Chain ', '')}</span>
              </div>
              <Tooltip content="Orders, shares and balances are stored encrypted on chain (fully homomorphic encryption, by Zama). Prices and wallet addresses are public.">
                <div className="privacy-indicator hidden cursor-help xl:flex">
                  <Lock className="h-3 w-3" />
                  <span>Sealed orders</span>
                </div>
              </Tooltip>
              <ThemeToggle />
              <button
                type="button"
                onClick={() => setMenu((v) => !v)}
                aria-label={menu ? 'Close menu' : 'Open menu'}
                aria-expanded={menu}
                className="rounded-xl p-2.5 text-muted transition-all duration-200 hover:bg-white/[0.04] hover:text-white md:hidden"
              >
                {menu ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
              </button>
              <WalletButton />
            </div>
          </div>
        </div>
      </header>

      {menu && (
        <div className="fixed inset-0 z-40 md:hidden">
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setMenu(false)} />
          <motion.div
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            transition={{ type: 'spring', duration: 0.4, bounce: 0 }}
            className="absolute bottom-0 right-0 top-0 w-72 border-l border-white/[0.04] bg-surface-900 p-6 pt-20"
          >
            <nav className="flex flex-col gap-2" aria-label="Main">
              {NAV_ITEMS.map((item, i) => {
                const active = isNavActive(item.href, location.pathname)
                return (
                  <motion.div key={item.name} initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.05 }}>
                    <Link
                      to={item.href}
                      onClick={() => setMenu(false)}
                      className={cn(
                        'flex items-center gap-3 rounded-xl px-4 py-3 text-sm font-medium transition-all duration-200',
                        active ? 'bg-white/[0.06] text-white' : 'text-muted hover:bg-white/[0.04] hover:text-white',
                      )}
                    >
                      <item.icon className="h-4 w-4" />
                      {item.name}
                    </Link>
                  </motion.div>
                )
              })}
            </nav>
            <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-white/[0.04] pt-4">
              <span className="h-1.5 w-1.5 rounded-full bg-brand-400" />
              <span className="text-xs text-muted">{api.chainName}</span>
              {apiKind === 'mock' && <span className="text-xs font-semibold text-warn">Demo data</span>}
            </div>
          </motion.div>
        </div>
      )}
    </>
  )
}
