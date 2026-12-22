import { Link, useLocation } from 'react-router-dom'
import { cn } from '@/lib/cn'
import { isNavActive, NAV_ITEMS } from '@/lib/nav'

/** The bottom bar on phones. */
export function MobileNav() {
  const location = useLocation()
  return (
    <nav aria-label="Main, bottom bar" className="fixed bottom-0 left-0 right-0 z-40 border-t border-white/[0.04] bg-surface-950/90 backdrop-blur-xl md:hidden">
      <div className="flex h-14 items-center justify-around">
        {NAV_ITEMS.map((item) => {
          const active = isNavActive(item.href, location.pathname)
          return (
            <Link
              key={item.href}
              to={item.href}
              aria-current={active ? 'page' : undefined}
              className={cn('flex flex-col items-center gap-0.5 rounded-lg px-3 py-1.5 transition-all duration-200', active ? 'text-brand-400' : 'text-muted hover:text-text')}
            >
              <item.icon className="h-5 w-5" />
              <span className="text-[10px] font-medium">{item.name}</span>
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
