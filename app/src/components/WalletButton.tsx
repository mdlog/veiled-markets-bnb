// The header's wallet control. While no wallet is connected: Connect, which asks which wallet where there is a
// choice (a browser wallet, or a burner wallet kept in this browser). Then the address, with a menu: which kind of
// wallet it is, the balances, test gas when it has none, the network switch when it is on the wrong one.
// The address is shown as it is: on this chain every order names the wallet that sent it.
import { motion } from 'framer-motion'
import { AlertTriangle, ChevronDown, Download, ExternalLink, Flame, Fuel, KeyRound, Loader2, LogOut, Trash2, Wallet as WalletIcon } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api, LOW_GAS, type Wallet } from '@/lib/api'
import { cn } from '@/lib/cn'
import { addressUrl } from '@/lib/explorer'
import { formatBnb, formatUsdc, shortAddress } from '@/lib/format'
import { resetReveals } from '@/lib/reveal'
import { useAction } from '@/lib/useAction'
import { hasWalletChoice, setWalletChooser, useWalletChooser } from '@/lib/wallet-ui'
import { AccountAvatar } from './AccountAvatar'
import { ExportKeyDialog, ForgetKeyDialog } from './BurnerKeyDialogs'
import { SealedValue } from './SealedValue'
import { CopyButton } from './ui/Address'

const PANEL_STYLE = {
  background: 'linear-gradient(135deg, rgb(var(--panel-hi) / var(--menu-alpha-a)) 0%, rgb(var(--panel) / var(--menu-alpha-b)) 100%)',
  border: '1px solid rgb(var(--ov) / calc(0.06 * var(--ov-gain)))',
  backdropFilter: 'blur(20px)',
} as const

function Panel({ children, label }: { children: ReactNode; label: string }) {
  return (
    <motion.div
      role="menu"
      aria-label={label}
      initial={{ opacity: 0, y: 8, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', duration: 0.3, bounce: 0 }}
      className="absolute right-0 top-full z-50 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-2xl p-1.5 shadow-elevated-lg"
      style={PANEL_STYLE}
    >
      {children}
    </motion.div>
  )
}

/** Closes a panel on a press outside it and on Escape. */
function useDismiss(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('[data-wallet-menu]')) close()
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, close])
}

const closeChooser = () => setWalletChooser(false)

