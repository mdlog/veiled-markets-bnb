// The header's wallet control: Connect while no wallet is connected; then the address, with a menu of balances.
// The address is shown as it is: on this chain every order names the wallet that sent it.
import { motion } from 'framer-motion'
import { ChevronDown, ExternalLink, LogOut, Wallet as WalletIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { addressUrl } from '@/lib/explorer'
import { formatBnb, formatUsdc, shortAddress } from '@/lib/format'
import { resetReveals } from '@/lib/reveal'
import { AccountAvatar } from './AccountAvatar'
import { SealedValue } from './SealedValue'
import { CopyButton } from './ui/Address'

export function WalletButton({ className }: { className?: string }) {
  const wallet = api.useWallet()
  const balances = api.useBalances()
  const [open, setOpen] = useState(false)
  const [connecting, setConnecting] = useState(false)

  useEffect(() => {
    if (wallet.connected) setConnecting(false)
  }, [wallet.connected])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('[data-wallet-menu]')) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (!wallet.connected || !wallet.address) {
    return (
      <button
        type="button"
        onClick={() => {
          setConnecting(true)
          wallet.connect()
        }}
        disabled={connecting}
        className={cn('btn-primary flex items-center gap-2 !px-4 !py-2 text-sm disabled:opacity-70', className)}
        data-testid="connect-wallet"
      >
        <WalletIcon className="h-4 w-4" />
        {connecting ? 'Connecting…' : 'Connect wallet'}
      </button>
    )
  }

  const data = balances.data
  return (
    <div className={cn('relative', className)} data-wallet-menu>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        className={cn(
          'flex items-center gap-2.5 rounded-xl border bg-white/[0.04] py-2 pl-3 pr-3 transition-all duration-200 sm:pr-4',
          open ? 'border-brand-400/30' : 'border-white/[0.06] hover:bg-white/[0.06]',
        )}
        data-testid="wallet-button"
      >
        <span className="relative flex">
          <AccountAvatar address={wallet.address} size={24} />
          <span className={cn('absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-2 ring-surface-950', wallet.rightChain ? 'bg-yes-400' : 'bg-warn')} />
        </span>
        <span className="cipher text-sm font-medium text-white">{shortAddress(wallet.address, 6, 4)}</span>
        {data && (
          <>
            <span className="hidden h-4 w-px bg-white/[0.06] sm:block" />
            <span className="hidden text-xs tabular-nums text-muted sm:block">{formatBnb(data.bnb)} BNB</span>
          </>
        )}
        <ChevronDown className={cn('h-3.5 w-3.5 text-faint transition-transform duration-200', open && 'rotate-180')} />
      </button>

      {open && (
        <motion.div
          role="menu"
          initial={{ opacity: 0, y: 8, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ type: 'spring', duration: 0.3, bounce: 0 }}
          className="absolute right-0 top-full z-50 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-2xl p-1.5 shadow-elevated-lg"
          style={{
            background: 'linear-gradient(135deg, rgb(var(--panel-hi) / var(--menu-alpha-a)) 0%, rgb(var(--panel) / var(--menu-alpha-b)) 100%)',
            border: '1px solid rgb(var(--ov) / calc(0.06 * var(--ov-gain)))',
            backdropFilter: 'blur(20px)',
          }}
        >
          <div className="border-b border-white/[0.04] p-3">
            <div className="mb-1.5 flex items-center justify-between">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">Your wallet · public</p>
              <span className="rounded-md bg-brand-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-brand-400">Testnet</span>
            </div>
            <div className="flex items-center gap-2.5">
              <AccountAvatar address={wallet.address} size={30} />
              <span className="cipher flex-1 truncate text-xs text-text">{wallet.address}</span>
              <CopyButton value={wallet.address} label="Copy address" />
            </div>
          </div>

          <div
            className="m-1.5 rounded-xl p-3"
            style={{ background: 'linear-gradient(135deg, rgba(201, 168, 76, 0.04), rgba(0, 220, 130, 0.02))', border: '1px solid rgba(201, 168, 76, 0.08)' }}
          >
            <dl className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-xs text-muted">BNB (gas)</dt>
                <dd className="text-sm font-medium tabular-nums text-surface-100">{data ? formatBnb(data.bnb) : '—'}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-xs text-muted">USDC (plain)</dt>
                <dd className="flex items-center gap-1.5 text-sm font-medium tabular-nums text-surface-100">
                  {data ? formatUsdc(data.usdc, { unit: false }) : '—'}
                  <img src="/usdc-logo.svg" alt="" className="h-3.5 w-3.5 rounded-full" />
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 border-t border-white/[0.04] pt-2">
                <dt className="text-xs text-muted">cUSDC (sealed)</dt>
                <dd>{data ? <SealedValue sealed={data.cusdc} contract="token" label="cUSDC balance" size="sm" slot="cusdc" showHandle={false} /> : '—'}</dd>
              </div>
            </dl>
          </div>

          <div className="mt-0.5 border-t border-white/[0.04] p-1">
            <Link to="/portfolio" onClick={() => setOpen(false)} role="menuitem" className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-xs text-text transition-colors hover:bg-white/[0.04] hover:text-white">
              <WalletIcon className="h-4 w-4" />
              Portfolio: shield, unshield, positions
            </Link>
            <a href={addressUrl(api.explorer, wallet.address)} target="_blank" rel="noopener noreferrer" role="menuitem" className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-xs text-text transition-colors hover:bg-white/[0.04] hover:text-white">
              <ExternalLink className="h-4 w-4" />
              View on the explorer
            </a>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false)
                resetReveals()
                wallet.disconnect()
              }}
              className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-xs text-no-400 transition-colors hover:bg-no-500/10"
            >
              <LogOut className="h-4 w-4" />
              Disconnect
            </button>
          </div>
        </motion.div>
      )}
    </div>
  )
}
