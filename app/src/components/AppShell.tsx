// The frame every app page sits in: the fixed background, the header, the wrong-network banner, the footer and the
// phone's bottom bar. (The landing page has its own frame.) Where the contracts are not deployed on the build's
// network, the frame shows that in place of the page.
import { AlertTriangle, Construction } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { PAGE_CONTAINER } from '@/lib/layout'
import { AppHeader } from './AppHeader'
import { EmptyState } from './EmptyState'
import { Footer } from './Footer'
import { MobileNav } from './MobileNav'

/** Shown while the connected wallet is on another network: nothing can be sent until it switches. */
export function WrongNetworkBanner() {
  const wallet = api.useWallet()
  if (!wallet.connected || wallet.rightChain) return null
  return (
    <div role="alert" className="border-b border-warn/30 bg-warn/[0.08]" data-testid="wrong-network">
      <div className={cn(PAGE_CONTAINER, 'flex flex-wrap items-center justify-between gap-3 py-2.5')}>
        <p className="flex items-center gap-2 text-sm text-surface-100">
          <AlertTriangle aria-hidden className="h-4 w-4 shrink-0 text-warn" />
          <span>
            Your wallet is on another network. This app runs on <strong className="font-semibold">{api.chainName}</strong>. You can look around, but nothing can be sent until you switch.
          </span>
        </p>
        <button type="button" onClick={() => wallet.switchChain()} className="rounded-lg border border-warn/50 px-3 py-1.5 text-xs font-semibold text-warn transition-colors hover:bg-warn/10">
          Switch network
        </button>
      </div>
    </div>
  )
}

export function AppBackground() {
  return (
    <div className="fixed inset-0 z-0" aria-hidden>
      <div
        className="absolute inset-0"
        style={{
          background: `
            radial-gradient(ellipse at 20% 0%, rgba(201, 168, 76, 0.06) 0%, transparent 50%),
            radial-gradient(ellipse at 80% 100%, rgba(0, 220, 130, 0.04) 0%, transparent 50%),
            radial-gradient(ellipse at 50% 50%, rgb(var(--panel)) 0%, rgb(var(--page)) 100%)
          `,
        }}
      />
      <div
        className="absolute inset-0 opacity-[0.02]"
        style={{
          backgroundImage:
            'linear-gradient(rgb(var(--ov) / calc(0.1 * var(--ov-gain))) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--ov) / calc(0.1 * var(--ov-gain))) 1px, transparent 1px)',
          backgroundSize: '64px 64px',
        }}
      />
      <div className="absolute left-1/2 top-1/4 h-[600px] w-[800px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand-400/[0.03] blur-[120px]" />
    </div>
  )
}

/** What a page shows while the contracts are not on this build's network: nothing can be read or sent. */
export function NotDeployed({ reason }: { reason: string }) {
  return (
    <EmptyState
      as="h1"
      className="mx-auto max-w-2xl"
      icon={<Construction className="h-7 w-7 text-warn" />}
      title="Not deployed on this network yet"
      subtitle={
        <span data-testid="not-deployed">
          {reason} There are no markets to show and nothing can be sent until the contracts are on chain. The docs explain how it will work.
        </span>
      }
      action={
        <>
          <Link to="/docs" className="btn-primary text-sm">
            Read how it works
          </Link>
          <Link to="/" className="btn-secondary text-sm">
            Back to the start
          </Link>
        </>
      }
    />
  )
}

/**
 * `offline`: the page has something to say without the contracts (the docs), so it is shown even where they are not
 * deployed.
 */
export function AppShell({ children, className, wide = true, offline = false }: { children: ReactNode; className?: string; wide?: boolean; offline?: boolean }) {
  const page = api.unavailable && !offline ? <NotDeployed reason={api.unavailable} /> : children
  return (
    <div className="relative min-h-screen overflow-x-clip bg-surface-950">
      <AppBackground />
      <AppHeader />
      <div className="relative z-10 pt-16 lg:pt-[72px]">
        <WrongNetworkBanner />
        <main className={cn(wide ? PAGE_CONTAINER : 'mx-auto max-w-4xl px-4 sm:px-6 lg:px-8', 'pb-24 pt-8 md:pb-8', className)}>{page}</main>
        <Footer />
      </div>
      <MobileNav />
    </div>
  )
}

/** A page's title block: a mono overline, the title in the display face, a lead. */
export function PageHeading({ overline, title, lead, actions }: { overline?: string; title: ReactNode; lead?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0 max-w-3xl">
        {overline && <p className="label-mono mb-3 text-brand-400">{overline}</p>}
        <h1 className="font-display text-3xl leading-tight text-white sm:text-4xl">{title}</h1>
        {lead && <p className="mt-3 text-base leading-relaxed text-text">{lead}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-3">{actions}</div>}
    </div>
  )
}
