// A burner wallet's private key lives in this browser's storage and nowhere else. These two dialogs let its owner copy
// it somewhere else, or delete it from this browser. Both say plainly what the key is and what losing it means.
import { AlertTriangle, Eye, EyeOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { demo, type Wallet } from '@/lib/api'
import { resetReveals } from '@/lib/reveal'
import { CopyButton } from './ui/Address'
import { Dialog } from './ui/Dialog'
import { Button, DemoTag } from './ui/kit'

const STORAGE_KEY = 'veiled-bnb.burner-key'

const DemoNote = () =>
  demo ? (
    <p className="mb-3 flex items-start gap-2 text-xs leading-relaxed text-text">
      <DemoTag className="shrink-0">Demo</DemoTag>
      <span>This is the in-browser demo: the wallet is made up, and so is its key. On a real network these dialogs handle the key of your burner wallet.</span>
    </p>
  ) : null

export function ExportKeyDialog({ wallet, open, onOpenChange }: { wallet: Wallet; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!open) setShown(false)
  }, [open])
  const key = open ? wallet.exportKey?.() : undefined
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Export this wallet’s key" description="The private key of your burner wallet, to keep a copy or to import it into another wallet.">
      <DemoNote />
      <div className="rounded-xl border border-warn/40 bg-warn/[0.06] p-3.5" role="alert">
        <p className="flex items-start gap-2 text-sm font-semibold text-white">
          <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
          Whoever has this key has the wallet
        </p>
        <p className="mt-1.5 text-xs leading-relaxed text-text">
          With it, anyone can move everything this wallet holds and decrypt everything it can: its cUSDC balance, its shares, its ballots and its forecasts. Do not paste it into
          a website or a chat. This key is for a test network: never send real funds to this wallet.
        </p>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-muted">
        The key is kept in this browser’s storage, under <span className="cipher">{STORAGE_KEY}</span>, and nowhere else. Clearing the browser’s site data deletes it.
      </p>
      {!key ? (
        <p className="mt-3 text-sm text-text">This wallet has no key in this browser.</p>
      ) : (
        <div className="mt-3 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="label-mono text-muted">Private key</p>
            <div className="flex items-center gap-1.5">
              <Button variant="lamp" size="xs" onClick={() => setShown((v) => !v)} data-testid="toggle-key">
                {shown ? <EyeOff aria-hidden className="h-3 w-3" /> : <Eye aria-hidden className="h-3 w-3" />}
                {shown ? 'Hide' : 'Show'}
              </Button>
              {shown && <CopyButton value={key} label="Copy the private key" />}
            </div>
          </div>
          <p className="cipher mt-2 break-all text-xs text-surface-100" data-testid="burner-key" data-shown={shown}>
            {shown ? key : '•'.repeat(66)}
          </p>
        </div>
      )}
      <Button variant="secondary" size="md" className="mt-5 w-full" onClick={() => onOpenChange(false)}>
        Done
      </Button>
    </Dialog>
  )
}

export function ForgetKeyDialog({ wallet, open, onOpenChange }: { wallet: Wallet; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [sure, setSure] = useState(false)
  useEffect(() => {
    if (!open) setSure(false)
  }, [open])
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Delete this wallet from this browser" description="Removes the burner wallet’s private key from this browser’s storage and disconnects.">
      <DemoNote />
      <div className="rounded-xl border border-no/40 bg-no/[0.06] p-3.5" role="alert">
        <p className="flex items-start gap-2 text-sm font-semibold text-white">
          <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-no" />
          This cannot be undone
        </p>
        <p className="mt-1.5 text-xs leading-relaxed text-text">
          The key exists only in this browser. Once it is deleted, nobody can sign for this wallet again, unless you exported the key first. Everything the wallet holds stays
          on chain and out of reach: its test BNB, USDC and cUSDC, its shares, its court bonds and claims, its forecasts and their payouts. Nothing here can recover it.
        </p>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-muted">The next time you choose “Burner wallet”, a new wallet with a new address is made.</p>
      <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-sm text-surface-100">
        <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} className="mt-0.5 h-4 w-4 accent-no" data-testid="forget-confirm" />
        <span>I have exported the key, or I do not need this wallet any more.</span>
      </label>
      <div className="mt-5 flex flex-wrap gap-2">
        <Button variant="secondary" size="md" className="flex-1" onClick={() => onOpenChange(false)}>
          Keep the wallet
        </Button>
        <Button
          variant="danger"
          size="md"
          className="flex-1"
          disabled={!sure}
          onClick={() => {
            resetReveals()
            wallet.forgetKey?.()
            onOpenChange(false)
          }}
          data-testid="forget-key"
        >
          Delete the key
        </Button>
      </div>
    </Dialog>
  )
}
