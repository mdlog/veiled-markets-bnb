// A dialog that asks for one amount and runs one action with it (get test USDC, shield, unshield), showing each step.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { OnStep } from '@/lib/api'
import { formatUnits, parseAmount } from '@/lib/format'
import { useAction } from '@/lib/useAction'
import { ActionProgress } from './ActionButton'
import { Dialog } from './ui/Dialog'
import { Button } from './ui/kit'

export interface AmountDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: ReactNode
  unit: string
  /** What the wallet has of it, if known: enables Max and the check. */
  available?: bigint
  presets?: string[]
  submitLabel: string
  action: (amount: bigint, onStep: OnStep) => Promise<void>
  /** A note under the form: what becomes public, how long it takes. */
  note?: ReactNode
}

export function AmountDialog({ open, onOpenChange, title, description, unit, available, presets = [], submitLabel, action, note }: AmountDialogProps) {
  const [text, setText] = useState('')
  const { state, run, reset, busy } = useAction()
  const amount = parseAmount(text) ?? 0n
  const tooMuch = available !== undefined && amount > available

  useEffect(() => {
    if (open) {
      setText('')
      reset()
    }
  }, [open, reset])

  // Close shortly after it worked, so the result can be read first. The callback is read through a ref: the page
  // behind re-renders as the chain moves, and a new callback must not restart the wait.
  const close = useRef(onOpenChange)
  close.current = onOpenChange
  useEffect(() => {
    if (state.status !== 'done') return
    const t = setTimeout(() => close.current(false), 1100)
    return () => clearTimeout(t)
  }, [state.status])

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)} title={title} description={description}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (amount > 0n && !tooMuch) void run((onStep) => action(amount, onStep))
        }}
      >
        <label htmlFor="amount-dialog-input" className="mb-1.5 flex items-center justify-between text-xs font-medium text-text">
          <span>Amount</span>
          <span className="text-muted">{unit}</span>
        </label>
        <input
          id="amount-dialog-input"
          inputMode="decimal"
          autoComplete="off"
          autoFocus
          placeholder="0.00"
          value={text}
          disabled={busy}
          onChange={(e) => setText(e.target.value.replace(/[^0-9.]/g, ''))}
          className="input-field font-mono text-lg tabular-nums"
          aria-invalid={tooMuch || undefined}
        />
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {presets.map((p) => (
            <button key={p} type="button" disabled={busy} onClick={() => setText(p)} className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1 text-xs font-medium text-text transition-colors hover:border-brand-400/30 hover:text-white">
              {p}
            </button>
          ))}
          {available !== undefined && available > 0n && (
            <button type="button" disabled={busy} onClick={() => setText(formatUnits(available, 6).replace(/,/g, '').replace(/\.?0+$/, ''))} className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1 text-xs font-medium text-text transition-colors hover:border-brand-400/30 hover:text-white">
              Max
            </button>
          )}
          {available !== undefined && <span className="ml-auto text-xs tabular-nums text-muted">You have {formatUnits(available)}</span>}
        </div>
        {tooMuch && (
          <p role="alert" className="mt-2 text-xs text-no">
            That is more than you have.
          </p>
        )}
        {note && <div className="mt-3 text-xs leading-relaxed text-muted">{note}</div>}
        <Button type="submit" variant="primary" size="lg" className="mt-5 w-full" busy={busy} disabled={amount === 0n || tooMuch || state.status === 'done'}>
          {submitLabel}
        </Button>
        <ActionProgress state={state} className="mt-3" />
      </form>
    </Dialog>
  )
}
