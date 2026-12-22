// The small shared pieces: buttons, the two frames (the record and the hand), notices, figures.
import { AlertTriangle, CheckCircle2, Info, Loader2, Octagon } from 'lucide-react'
import { forwardRef, useId, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { EyeGlyph, VeilGlyph } from './glyphs'

// ---- Button -----------------------------------------------------------------------------------------------------

type Variant = 'primary' | 'secondary' | 'ghost' | 'day' | 'danger' | 'lamp'
type Size = 'xs' | 'sm' | 'md' | 'lg'

const VARIANT: Record<Variant, string> = {
  primary: 'btn-primary !px-4 !py-0',
  secondary: 'border border-line-strong text-ivory hover:bg-white/[0.04] active:bg-white/[0.06]',
  ghost: 'text-text hover:bg-white/[0.05] hover:text-ivory',
  day: 'border border-day/40 text-day hover:bg-day/10',
  danger: 'border border-no/50 text-no hover:bg-no/10',
  // A private action that is not the page's main one: reveal, hide.
  lamp: 'border border-lamp/40 text-lamp hover:bg-lamp/10 active:bg-lamp/[0.14]',
}
const SIZE: Record<Size, string> = {
  xs: 'h-7 px-2 text-caption gap-1 rounded-md',
  sm: 'h-9 px-3 text-body-sm gap-1.5 rounded-lg',
  md: 'h-11 px-4 text-body-sm gap-2 rounded-xl sm:h-10',
  lg: 'h-12 px-6 text-body gap-2 rounded-xl',
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  size?: Size
  /** Shows a spinner and blocks the button. */
  busy?: boolean
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', busy, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cn(
        'inline-flex select-none items-center justify-center whitespace-nowrap font-semibold transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:translate-y-0',
        VARIANT[variant],
        SIZE[size],
        className,
      )}
      {...rest}
    >
      {busy && <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />}
      {children}
    </button>
  )
})

/** The class of a link that should look like a button. */
export const buttonClass = (variant: Variant = 'secondary', size: Size = 'md', className?: string) =>
  cn('inline-flex select-none items-center justify-center whitespace-nowrap font-semibold transition-colors duration-150', VARIANT[variant], SIZE[size], className)

// ---- The two inks -----------------------------------------------------------------------------------------------

export type Visibility = 'public' | 'private'

/** A stamp that says who can read a surface. */
export function VisibilityTag({ kind, label, className }: { kind: Visibility; label?: string; className?: string }) {
  return kind === 'public' ? (
    <span className={cn('inline-flex items-center gap-1.5 rounded-stamp border border-day/35 px-1.5 py-1 font-mono text-tag uppercase text-day', className)}>
      <EyeGlyph className="h-3 w-3" />
      {label ?? 'Anyone can see'}
    </span>
  ) : (
    <span className={cn('inline-flex items-center gap-1.5 rounded-stamp border border-lamp/40 px-1.5 py-1 font-mono text-tag uppercase text-lamp', className)}>
      <VeilGlyph className="h-3 w-3" />
      {label ?? 'Only you'}
    </span>
  )
}

interface PanelProps {
  title?: ReactNode
  /** Replaces the tag's words ("Anyone can see" / "Only you"). */
  tagLabel?: string
  actions?: ReactNode
  children: ReactNode
  className?: string
  bodyClassName?: string
  tag?: boolean
  as?: 'section' | 'div' | 'aside'
}

function Frame({ ink, title, tagLabel, actions, children, className, bodyClassName, tag = true, as = 'section' }: PanelProps & { ink: 'record' | 'hand' }) {
  const id = useId()
  const Tag = as
  return (
    <Tag aria-labelledby={title ? id : undefined} className={cn(ink === 'record' ? 'frame-record' : 'frame-hand', className)}>
      {(title || tag || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-1 pt-5">
          {title ? (
            <h3 id={id} className="text-heading text-ivory">
              {title}
            </h3>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            {actions}
            {tag && <VisibilityTag kind={ink === 'record' ? 'public' : 'private'} label={tagLabel} />}
          </div>
        </div>
      )}
      <div className={cn('px-5 pb-5 pt-3', bodyClassName)}>{children}</div>
    </Tag>
  )
}

/** The record: what the chain shows to anyone. A daylight edge along the top. */
export const RecordPanel = (p: PanelProps) => <Frame ink="record" {...p} />
/** The hand: what only you can read. A hatched veil edge along the top. */
export const HandPanel = (p: PanelProps) => <Frame ink="hand" {...p} />

/** Where the record and the hand meet. */
export function Seam({ orientation = 'vertical', className }: { orientation?: 'vertical' | 'horizontal'; className?: string }) {
  return <div aria-hidden className={cn(orientation === 'vertical' ? 'seam-v self-stretch' : 'seam-h w-full', className)} />
}

// ---- Notice -----------------------------------------------------------------------------------------------------

type Tone = 'error' | 'warn' | 'info' | 'success'
const TONE: Record<Tone, { icon: typeof Info; cls: string }> = {
  error: { icon: Octagon, cls: 'border-no/40 bg-no/[0.06] text-no' },
  warn: { icon: AlertTriangle, cls: 'border-warn/40 bg-warn/[0.06] text-warn' },
  info: { icon: Info, cls: 'border-day/30 bg-day/[0.05] text-day' },
  success: { icon: CheckCircle2, cls: 'border-yes/35 bg-yes/[0.06] text-yes' },
}

/** The one pattern for errors, warnings and notes: what happened, what to do next, an optional action. */
export function Notice({ tone = 'info', title, children, action, className }: { tone?: Tone; title?: ReactNode; children?: ReactNode; action?: ReactNode; className?: string }) {
  const { icon: Icon, cls } = TONE[tone]
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={cn('flex gap-3 rounded-panel border p-3.5', cls, className)}>
      <Icon aria-hidden className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} />
      <div className="min-w-0 flex-1 text-body-sm">
        {title && <p className="font-semibold text-ivory">{title}</p>}
        {children && <div className={cn('text-text', title && 'mt-1')}>{children}</div>}
        {action && <div className="mt-3 flex flex-wrap gap-2">{action}</div>}
      </div>
    </div>
  )
}

// ---- Small things -----------------------------------------------------------------------------------------------

export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden className={cn('skeleton block h-4', className)} />
}

/** A labelled figure. */
export function Stat({ label, value, sub, className }: { label: ReactNode; value: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <div className={cn('min-w-0', className)}>
      <dt className="font-mono text-tag uppercase text-muted">{label}</dt>
      <dd className="mt-1.5 truncate font-mono text-ledger tabular-nums text-ivory">{value}</dd>
      {sub && <dd className="mt-0.5 text-caption text-muted">{sub}</dd>}
    </div>
  )
}

export function Overline({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn('font-mono text-tag uppercase text-muted', className)}>{children}</p>
}

/** A row of a facts list: a label on the left, its value on the right. */
export function Fact({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex items-baseline justify-between gap-4 py-2', className)}>
      <dt className="shrink-0 text-xs text-muted">{label}</dt>
      <dd className="min-w-0 text-right text-sm font-medium tabular-nums text-surface-100">{children}</dd>
    </div>
  )
}

/** Marks data that comes from the in-browser demo, not from the chain. */
export function DemoTag({ className, children }: { className?: string; children?: ReactNode }) {
  return (
    <span className={cn('inline-block rounded-stamp border border-warn/40 px-1.5 py-1 font-mono text-tag uppercase text-warn', className)}>
      {children ?? 'Demo data'}
    </span>
  )
}
