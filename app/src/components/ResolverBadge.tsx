import { Activity, Scale } from 'lucide-react'
import type { Market } from '@/lib/api'
import { cn } from '@/lib/cn'
import { Tooltip } from './ui/Tooltip'

/** How a market gets its answer: a Chainlink price feed, or the sealed court. */
export function ResolverBadge({ market, className }: { market: Market; className?: string }) {
  const r = market.resolver
  return r.kind === 'chainlink' ? (
    <Tooltip content={`Decided by the Chainlink ${r.feed} price feed at a set time. Nobody votes.`}>
      <span className={cn('category-badge inline-flex cursor-help items-center gap-1.5 text-day', className)}>
        <Activity aria-hidden className="h-3 w-3" />
        Chainlink price
      </span>
    </Tooltip>
  ) : (
    <Tooltip content="Decided by bonded voters after trading ends. Each ballot is encrypted, and only the Yes and No counts are opened. A count can be disputed before it is final.">
      <span className={cn('category-badge inline-flex cursor-help items-center gap-1.5 text-lamp', className)}>
        <Scale aria-hidden className="h-3 w-3" />
        Sealed court
      </span>
    </Tooltip>
  )
}
