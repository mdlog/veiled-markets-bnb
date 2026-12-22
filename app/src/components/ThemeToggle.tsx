import { Moon, Sun } from 'lucide-react'
import { cn } from '@/lib/cn'
import { toggleTheme, useTheme } from '@/lib/theme'

/**
 * Switches between the light theme (the default) and the dark one; the choice is kept in this browser. The icon shows
 * the theme a click goes to, and the label says it.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const theme = useTheme()
  const label = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'
  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={label}
      title={label}
      data-testid="theme-toggle"
      className={cn(
        'rounded-xl p-2.5 text-muted transition-all duration-200 hover:bg-white/[0.04] hover:text-white',
        'focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-400',
        className,
      )}
    >
      {theme === 'dark' ? <Sun className="h-[18px] w-[18px]" /> : <Moon className="h-[18px] w-[18px]" />}
    </button>
  )
}
