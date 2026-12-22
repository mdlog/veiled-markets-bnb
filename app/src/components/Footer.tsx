import { ArrowUpRight, Github } from 'lucide-react'
import { Link } from 'react-router-dom'
import { DESIGN_CREDIT } from '@/content/protocol'
import { api, apiKind } from '@/lib/api'
import { REPO_URL } from '@/lib/nav'

const socialClass =
  'w-9 h-9 rounded-xl bg-white/[0.03] border border-white/[0.04] flex items-center justify-center text-faint hover:text-white hover:bg-white/[0.06] transition-all duration-200'

const SECTIONS: { title: string; links: { label: string; to: string }[] }[] = [
  {
    title: 'App',
    links: [
      { label: 'Markets', to: '/markets' },
      { label: 'Portfolio', to: '/portfolio' },
      { label: 'Create a market', to: '/create' },
      { label: 'Verify shared shares', to: '/verify' },
    ],
  },
  {
    title: 'Learn',
    links: [
      { label: 'How it works', to: '/docs#how-it-works' },
      { label: 'What stays sealed', to: '/docs#privacy' },
      { label: 'The blur, in numbers', to: '/docs#blur' },
      { label: 'If something fails', to: '/docs#failures' },
      { label: 'Contract addresses', to: '/docs#contracts' },
      { label: 'Glossary', to: '/docs#glossary' },
    ],
  },
]

const BUILT_WITH = ['BNB Chain', 'Zama FHEVM', 'Chainlink price feeds', 'OpenZeppelin Confidential Contracts']

export function Footer() {
  return (
    <footer className="relative mt-32 overflow-hidden border-t border-white/[0.04]">
      <div className="absolute left-1/2 top-0 h-px w-[600px] -translate-x-1/2 bg-gradient-to-r from-transparent via-brand-400/20 to-transparent" />

      <div className="mx-auto max-w-[1440px] px-4 py-16 sm:px-6 lg:px-8 lg:py-20">
        <div className="grid grid-cols-2 gap-8 md:grid-cols-3 lg:grid-cols-4 lg:gap-12">
          <div className="col-span-2 mb-4 md:col-span-3 lg:col-span-1 lg:mb-0">
            <div className="mb-4 flex items-center gap-3">
              <div className="relative h-9 w-9 overflow-hidden rounded-xl">
                <img src="/logo.png" alt="" className="h-9 w-9 rounded-xl object-cover" />
              </div>
              <span className="font-display text-lg text-white">Veiled Markets</span>
            </div>
            <p className="max-w-xs text-sm leading-relaxed text-muted">
              A prediction market on BNB Chain. Prices are public. Orders are sealed. Wallet addresses are public, by design.
            </p>
            {REPO_URL && (
              <div className="mt-6 flex items-center gap-3">
                <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className={socialClass} aria-label="Source code on GitHub">
                  <Github className="h-4 w-4" />
                </a>
              </div>
            )}
          </div>

          {SECTIONS.map((section) => (
            <div key={section.title}>
              <h4 className="mb-4 text-xs font-semibold uppercase tracking-wider text-text">{section.title}</h4>
              <ul className="space-y-2.5">
                {section.links.map((link) => (
                  <li key={link.label}>
                    <Link to={link.to} className="group flex items-center gap-1 text-sm text-muted transition-colors duration-200 hover:text-white">
                      {link.label}
                      <ArrowUpRight className="h-3 w-3 -translate-y-0.5 opacity-0 transition-all duration-200 group-hover:translate-y-0 group-hover:opacity-100" />
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <div>
            <h4 className="mb-4 text-xs font-semibold uppercase tracking-wider text-text">Built with</h4>
            <ul className="space-y-2.5">
              {BUILT_WITH.map((name) => (
                <li key={name} className="text-sm text-muted">
                  {name}
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="mt-16 flex flex-col items-center justify-between gap-4 border-t border-white/[0.04] pt-8 sm:flex-row">
          <p className="text-xs text-muted">© 2026 Veiled Markets. Built on BNB Chain. {DESIGN_CREDIT}</p>
          <span className="text-xs text-muted">
            {api.chainName} · test tokens only · no external review{apiKind === 'mock' ? ' · demo data' : ''}
          </span>
        </div>
      </div>
    </footer>
  )
}
