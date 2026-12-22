// The connected wallet, outside React: a browser wallet (EIP-1193, found through EIP-6963 or window.ethereum) or a
// burner wallet, a key made and kept in this browser for trying the app on a test network. One store, one session.
import {
  createWalletClient,
  custom,
  getAddress,
  numberToHex,
  type Address,
  type EIP1193Provider,
  type Hex,
  type WalletClient,
} from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import type { ZamaSDK } from '@zama-fhe/sdk'
import { ActionError, LOW_GAS } from '@/lib/api/types'
import { chainConfig, faucetUrl, isLocal, network, publicClient, rpcUrl, transport } from './config'
import type { Session } from './core'
import { createSdk } from './fhe'

export type WalletKind = 'browser' | 'burner'

export interface WalletState {
  address?: Address
  chainId?: number
  kind?: WalletKind
  /** "MetaMask", "Rabby", … or "Burner wallet". */
  name?: string
  /** A browser wallet was found on this page. */
  hasBrowserWallet: boolean
  /** The encryption runtime of the connected wallet: loading since it connected, loaded, or not loadable just now. */
  encryption?: 'warming' | 'ready' | 'failed'
}

const BURNER_KEY = 'veiled-bnb.burner-key'
const LAST_KIND = 'veiled-bnb.wallet'
const chainId = network.chain.id

let state: WalletState = { hasBrowserWallet: false }
const listeners = new Set<() => void>()
let provider: EIP1193Provider | undefined
let providerName = 'Browser wallet'
let session: Session | undefined
let sdk: Promise<ZamaSDK> | undefined

const who = () => `${state.address}:${state.chainId}:${state.kind}`

function set(next: Partial<WalletState>) {
  const before = who()
  state = { ...state, ...next }
  const changed = before !== who()
  if (changed) {
    dropSession()
    state = { ...state, encryption: undefined }
  }
  for (const l of listeners) l()
  if (changed) warm()
}

function dropSession() {
  session = undefined
  const old = sdk
  sdk = undefined
  void old?.then((s) => s.terminate?.()).catch(() => {})
}

export const walletStore = {
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  },
  get: () => state,
}

// ---- finding a browser wallet ------------------------------------------------------------------------------------

interface Announce {
  detail: { info: { name: string; rdns: string }; provider: EIP1193Provider }
}

function adopt(p: EIP1193Provider, name: string) {
  if (provider) return
  provider = p
  providerName = name
  set({ hasBrowserWallet: true })
}

if (typeof window !== 'undefined') {
  window.addEventListener('eip6963:announceProvider', ((e: Event) => {
    const { info, provider: p } = (e as unknown as Announce).detail
    adopt(p, info.name)
  }) as EventListener)
  window.dispatchEvent(new Event('eip6963:requestProvider'))
  const legacy = (window as unknown as { ethereum?: EIP1193Provider }).ethereum
  if (legacy) adopt(legacy, 'Browser wallet')
  // come back as last time, without opening anything
  queueMicrotask(() => void reconnect())
}

async function reconnect() {
  const last = localStorage.getItem(LAST_KIND)
  if (last === 'burner' && localStorage.getItem(BURNER_KEY)) return void connectBurner()
  if (last === 'browser' && provider) {
    const accounts = (await provider.request({ method: 'eth_accounts' }).catch(() => [])) as Address[]
    if (accounts[0]) await attachBrowser(accounts[0])
  }
}

async function attachBrowser(account: Address) {
  const p = provider!
  const id = Number((await p.request({ method: 'eth_chainId' })) as Hex)
  p.removeListener?.('accountsChanged', onAccounts)
  p.removeListener?.('chainChanged', onChain)
  p.on?.('accountsChanged', onAccounts)
  p.on?.('chainChanged', onChain)
  localStorage.setItem(LAST_KIND, 'browser')
  set({ address: getAddress(account), chainId: id, kind: 'browser', name: providerName })
}

function onAccounts(accounts: readonly Address[]) {
  if (state.kind !== 'browser') return
  if (!accounts[0]) return disconnect()
  set({ address: getAddress(accounts[0]) })
}

function onChain(id: string) {
  if (state.kind === 'browser') set({ chainId: Number(id) })
}

// ---- connecting ---------------------------------------------------------------------------------------------------

export async function connectBrowser() {
  if (!provider) throw new ActionError('No browser wallet was found. Install MetaMask, or use a burner wallet to try the app.')
  try {
    const accounts = (await provider.request({ method: 'eth_requestAccounts' })) as Address[]
    if (!accounts[0]) throw new ActionError('The wallet did not share an account.')
    await attachBrowser(accounts[0])
  } catch (e) {
    if (e instanceof ActionError) throw e
    throw new ActionError('The wallet did not connect.', e)
  }
}

/** A key made in this browser and kept in its local storage. For test networks only: anyone with this browser has it. */
export async function connectBurner() {
  let key = localStorage.getItem(BURNER_KEY) as Hex | null
  if (!key) {
    key = generatePrivateKey()
    localStorage.setItem(BURNER_KEY, key)
  }
  const account = privateKeyToAccount(key)
  localStorage.setItem(LAST_KIND, 'burner')
  set({ address: account.address, chainId, kind: 'burner', name: 'Burner wallet' })
  void requestGas().catch(() => {})
}

