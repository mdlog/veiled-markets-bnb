import { Compass } from 'lucide-react'
import { Link } from 'react-router-dom'
import { AppShell } from '@/components/AppShell'
import { EmptyState } from '@/components/EmptyState'
import { usePageTitle } from '@/lib/usePageTitle'

export default function NotFound() {
  usePageTitle('Page not found')
  return (
    <AppShell>
      <div className="mx-auto max-w-xl py-10">
        <EmptyState
          as="h1"
          icon={<Compass className="h-7 w-7 text-brand-400" />}
          title="This page does not exist"
          subtitle="The link may be old, or mistyped. Nothing you hold is affected."
          action={
            <>
              <Link to="/markets" className="btn-primary text-sm">
                Browse markets
              </Link>
              <Link to="/" className="btn-secondary text-sm">
                Home
              </Link>
            </>
          }
        />
      </div>
    </AppShell>
  )
}
