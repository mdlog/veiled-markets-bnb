import { useSyncExternalStore } from 'react'

// One interval shared by every countdown on the page. The clock is the wall clock plus an offset: zero on a public
// network, the distance to the chain's own clock on a developer's node (whose time a test may have moved), or what the
// in-memory demo was told to skip. Deadlines are judged by the chain's clock, so the screens count down to that one.
let offsetMs = 0
const read = () => Date.now() + offsetMs
let nowMs = read()
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | null = null

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (!timer) {
    nowMs = read()
    timer = setInterval(() => {
      nowMs = read()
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

export const nowSeconds = () => Math.floor(read() / 1000)

/** How far the clock the screens use is ahead of the wall clock, in seconds. */
export const clockOffset = () => Math.round(offsetMs / 1000)

/** Moves the clock the screens use: `seconds` ahead of the wall clock (0: the wall clock itself). */
export function setClockOffset(seconds: number) {
  const next = Math.round(seconds) * 1000
  if (next === offsetMs) return
  offsetMs = next
  nowMs = read()
  listeners.forEach((l) => l())
}
