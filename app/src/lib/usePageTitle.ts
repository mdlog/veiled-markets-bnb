import { useEffect } from 'react'

const SITE = 'Veiled Markets on BNB Chain'

/** Sets the browser tab's title while the page is shown. */
export function usePageTitle(title?: string) {
  useEffect(() => {
    document.title = title ? `${title} | ${SITE}` : `${SITE} | Public prices. Sealed orders.`
  }, [title])
}