export function disconnect() {
  localStorage.removeItem(LAST_KIND)
  set({ address: undefined, chainId: undefined, kind: undefined, name: undefined })
}

/** The burner wallet's private key, as this browser keeps it. Undefined when there is none. */
export function burnerKey(): string | undefined {
  try {
    return localStorage.getItem(BURNER_KEY) ?? undefined
  } catch {
    return undefined
  }
}

/** Deletes the burner key from this browser and disconnects. Whatever the wallet holds is lost with it. */
export function forgetBurner() {
  localStorage.removeItem(BURNER_KEY)
  disconnect()
}

export async function switchChain() {
  if (state.kind !== 'browser' || !provider) return
  const hex = numberToHex(chainId)
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] })
  } catch (e) {
    if ((e as { code?: number }).code !== 4902) throw new ActionError('The wallet did not switch network.', e)
    const c = network.chain
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId: hex,
          chainName: network.label,
          nativeCurrency: c.nativeCurrency,
          rpcUrls: [rpcUrl],
          blockExplorerUrls: network.explorer ? [network.explorer] : undefined,
        },
      ],
    })
  }
}

/**
 * Gas for a wallet that has (almost) none: from the keeper's faucet on a test network, from the node itself locally.
 * Resolves true once the gas has arrived, false if the wallet has enough or there is no faucet; throws what the
 * faucet answered if it refused.
 */
export async function requestGas(): Promise<boolean> {
  const address = state.address
  if (!address) return false
  if ((await publicClient.getBalance({ address })) >= LOW_GAS) return false
  if (isLocal) {
    await publicClient.request({ method: 'anvil_setBalance' as never, params: [address, numberToHex(10n ** 19n)] as never })
    return true
  }
  if (!faucetUrl) return false
  let res: Response
  try {
    res = await fetch(faucetUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address }) })
  } catch (e) {
    throw new ActionError('The faucet could not be reached. Try again in a minute, or use the BNB Chain testnet faucet.', e)
  }
  const text = (await res.text().catch(() => '')).slice(0, 200)
  if (!res.ok) throw new ActionError(text || 'The faucet did not answer. Use the BNB Chain testnet faucet.')
  const answer = (() => {
    try {
      return JSON.parse(text) as { sent?: boolean; reason?: string }
    } catch {
      return {}
    }
  })()
  if (answer.sent === false) throw new ActionError(answer.reason || 'The faucet sent nothing.')
  // The faucet pays from a queue: wait for the transfer, so whoever asked can go on as soon as this resolves.
  for (let i = 0; i < 45; i++) {
    await new Promise((r) => setTimeout(r, 1000))
    if (state.address !== address) return false
    if ((await publicClient.getBalance({ address }).catch(() => 0n)) >= LOW_GAS) return true
  }
  throw new ActionError('The faucet took the request, but the test BNB has not arrived yet. Look again in a minute.')
}

export const gasFaucetAvailable = isLocal || !!faucetUrl

// ---- the session actions run with -----------------------------------------------------------------------------------

export function requireSession(): Session {
  const { address, kind } = state
  if (!address || !kind) throw new ActionError('Connect a wallet first.')
  if (state.chainId !== chainId) throw new ActionError(`Switch your wallet to ${network.label} first.`)
  if (session) return session

  let wallet: WalletClient
  let account: Session['account']
  if (kind === 'burner') {
    const local = privateKeyToAccount(localStorage.getItem(BURNER_KEY) as Hex)
    wallet = createWalletClient({ account: local, chain: network.chain, transport })
    account = local
  } else {
    wallet = createWalletClient({ account: address, chain: network.chain, transport: custom(provider!) })
    account = address
  }
  const build = () => {
    const made: Promise<ZamaSDK> = createSdk(network.name, rpcUrl, publicClient, wallet).catch((e) => {
      // a failed load (the network dropped while the runtime was downloading) is tried again by the next caller
      if (sdk === made) sdk = undefined
      throw e
    })
    return made
  }
  session = { address, wallet, account, sdk: () => (sdk ??= build()) }
  return session
}

// ---- warming the encryption runtime -----------------------------------------------------------------------------------

/**
 * Loads the encryption runtime as soon as a wallet is connected, by encrypting one zero that is never sent anywhere:
 * that downloads the network's public key, starts the worker and its WASM, and proves the whole path works. The first
 * encryption takes about 13 seconds on the testnet and the ones after it about 4, so the wait is spent before the
 * first order and not on it. Nothing is signed and nothing goes on chain.
 */
function warm() {
  const { address } = state
  if (!address || state.chainId !== chainId) return
  let mine: Session
  try {
    mine = requireSession()
  } catch {
    return
  }
  state = { ...state, encryption: 'warming' }
  for (const l of listeners) l()
  const settle = (encryption: 'ready' | 'failed') => {
    if (session !== mine) return // the wallet changed while this was loading
    state = { ...state, encryption }
    for (const l of listeners) l()
  }
  void mine
    .sdk()
    .then((zama) =>
      zama.encrypt({
        values: [{ value: 0n, type: 'euint64' }],
        // the proof names a contract; before the contracts are deployed any address does, since it is thrown away
        contractAddress: chainConfig?.addresses.markets ?? address,
        userAddress: address,
      }),
    )
    .then(
      () => settle('ready'),
      (e) => {
        console.warn('The encryption runtime did not load. The first order will try again.', e)
        settle('failed')
      },
    )
}
