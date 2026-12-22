import { ActionError } from '@/lib/api'

/** What to show for a failed action. Only an ActionError's message is written for users. */
export function errorMessage(e: unknown): string {
  if (e instanceof ActionError) return e.message
  if (import.meta.env.DEV) console.error(e)
  return 'Something went wrong. Nothing was changed. Please try again.'
}
