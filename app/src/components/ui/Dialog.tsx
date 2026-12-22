import * as RadixDialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

/** A modal: a sheet from the bottom on phones, a centred card from sm up. */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  className,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm data-[state=open]:animate-fade-in" />
        <RadixDialog.Content
          className={cn(
            'fixed inset-x-0 bottom-0 z-[61] max-h-[92vh] overflow-y-auto rounded-t-2xl border border-line-strong bg-panel p-6 shadow-dialog',
            'sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-[min(30rem,calc(100vw-2rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl',
            'data-[state=open]:animate-fade-in',
            className,
          )}
        >
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <RadixDialog.Title className="font-display text-2xl text-white">{title}</RadixDialog.Title>
              {description && <RadixDialog.Description className="mt-1.5 text-sm text-text">{description}</RadixDialog.Description>}
            </div>
            <RadixDialog.Close aria-label="Close" className="rounded-lg p-1.5 text-muted transition-colors hover:bg-white/[0.05] hover:text-white">
              <X className="h-4 w-4" />
            </RadixDialog.Close>
          </div>
          {children}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}
