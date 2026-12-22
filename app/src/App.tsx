import { lazy, Suspense, useEffect } from 'react'
import { Route, Routes, useLocation } from 'react-router-dom'
import { AppShell } from '@/components/AppShell'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import Landing from '@/pages/Landing'

// The landing page is in the first chunk; each app page loads when it is first opened.
const Markets = lazy(() => import('@/pages/Markets'))
const MarketDetail = lazy(() => import('@/pages/MarketDetail'))
const Portfolio = lazy(() => import('@/pages/Portfolio'))
const CreateMarket = lazy(() => import('@/pages/CreateMarket'))
const Verify = lazy(() => import('@/pages/Verify'))
const Governance = lazy(() => import('@/pages/Governance'))
const Docs = lazy(() => import('@/pages/Docs'))
const NotFound = lazy(() => import('@/pages/NotFound'))

/** A new page starts at its top; a link to a section (/docs#blur) goes to that section. */
function ScrollToTop() {
  const { pathname, hash } = useLocation()
  useEffect(() => {
    if (hash) {
      const id = decodeURIComponent(hash.slice(1))
      // The page may still be loading its chunk: look for the section on the next frames.
      let tries = 0
      let raf = 0
      const seek = () => {
        const el = document.getElementById(id)
        if (el) el.scrollIntoView()
        else if (tries++ < 40) raf = requestAnimationFrame(seek)
      }
      seek()
      return () => cancelAnimationFrame(raf)
    }
    window.scrollTo(0, 0)
  }, [pathname, hash])
  return null
}

function PageLoading() {
  return (
    <AppShell>
      <div className="space-y-4" aria-busy="true" aria-label="Loading the page">
        <div className="skeleton h-4 w-24" />
        <div className="skeleton h-10 w-2/3 max-w-xl" />
        <div className="skeleton h-64 w-full" />
      </div>
    </AppShell>
  )
}

export default function App() {
  const { pathname } = useLocation()
  return (
    <ErrorBoundary resetKey={pathname}>
      <ScrollToTop />
      <Suspense fallback={<PageLoading />}>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/markets" element={<Markets />} />
          <Route path="/market/:id" element={<MarketDetail />} />
          <Route path="/portfolio" element={<Portfolio />} />
          <Route path="/create" element={<CreateMarket />} />
          <Route path="/verify" element={<Verify />} />
          <Route path="/governance" element={<Governance />} />
          <Route path="/docs" element={<Docs />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
    </ErrorBoundary>
  )
}
