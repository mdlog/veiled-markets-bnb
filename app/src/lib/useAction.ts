import { useCallback, useRef, useState } from 'react'
import type { OnStep, Step } from '@/lib/api'
import { errorMessage } from '@/lib/errors'

export interface ActionState {
  status: 'idle' | 'running' | 'done' | 'error'
  /** The last step the action reported. */
  step?: Step
  detail?: string
  error?: string
}

/** How an action ended: with its result, or not (the error is in the state). */
export type ActionResult<T> = { ok: true; value: T } | { ok: false }

/** What each step is called on screen. */
export const STEP_LABEL: Record<Step, string> = {
  encrypting: 'Encrypting in your browser',
  wallet: 'Confirm in your wallet',
  pending: 'Waiting for the chain',
  decrypting: 'Waiting for decryption',
  done: 'Done',
}

/** Runs one action at a time and keeps its progress: the step it is on, then done or the error to show. */
export function useAction() {
  const [state, setState] = useState<ActionState>({ status: 'idle' })
  const running = useRef(false)

  const run = useCallback(async <T,>(action: (onStep: OnStep) => Promise<T>): Promise<ActionResult<T>> => {
    if (running.current) return { ok: false }
    running.current = true
    setState({ status: 'running' })
    try {
      const value = await action((step, detail) => setState({ status: step === 'done' ? 'done' : 'running', step, detail }))
      setState({ status: 'done', step: 'done' })
      return { ok: true, value }
    } catch (e) {
      setState((s) => ({ status: 'error', step: s.step, detail: s.detail, error: errorMessage(e) }))
      return { ok: false }
    } finally {
      running.current = false
    }
  }, [])

  const reset = useCallback(() => setState({ status: 'idle' }), [])
  return { state, run, reset, busy: state.status === 'running' }
}