/** The two ways to connect, for an implementation that has both. */
function Chooser({ wallet }: { wallet: Wallet }) {
  const option = 'flex w-full items-start gap-3 rounded-xl px-3 py-3 text-left transition-colors hover:bg-white/[0.05]'
  return (
    <Panel label="Connect a wallet">
      <p className="px-3 pb-1 pt-2.5 text-[10px] font-semibold uppercase tracking-wider text-muted">Connect a wallet · {api.chainName}</p>
      {wallet.hasBrowserWallet && (
        <button
          type="button"
          role="menuitem"
          className={option}
          data-testid="connect-browser"
          onClick={() => {
            closeChooser()
            wallet.connectBrowser?.()
          }}
        >
          <WalletIcon aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-brand-400" />
          <span>
            <span className="block text-sm font-semibold text-white">Browser wallet</span>
            <span className="mt-0.5 block text-xs leading-relaxed text-text">The wallet extension of this browser, such as MetaMask or Rabby. It signs in its own window.</span>
          </span>
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        className={option}
        data-testid="connect-burner"
        onClick={() => {
          closeChooser()
          wallet.connectBurner?.()
        }}
      >
        <Flame aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-lamp" />
        <span>
          <span className="block text-sm font-semibold text-white">Burner wallet</span>
          <span className="mt-0.5 block text-xs leading-relaxed text-text">A new wallet made for trying the app. It signs at once, with nothing to install.</span>
          <span className="mt-1.5 block text-xs font-medium leading-relaxed text-warn">Testnet only: the key is kept in this browser</span>
        </span>
      </button>
    </Panel>
  )
}

/** Sends the wallet a little gas from the faucet. Shown only where there is a faucet and the wallet is short of gas. */
export function GasButton({ wallet, className }: { wallet: Wallet; className?: string }) {
  const gas = useAction()
  if (!wallet.requestGas) return null
  return (
    <div className={className}>
      <button
        type="button"
        disabled={gas.busy}
        onClick={() => void gas.run(() => wallet.requestGas!())}
        className="inline-flex items-center gap-1.5 rounded-lg border border-lamp/40 px-3 py-1.5 text-xs font-semibold text-lamp transition-colors hover:bg-lamp/10 disabled:cursor-wait disabled:opacity-70"
        data-testid="get-test-gas"
      >
        {gas.busy ? <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" /> : <Fuel aria-hidden className="h-3.5 w-3.5" />}
        {gas.busy ? 'Asking the faucet…' : 'Get test gas'}
      </button>
      {gas.state.status === 'error' && (
        <p role="alert" className="mt-1.5 text-xs leading-relaxed text-no">
          {gas.state.error}
        </p>
      )}
    </div>
  )
}

const ENCRYPTION: Record<NonNullable<Wallet['encryption']>, string> = {
  warming: 'Encryption keys loading…',
  ready: 'Encryption ready',
  failed: 'Encryption keys load with your first order',
}

export function WalletButton({ className }: { className?: string }) {
  const wallet = api.useWallet()
  const balances = api.useBalances()
  const [open, setOpen] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [keyDialog, setKeyDialog] = useState<'export' | 'forget' | null>(null)
  const choosing = useWalletChooser()
  const choice = hasWalletChoice(wallet)

  useEffect(() => {
    if (wallet.connected) {
      setConnecting(false)
      closeChooser()
    } else setOpen(false)
  }, [wallet.connected])

  // A wallet that is asked and says no leaves nothing behind: the button goes back to rest by itself.
  useEffect(() => {
    if (!connecting) return
    const t = setTimeout(() => setConnecting(false), 8000)
    return () => clearTimeout(t)
  }, [connecting])

  const closeMenu = useCallback(() => setOpen(false), [])
  useDismiss(open, closeMenu)
  useDismiss(choosing, closeChooser)

  if (!wallet.connected || !wallet.address) {
    return (
      <div className={cn('relative', className)} data-wallet-menu>
        <button
          type="button"
          onClick={() => {
            if (choice) return setWalletChooser(!choosing)
            setConnecting(true)
            wallet.connect()
          }}
          disabled={connecting}
          aria-expanded={choice ? choosing : undefined}
          aria-haspopup={choice ? 'menu' : undefined}
          className="btn-primary flex items-center gap-2 !px-4 !py-2 text-sm disabled:opacity-70"
          data-testid="connect-wallet"
        >
          <WalletIcon className="h-4 w-4" />
          {connecting ? 'Connecting…' : 'Connect wallet'}
        </button>
        {choice && choosing && <Chooser wallet={wallet} />}
      </div>
    )
  }

  const data = balances.data
  const lowGas = !!data && data.bnb < LOW_GAS
  const local = /local/i.test(api.chainName)
  const kindLabel = wallet.kind === 'burner' ? 'Burner wallet' : wallet.kind === 'browser' ? (wallet.name && wallet.name !== 'Browser wallet' ? `Browser wallet · ${wallet.name}` : 'Browser wallet') : undefined
  const item = 'flex items-center gap-3 rounded-xl px-3 py-2.5 text-xs text-text transition-colors hover:bg-white/[0.04] hover:text-white'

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
            <span className={cn('hidden text-xs tabular-nums sm:block', lowGas ? 'text-warn' : 'text-muted')}>{formatBnb(data.bnb)} BNB</span>
          </>
        )}
        <ChevronDown className={cn('h-3.5 w-3.5 text-faint transition-transform duration-200', open && 'rotate-180')} />
      </button>

      {open && (
        <Panel label="Your wallet">
          <div className="border-b border-white/[0.04] p-3">
            <div className="mb-1.5 flex items-center justify-between">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">Your wallet · public</p>
              <span className="rounded-md bg-brand-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-brand-400">{local ? 'Local node' : 'Testnet'}</span>
            </div>
            <div className="flex items-center gap-2.5">
              <AccountAvatar address={wallet.address} size={30} />
              <span className="cipher flex-1 truncate text-xs text-text">{wallet.address}</span>
              <CopyButton value={wallet.address} label="Copy address" />
            </div>
            {kindLabel && (
              <p className="mt-2.5 flex items-start gap-2 text-xs leading-relaxed text-text" data-testid="wallet-kind">
                {wallet.kind === 'burner' ? <Flame aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-lamp" /> : <WalletIcon aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-400" />}
                <span>
                  <span className="font-semibold text-white">{kindLabel}</span>
                  {wallet.kind === 'burner' && <span className="text-muted"> · Testnet only: the key is kept in this browser</span>}
                </span>
              </p>
            )}
            {wallet.encryption && (
              <p className="mt-1.5 flex items-center gap-2 text-xs text-muted" data-testid="encryption-state" data-state={wallet.encryption}>
                {wallet.encryption === 'warming' ? <Loader2 aria-hidden className="h-3.5 w-3.5 shrink-0 animate-spin text-lamp" /> : <KeyRound aria-hidden className={cn('h-3.5 w-3.5 shrink-0', wallet.encryption === 'ready' ? 'text-yes-400' : 'text-muted')} />}
                {ENCRYPTION[wallet.encryption]}
              </p>
            )}
          </div>

          {!wallet.rightChain && (
            <div className="m-1.5 rounded-xl border border-warn/30 bg-warn/[0.06] p-3" data-testid="wallet-wrong-network">
              <p className="flex items-start gap-2 text-xs leading-relaxed text-surface-100">
                <AlertTriangle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" />
                <span>
                  This wallet is on another network. The app runs on <strong className="font-semibold">{api.chainName}</strong>.
                </span>
              </p>
              <button type="button" onClick={() => wallet.switchChain()} className="mt-2.5 rounded-lg border border-warn/50 px-3 py-1.5 text-xs font-semibold text-warn transition-colors hover:bg-warn/10" data-testid="switch-network">
                Switch network
              </button>
            </div>
          )}

          <div
            className="m-1.5 rounded-xl p-3"
            style={{ background: 'linear-gradient(135deg, rgba(201, 168, 76, 0.04), rgba(0, 220, 130, 0.02))', border: '1px solid rgba(201, 168, 76, 0.08)' }}
          >
            <dl className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-xs text-muted">BNB (gas)</dt>
                <dd className={cn('text-sm font-medium tabular-nums', lowGas ? 'text-warn' : 'text-surface-100')} data-testid="wallet-bnb">
                  {data ? formatBnb(data.bnb) : '—'}
                </dd>
              </div>
              {/* no token contracts on this network yet: there is no balance to read, so none is shown */}
              {!api.unavailable && (
                <>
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
                </>
              )}
            </dl>
            {lowGas && wallet.rightChain && (
              <div className="mt-3 border-t border-white/[0.04] pt-3" data-testid="low-gas">
                <p className="text-xs leading-relaxed text-text">
                  {wallet.requestGas ? 'This wallet has too little BNB to pay for a transaction.' : 'This wallet has too little BNB to pay for a transaction. Test BNB comes from the BNB Chain testnet faucet.'}
                </p>
                <GasButton wallet={wallet} className="mt-2" />
              </div>
            )}
          </div>

          <div className="mt-0.5 border-t border-white/[0.04] p-1">
            {!api.unavailable && (
              <Link to="/portfolio" onClick={() => setOpen(false)} role="menuitem" className={item}>
                <WalletIcon className="h-4 w-4" />
                Portfolio: shield, unshield, positions
              </Link>
            )}
            {api.explorer && (
              <a href={addressUrl(api.explorer, wallet.address)} target="_blank" rel="noopener noreferrer" role="menuitem" className={item}>
                <ExternalLink className="h-4 w-4" />
                View on the explorer
              </a>
            )}
            {/* a burner wallet's key is kept in this browser: its owner can copy it out, or delete it */}
            {wallet.exportKey && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false)
                  setKeyDialog('export')
                }}
                className={cn(item, 'w-full')}
                data-testid="export-key"
              >
                <Download className="h-4 w-4" />
                Export this wallet’s key
              </button>
            )}
            {wallet.forgetKey && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false)
                  setKeyDialog('forget')
                }}
                className={cn(item, 'w-full')}
                data-testid="delete-key"
              >
                <Trash2 className="h-4 w-4" />
                Delete this wallet from this browser
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false)
                resetReveals()
                wallet.disconnect()
              }}
              className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-xs text-no-400 transition-colors hover:bg-no-500/10"
              data-testid="disconnect"
            >
              <LogOut className="h-4 w-4" />
              Disconnect
            </button>
          </div>
        </Panel>
      )}
      <ExportKeyDialog wallet={wallet} open={keyDialog === 'export'} onOpenChange={(o) => !o && setKeyDialog(null)} />
      <ForgetKeyDialog wallet={wallet} open={keyDialog === 'forget'} onOpenChange={(o) => !o && setKeyDialog(null)} />
    </div>
  )
}
