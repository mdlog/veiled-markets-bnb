import { Check, Copy, ExternalLink } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { addressUrl, txUrl } from '@/lib/explorer'
import { shortAddress } from '@/lib/format'

export function CopyButton({ value, label = 'Copy', className }: { value: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1600)
    return () => clearTimeout(t)
  }, [copied])
  return (
    <button
      type="button"
      aria-label={copied ? 'Copied' : label}
      title={copied ? 'Copied' : label}
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => setCopied(true))
      }}
      className={cn('inline-flex h-6 w-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-white/[0.05] hover:text-white', className)}
    >
      {copied ? <Check className="h-3.5 w-3.5 text-yes-400" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  )
}

/** An address (or a transaction hash), shortened, with a link to the explorer and a copy button. */
export function Address({ value, kind = 'address', copy = true, className }: { value: string; kind?: 'address' | 'tx'; copy?: boolean; className?: string }) {
  const href = kind === 'tx' ? txUrl(api.explorer, value) : addressUrl(api.explorer, value)
  return (
    <span className={cn('inline-flex items-center gap-1', className)}>
      {api.explorer ? (
        <a href={href} target="_blank" rel="noopener noreferrer" title={value} className="cipher inline-flex items-center gap-1 text-day hover:underline">
          {shortAddress(value)}
          <ExternalLink aria-hidden className="h-3 w-3 opacity-70" />
        </a>
      ) : (
        <span title={value} className="cipher text-day">
          {shortAddress(value)}
        </span>
      )}
      {copy && <CopyButton value={value} label={kind === 'tx' ? 'Copy transaction hash' : 'Copy address'} />}
    </span>
  )
}
