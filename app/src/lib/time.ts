import { useSyncExternalStore } from 'react'

// One interval shared by every countdown on the page.
let nowMs = Date.now()
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | null = null

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (!timer) {
    nowMs = Date.now()
    timer = setInterval(() => {
      nowMs = Date.now()
      listeners.forEach((l) => l())
    }, 1000)
  }
  return () => {
    listeners.delete(listener)
    if (timer && listeners.size === 0) {
      clearInterval(timer)
      timer = null
    }
  }
}

/** The current time in unix seconds, updated once a second. */
export function useNow(): number {
  const ms = useSyncExternalStore(subscribe, () => nowMs, () => nowMs)
  return Math.floor(ms / 1000)
}

export const nowSeconds = () => Math.floor(Date.now() / 1000)
