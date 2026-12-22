import { Link } from 'react-router-dom'
import { DESIGN_CREDIT } from '@/content/protocol'
import { api } from '@/lib/api'
import { REPO_URL } from '@/lib/nav'
import { Wordmark } from './LandingNav'
import { Container, Reveal, Rule, Stagger, StaggerItem } from './shared'

type FooterLink = { label: string; to?: string; href?: string }

const COLUMNS: { title: string; links: FooterLink[] }[] = [
  {
    title: 'Product',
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
      { label: 'How it works', href: '#how' },
      { label: 'What stays sealed', href: '#sealed' },
      { label: 'Why batches', href: '#batches' },
      { label: 'FAQ', href: '#faq' },
    ],
  },
  {
    title: 'Docs',
    links: [
      { label: 'Privacy model', to: '/docs#privacy' },
      { label: 'The blur, in numbers', to: '/docs#blur' },
      { label: 'If something fails', to: '/docs#failures' },
      { label: 'Glossary', to: '/docs#glossary' },
    ],
  },
  {
    title: 'Check',
    links: [{ label: 'Contract addresses', to: '/docs#contracts' }, ...(REPO_URL ? [{ label: 'Source code', href: REPO_URL }] : [])],
  },
]

const linkClass = 'text-[14px] text-vl-muted transition-colors hover:text-vl-ivory'

export function LandingFooter() {
  return (
    <footer className="relative pb-10 pt-16">
      <Rule />
      <Container>
        <div className="grid gap-12 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)]">
          <Reveal from="fade">
            <Wordmark />
            <p className="mt-5 max-w-xs text-[14px] leading-relaxed text-vl-muted">A prediction market on BNB Chain. Public prices, sealed orders.</p>
          </Reveal>
          <nav aria-label="Footer">
            <Stagger gap={0.08} className="grid grid-cols-2 gap-8 sm:grid-cols-4">
              {COLUMNS.map((col) => (
                <StaggerItem key={col.title}>
                  <p className="font-mono text-[10.5px] uppercase tracking-[0.2em] text-vl-text">{col.title}</p>
                  <ul className="mt-4 space-y-3">
                    {col.links.map((l) => (
                      <li key={l.label}>
                        {l.to ? (
                          <Link to={l.to} className={linkClass}>
                            {l.label}
                          </Link>
                        ) : l.href?.startsWith('#') ? (
                          <a href={l.href} className={linkClass}>
                            {l.label}
                          </a>
                        ) : (
                          <a href={l.href} target="_blank" rel="noreferrer" className={linkClass}>
                            {l.label}
                          </a>
                        )}
                      </li>
                    ))}
                  </ul>
                </StaggerItem>
              ))}
            </Stagger>
          </nav>
        </div>

        <div className="mt-14 flex flex-col gap-3 border-t border-white/[0.06] pt-6 text-[13px] text-vl-muted lg:flex-row lg:items-end lg:justify-between">
          <div className="space-y-1">
            <p>© 2026 Veiled Markets. Built on BNB Chain with Zama FHEVM, Chainlink and OpenZeppelin Confidential Contracts.</p>
            <p>{DESIGN_CREDIT}</p>
          </div>
          <p className="shrink-0 font-mono text-[11px] uppercase tracking-[0.16em] sm:whitespace-nowrap">{api.chainName} · test tokens only · no external review</p>
        </div>
      </Container>
    </footer>
  )
}
