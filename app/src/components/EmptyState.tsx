import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

interface EmptyStateProps {
  icon: ReactNode
  title: string
  subtitle: ReactNode
  action?: ReactNode
  className?: string
  /** The title's heading level: h1 when the empty state is the whole page. */
  as?: 'h1' | 'h2' | 'h3'
}

export function EmptyState({ icon, title, subtitle, action, className, as: Heading = 'h3' }: EmptyStateProps) {
  return (
    <div className={cn('glass-card relative overflow-hidden rounded-2xl px-8 py-14 text-center', className)}>
      <div className="pointer-events-none absolute inset-0 opacity-30" style={{ backgroundImage: 'radial-gradient(circle at 50% 30%, rgba(201, 168, 76, 0.07), transparent 60%)' }} />
      <div className="relative">
        <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-2xl border border-surface-700/30 bg-surface-800/40">{icon}</div>
        <Heading className="mb-2 text-lg font-semibold text-white">{title}</Heading>
        <p className="mx-auto max-w-sm text-pretty text-sm leading-relaxed text-muted">{subtitle}</p>
        {action && <div className="mt-6 flex flex-wrap justify-center gap-3">{action}</div>}
      </div>
    </div>
  )
}
