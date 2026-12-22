// A value only the connected wallet can read, wherever one is shown: a balance, shares, an order's amounts, a vote.
//
//   sealed     a hatched bar, the value's short handle, "Only you can decrypt this", and a Reveal button
//   revealing  the bar with a moving sheen while the value is decrypted
//   revealed   the number, with a button to hide it again
//
// Revealing asks the wallet for one signature the first time in a session, and costs no gas. A value shown once
// stays readable when it changes (see lib/reveal.ts), until it is hidden.
import { Eye, EyeOff, Loader2 } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { api, NO_HANDLE, type Sealed } from '@/lib/api'
import { cn } from '@/lib/cn'
import { formatUnits, shortHandle } from '@/lib/format'
import { isKept, keepReadable, revealHandles, stopKeeping, useRevealState, type SealedContract } from '@/lib/reveal'
import { Tooltip } from './ui/Tooltip'

export type SealedState = 'empty' | 'sealed' | 'revealing' | 'revealed'

/** The state a sealed value is shown in, given what is known about it. */
export function sealedState(handle: string, value: bigint | undefined, busy: boolean, hidden: boolean): SealedState {
  if (handle === NO_HANDLE) return 'empty'
  if (value !== undefined && !hidden) return 'revealed'
  return busy ? 'revealing' : 'sealed'
}

const SIZE = {
  sm: { text: 'text-sm', figure: 'font-mono text-sm', handle: 'text-[11px]' },
  md: { text: 'text-base', figure: 'font-mono text-base', handle: 'text-xs' },
  lg: { text: 'text-2xl', figure: 'font-display text-3xl', handle: 'text-xs' },
} as const

export interface SealedValueProps {
  sealed: Sealed
  /** The contract that holds the value: it decides which permit the reveal uses. */
  contract: SealedContract
  /** What the value is, for screen readers and tooltips: "cUSDC balance", "YES shares". */
  label: string
  /** Written after the number: "cUSDC", "shares". */
  unit?: ReactNode
  decimals?: number
  /** How to print the revealed number, if not as a 6-decimal amount. */
  format?: (value: bigint) => ReactNode
  size?: keyof typeof SIZE
  /** A name for this value that survives its handle changing ("cusdc", "m2:yes"), so it stays readable once revealed. */
  slot?: string
  /** Show the short ciphertext handle next to the veil. */
  showHandle?: boolean
  /** Show the line "Only you can decrypt this" under the value while it is sealed. */
  caption?: boolean
  className?: string
}

export function SealedValue({ sealed, contract, label, unit, decimals = 2, format, size = 'md', slot, showHandle = true, caption = false, className }: SealedValueProps) {
  const handle = sealed.handle
  const cached = api.useRevealed(handle)
  const value = cached ?? sealed.value
  const { busy, error } = useRevealState(handle)
  const [hidden, setHidden] = useState(false)
  const state = sealedState(handle, value, busy, hidden)
  const s = SIZE[size]

  // A value the user chose to keep readable is decrypted again when its handle changes.
  useEffect(() => {
    if (!slot || handle === NO_HANDLE || value !== undefined || busy || error || !isKept(slot)) return
    void revealHandles([handle], contract).catch(() => undefined)
  }, [slot, handle, value, busy, error, contract])

  const reveal = () => {
    setHidden(false)
    if (slot) keepReadable(slot)
    if (value === undefined) void revealHandles([handle], contract).catch(() => undefined)
  }
  const hide = () => {
    setHidden(true)
    if (slot) stopKeeping(slot)
  }

  if (state === 'empty') {
    return (
      <span data-state="empty" className={cn('inline-flex items-baseline gap-1.5', className)} title="Nothing is stored here yet">
        <span className={cn(s.figure, 'tabular-nums text-text')}>{format ? format(0n) : formatUnits(0n, decimals)}</span>
        {unit && <span className="text-xs text-muted">{unit}</span>}
      </span>
    )
  }

  if (state === 'revealed' && value !== undefined) {
    return (
      <span data-state="revealed" className={cn('inline-flex items-center gap-2', className)}>
        <span className="inline-flex items-baseline gap-1.5">
          <span className={cn(s.figure, 'tabular-nums text-white')} aria-label={`${label}, revealed`}>
            {format ? format(value) : formatUnits(value, decimals)}
          </span>
          {unit && <span className="text-xs text-muted">{unit}</span>}
        </span>
        <Tooltip content="Hide this value again. It stays decrypted in this session, so showing it again needs no signature.">
          <button type="button" onClick={hide} aria-label={`Hide ${label}`} className="inline-flex h-6 w-6 items-center justify-center rounded-md text-lamp/80 transition-colors hover:bg-lamp/10 hover:text-lamp">
            <EyeOff className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
      </span>
    )
  }

  const revealing = state === 'revealing'
  return (
    <span data-state={state} className={cn('inline-flex flex-col gap-1', className)}>
      <span className={cn('inline-flex flex-wrap items-center gap-x-2 gap-y-1', s.text)}>
        <Tooltip content="This number is stored encrypted. Only your wallet can decrypt it.">
          <span role="img" aria-label={`${label}: sealed`} className="veil-bar" data-busy={revealing} tabIndex={0} />
        </Tooltip>
        {showHandle && (
          <Tooltip content="Ciphertext handle: the public name of this encrypted value. Anyone can see the handle. Nobody can read the number behind it without your wallet.">
            <span className={cn('cipher cursor-help text-muted', s.handle)}>{shortHandle(handle)}</span>
          </Tooltip>
        )}
        {revealing ? (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-lamp" role="status">
            <Loader2 aria-hidden className="h-3 w-3 animate-spin" />
            Decrypting…
          </span>
        ) : (
          <button
            type="button"
            onClick={reveal}
            aria-label={`Reveal ${label}`}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-lamp/40 px-2 text-[11px] font-semibold text-lamp transition-colors hover:bg-lamp/10"
          >
            <Eye aria-hidden className="h-3 w-3" />
            Reveal
          </button>
        )}
      </span>
      {caption && !error && <span className="text-caption text-muted">Only you can decrypt this.</span>}
      {error && !revealing && (
        <span role="alert" className="text-caption text-no">
          {error}
        </span>
      )}
    </span>
  )
}
