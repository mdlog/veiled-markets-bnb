// Revealing sealed values, shared by every place that shows one. A value is revealed by asking the API to decrypt its
// handle; the API keeps what was revealed for the session (api.useRevealed). This module adds what the screen needs
// around that: which handles are being decrypted right now, which failed, and which values the user asked to keep
// readable.
//
// Keeping readable matters because every change to an encrypted value gives it a new handle: a balance revealed
// before an order would be sealed again after it. A value the user has revealed once is therefore decrypted again
// when its handle changes (no new signature: the permit signed for the first reveal still holds), until they hide it.
import { useSyncExternalStore } from 'react'
import { api, NO_HANDLE, type Handle, type Sealed } from '@/lib/api'
import { errorMessage } from '@/lib/errors'

export type SealedContract = 'markets' | 'token' | 'court'

const busy = new Set<Handle>()
const failed = new Map<Handle, string>()
const kept = new Set<string>()
let version = 0
const listeners = new Set<() => void>()

const emit = () => {
  version++
  listeners.forEach((l) => l())
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Decrypts handles (one wallet signature the first time in a session). Throws what the API throws. */
export async function revealHandles(handles: Handle[], contract: SealedContract): Promise<Record<Handle, bigint>> {
  const wanted = [...new Set(handles)].filter((h) => h !== NO_HANDLE && !busy.has(h))
  if (wanted.length === 0) return {}
  wanted.forEach((h) => {
    busy.add(h)
    failed.delete(h)
  })
  emit()
  try {
    return await api.reveal(wanted, contract)
  } catch (e) {
    const message = errorMessage(e)
    wanted.forEach((h) => failed.set(h, message))
    throw e
  } finally {
    wanted.forEach((h) => busy.delete(h))
    emit()
  }
}

/** Whether a handle is being decrypted right now, and the last failure if there was one. */
export function useRevealState(handle: Handle): { busy: boolean; error: string | undefined } {
  useSyncExternalStore(subscribe, () => version, () => version)
  return { busy: busy.has(handle), error: failed.get(handle) }
}

/**
 * The number behind a sealed value if the screen may use it: 0 for an empty handle, the revealed value once it has
 * been revealed, undefined while it is sealed (or while there is no value to speak of yet).
 */
export function useSealedNumber(sealed: Sealed | undefined): bigint | undefined {
  const cached = api.useRevealed(sealed?.handle ?? NO_HANDLE)
  if (!sealed) return undefined
  if (sealed.handle === NO_HANDLE) return 0n
  return cached ?? sealed.value
}

/** Names of values (`slot`s, e.g. "cusdc" or "m2:yes") the user asked to keep readable. */
export const keepReadable = (slot: string) => {
  kept.add(slot)
}
export const stopKeeping = (slot: string) => {
  kept.delete(slot)
}
export const isKept = (slot: string) => kept.has(slot)

/** Forgets everything: on disconnect, and between tests. */
export function resetReveals() {
  busy.clear()
  failed.clear()
  kept.clear()
  emit()
}
