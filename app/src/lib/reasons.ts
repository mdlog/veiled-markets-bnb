// The written reasons behind a sealed forecast. When the forecast is sent, only the hash of this text goes on chain;
// the text itself stays in this browser's storage until its sender publishes it after the pot's cutoff, in a
// transaction the chain checks against the hash. Not one character may change in between, so the exact text is what
// is stored, and what a sender should keep a copy of: an item with reasons is paid once they are published, and only
// 30 days after its pot was scored if they never are.
//
// The text is a small JSON document: the note, links, and a random salt, so that a short note cannot be guessed from
// its hash. (The keeper's scripts write the same shape.)
import type { Hex } from '@/lib/api/types'

const PREFIX = 'veiled-bnb.reasons.'

export interface Reasons {
  note: string
  links: string[]
}

/** The text to commit to. Each call gives a new salt, and so a new hash. */
export function packReasons(note: string, links: string[] = []): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  const salt = `0x${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`
  return JSON.stringify({ v: 1, note: note.trim(), links: links.map((l) => l.trim()).filter(Boolean), salt })
}

/** Reads a published text. Anything that is not the JSON shape above is shown as it is. */
export function unpackReasons(text: string): Reasons {
  try {
    const doc = JSON.parse(text) as { note?: unknown; links?: unknown }
    if (doc && typeof doc === 'object' && typeof doc.note === 'string') {
      const links = Array.isArray(doc.links) ? doc.links.filter((l): l is string => typeof l === 'string') : []
      return { note: doc.note, links }
    }
  } catch {
    // not JSON: plain text
  }
  return { note: text, links: [] }
}

/** Links of a note typed one per line or separated by spaces; only http(s) ones are kept. */
export function parseLinks(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((l) => l.trim())
    .filter((l) => /^https?:\/\/\S+$/i.test(l))
}

/** A link is shown as a link only when it is plain http(s). */
export const isSafeLink = (link: string): boolean => /^https?:\/\/[^\s<>"']+$/i.test(link)

const memory = new Map<string, string>()
const storage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** The reasons texts this browser holds, by their hash. */
export const reasonsStore = {
  get(hash: Hex | undefined): string | undefined {
    if (!hash) return undefined
    const key = PREFIX + hash.toLowerCase()
    try {
      return storage()?.getItem(key) ?? memory.get(key)
    } catch {
      return memory.get(key)
    }
  },
  set(hash: Hex, text: string) {
    const key = PREFIX + hash.toLowerCase()
    memory.set(key, text)
    try {
      storage()?.setItem(key, text)
    } catch {
      // private mode: kept for this visit only
    }
  },
}
