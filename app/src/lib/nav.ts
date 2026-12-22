import { BookOpen, LayoutDashboard, PlusCircle, ShieldCheck, Wallet } from 'lucide-react'

/** The app's pages, in menu order. */
export const NAV_ITEMS = [
  { name: 'Markets', href: '/markets', icon: LayoutDashboard },
  { name: 'Portfolio', href: '/portfolio', icon: Wallet },
  { name: 'Create', href: '/create', icon: PlusCircle },
  { name: 'Verify', href: '/verify', icon: ShieldCheck },
  { name: 'Docs', href: '/docs', icon: BookOpen },
] as const

/** Whether the menu entry that opens `href` is the lit one on `pathname`. A market's page lights Markets. */
export const isNavActive = (href: string, pathname: string): boolean =>
  pathname === href || (href === '/markets' && pathname.startsWith('/market/'))

/** The public source repository, when the build names one (VITE_REPO_URL). */
export const REPO_URL: string | undefined = import.meta.env.VITE_REPO_URL || undefined

/** React Router 7's behaviour, opted into now: state updates in transitions, and the new relative paths in splat routes. */
export const ROUTER_FUTURE = { v7_startTransition: true, v7_relativeSplatPath: true } as const
