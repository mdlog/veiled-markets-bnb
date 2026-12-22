// The header's wallet chooser, so that every "Connect wallet" button on a page opens the same thing. Where there is
// one way to connect (the in-memory demo) the buttons connect at once and the chooser is never shown.
import { useSyncExternalStore } from 'react'
import type { Wallet } from '@/lib/api'

let open = false
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function setWalletChooser(next: boolean) {
  if (open === next) return
  open = next
  listeners.forEach((l) => l())
}

export const useWalletChooser = (): boolean => useSyncExternalStore(subscribe, () => open, () => false)

/** Whether this wallet offers a choice: a browser wallet, or a burner wallet kept in this browser. */
export const hasWalletChoice = (wallet: Wallet): boolean => !!wallet.connectBurner

/** What a "Connect wallet" button does: asks which wallet where there is a choice, connects where there is not. */
export function connectWallet(wallet: Wallet) {
  if (hasWalletChoice(wallet)) setWalletChooser(true)
  else wallet.connect()
}
