import { Eye } from 'lucide-react'
import { useId } from 'react'
import { cn } from '@/lib/cn'

/** The record's marker: anyone can see this. */
export function EyeGlyph({ className }: { className?: string }) {
  return <Eye aria-hidden className={cn('h-3.5 w-3.5', className)} strokeWidth={1.75} />
}

/** The hand's marker: a disc with one half hatched at -45 degrees. Only you can see this. */
export function VeilGlyph({ className }: { className?: string }) {
  const id = useId()
  return (
    <svg aria-hidden viewBox="0 0 16 16" className={cn('h-3.5 w-3.5', className)}>
      <defs>
        <pattern id={id} width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
          <rect width="1.2" height="3" fill="currentColor" />
        </pattern>
      </defs>
      <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 1.75a6.25 6.25 0 0 1 0 12.5z" fill={`url(#${id})`} />
      <path d="M8 1.75v12.5" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  )
}
