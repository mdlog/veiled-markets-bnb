// What this browser remembers about the orders it sent in this visit: the batch each went into, its transaction and
// the amounts the user typed. The chain stores only ciphertexts, so this is the one place the plain numbers exist
// without decrypting. Kept in memory: a reload forgets it, and the order can still be read by revealing it.
import { useSyncExternalStore } from 'react'
import type { Hex } from '@/lib/api'

export interface Receipt {
  marketId: number
  batch: number
  txHash: Hex
  /** Unix seconds when the transaction was confirmed. */
  placedAt: number
  kind: 'buy' | 'sell'
  side: 'yes' | 'no'
  /** USDC for a buy, shares for a sell. */
  amount: bigint
}

let receipts: Receipt[] = []
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function addReceipt(receipt: Receipt) {
  receipts = [...receipts, receipt]
  listeners.forEach((l) => l())
}

export function clearReceipts() {
  receipts = []
  listeners.forEach((l) => l())
}

/** Every order sent in this visit, oldest first. */
export function useReceipts(): Receipt[] {
  return useSyncExternalStore(subscribe, () => receipts, () => receipts)
}

/** The latest order sent to a market in this visit. */
export function useLastReceipt(marketId: number): Receipt | undefined {
  const all = useReceipts()
  for (let i = all.length - 1; i >= 0; i--) if (all[i].marketId === marketId) return all[i]
  return undefined
}
