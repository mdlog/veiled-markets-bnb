import { ShieldCheck } from 'lucide-react'
import type { Market } from '@/lib/api'
import { CopyButton } from '../ui/Address'
import { VisibilityTag } from '../ui/kit'

/** The market's rules and the hash that locks them. */
export function RulesCard({ market }: { market: Market }) {
  return (
    <section className="glass-card p-5 sm:p-6" aria-labelledby="rules-title">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="rules-title" className="text-heading text-white">
          Rules
        </h2>
        <VisibilityTag kind="public" />
      </div>
      <p className="whitespace-pre-line text-sm leading-relaxed text-text">{market.rules}</p>

      <div className="mt-4 rounded-xl border border-yes/20 bg-yes/[0.04] p-3.5">
        <p className="flex items-center gap-2 text-sm font-semibold text-white">
          <ShieldCheck aria-hidden className="h-4 w-4 text-yes" />
          Rules locked on chain
        </p>
        <p className="mt-1 text-xs leading-relaxed text-text">
          Every order names the hash of these rules. If the rules on chain were different from the ones you are reading, the chain would refuse the order.
        </p>
        <dl className="mt-2.5">
          <dt className="label-mono text-muted">Rules hash</dt>
          <dd className="mt-1 flex items-start gap-1.5">
            <span className="cipher break-all text-xs text-text" data-testid="rules-hash">
              {market.rulesHash}
            </span>
            <CopyButton value={market.rulesHash} label="Copy rules hash" className="shrink-0" />
          </dd>
        </dl>
      </div>
    </section>
  )
}
