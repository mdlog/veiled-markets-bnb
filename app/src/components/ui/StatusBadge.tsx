import { cn } from '@/lib/cn'
import type { StatusTone } from '@/lib/market'

const TONE: Record<StatusTone, { cls: string; dot?: string }> = {
  yes: { cls: 'bg-yes-500/20 text-yes-400 border-yes-500/30', dot: 'bg-yes-400' },
  no: { cls: 'bg-no-500/20 text-no-400 border-no-500/30' },
  gold: { cls: 'bg-brand-500/20 text-brand-400 border-brand-500/30', dot: 'bg-brand-400' },
  warn: { cls: 'bg-yellow-500/20 text-yellow-400 border-yellow-500/30' },
  muted: { cls: 'bg-white/[0.05] text-text border-white/[0.08]' },
}

/** A market's state as a small stamp. A pulsing dot marks states that are live. */
export function StatusBadge({ label, tone, live = false, size = 'sm', className }: { label: string; tone: StatusTone; live?: boolean; size?: 'sm' | 'md'; className?: string }) {
  const t = TONE[tone]
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded border font-mono font-bold uppercase', t.cls, size === 'sm' ? 'px-2 py-0.5 text-[10px]' : 'px-3 py-1 text-xs', className)}>
      {live && t.dot && <span className={cn('h-1.5 w-1.5 animate-pulse rounded-full', t.dot)} />}
      {label}
    </span>
  )
}
