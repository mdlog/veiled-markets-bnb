import { QueryClient } from '@tanstack/react-query'

/** The app's one query client. An Api implementation that reads with TanStack Query uses this one. */
export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 4_000, refetchOnWindowFocus: false, retry: 1 } },
})
