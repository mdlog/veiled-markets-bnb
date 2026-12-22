// A button that runs one chain action and tells the user where it is: confirm in the wallet, waiting for the chain,
// waiting for decryption, done; or what went wrong, in words.
import { Check } from 'lucide-react'
import { useEffect, type ReactNode } from 'react'
import type { OnStep } from '@/lib/api'
import { cn } from '@/lib/cn'
import { STEP_LABEL, useAction, type ActionState } from '@/lib/useAction'
import { Button, type ButtonProps } from './ui/kit'

/** One line of progress for a running action. */
export function ActionProgress({ state, className }: { state: ActionState; className?: string }) {
  if (state.status === 'idle') return null
  if (state.status === 'error') {
    return (
      <p role="alert" className={cn('text-xs leading-relaxed text-no', className)}>
        {state.error}
      </p>
    )
  }
  if (state.status === 'done') {
    return (
      <p role="status" className={cn('inline-flex items-center gap-1.5 text-xs font-medium text-yes', className)}>
        <Check aria-hidden className="h-3.5 w-3.5" />
        Done
      </p>
    )
  }
  return (
    <p role="status" className={cn('text-xs leading-relaxed text-text', className)}>
      <span className="font-semibold text-lamp">{state.step ? STEP_LABEL[state.step] : 'Starting'}</span>
      {state.detail && <span className="text-muted"> · {state.detail}</span>}
    </p>
  )
}

interface ActionButtonProps<T> extends Omit<ButtonProps, 'onClick' | 'busy'> {
  action: (onStep: OnStep) => Promise<T>
  onDone?: (result: T) => void
  /** What the button says once the action is done; it then stays disabled. Without it the button can be used again. */
  doneLabel?: ReactNode
  /** Where the progress line goes: under the button (default) or not at all. */
  progress?: 'below' | 'none'
  wrapperClassName?: string
}

export function ActionButton<T>({ action, onDone, doneLabel, progress = 'below', wrapperClassName, children, disabled, ...rest }: ActionButtonProps<T>) {
  const { state, run, reset, busy } = useAction()
  const finished = state.status === 'done'

  // Without a done label the button returns to rest shortly after it finishes.
  useEffect(() => {
    if (!finished || doneLabel) return
    const t = setTimeout(reset, 2400)
    return () => clearTimeout(t)
  }, [finished, doneLabel, reset])

  return (
    <span className={cn('inline-flex flex-col gap-1.5', wrapperClassName)}>
      <Button
        {...rest}
        busy={busy}
        disabled={disabled || (finished && !!doneLabel)}
        onClick={() => {
          void run(action).then((out) => {
            if (out.ok) onDone?.(out.value)
          })
        }}
      >
        {finished && doneLabel ? doneLabel : children}
      </Button>
      {progress === 'below' && <ActionProgress state={state} />}
    </span>
  )
}
