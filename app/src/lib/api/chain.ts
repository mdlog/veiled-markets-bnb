// The Api on a real chain: BNB Smart Chain testnet, or a developer's local node. Reads are polled through one lens
// call per screen; actions are the transactions in lib/chain/core.ts; sealed values are decrypted by the Zama SDK
// after the wallet signs one permit. This file is only the React wiring. index.ts loads it only when VITE_API=chain,
// so viem and the Zama SDK stay out of a mock build.
//
// The hooks read with TanStack Query through the app's client (lib/query.ts, provided by main.tsx), so this module
// needs no Provider of its own.
import { useMemo, useSyncExternalStore } from 'react'
import { useQuery } from '@tanstack/react-query'
import { chainConfig, network, notDeployed, publicClient } from '@/lib/chain/config'
import { createCore, type ChainConfig } from '@/lib/chain/core'
import { toActionError } from '@/lib/chain/errors'
import {
  connectBrowser,
  connectBurner,
  disconnect,
  gasFaucetAvailable,
  requestGas,
  requireSession,
  switchChain,
  walletStore,
} from '@/lib/chain/wallet'
import { queryClient } from '@/lib/query'
import { ActionError, NO_HANDLE } from './types'
import type { Address, Api, Balances, Batch, Feed, Handle, Market, Position, Read, Sealed, Wallet } from './types'

/** Every query of this module starts with this key, so a refresh after an action touches these and nothing else. */
const KEY = 'chain'
const refresh = () => void queryClient.invalidateQueries({ queryKey: [KEY] })

function useRead<T>(key: unknown[], fn: () => Promise<T>, every: number, enabled = true): Read<T> {
  const q = useQuery({
    queryKey: [KEY, ...key],
    queryFn: fn,
    refetchInterval: every,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 1_000,
    retry: 1,
    enabled,
  })
  const error = useMemo(() => (q.error ? toActionError(q.error, 'Reading the chain') : null), [q.error])
  return { data: enabled ? q.data : undefined, isLoading: enabled && q.isLoading, error, refetch: () => void q.refetch() }
}

const useWalletState = () => useSyncExternalStore(walletStore.subscribe, walletStore.get, walletStore.get)

// A wallet that refuses to connect or to switch has said so in its own window; the button that asked stays as it was.
const quiet = (e: unknown) => console.warn(e)

function useWallet(): Wallet {
  const w = useWalletState()
  return useMemo(
    () => ({
      address: w.address,
      connected: !!w.address,
      rightChain: !w.address || w.chainId === network.chain.id,
      connect: () => void (w.hasBrowserWallet ? connectBrowser() : connectBurner()).catch(quiet),
      disconnect,
      switchChain: () => void switchChain().catch(quiet),
      kind: w.kind,
      name: w.name,
      hasBrowserWallet: w.hasBrowserWallet,
      connectBrowser: () => void connectBrowser().catch(quiet),
      connectBurner: () => void connectBurner().catch(quiet),
      requestGas: gasFaucetAvailable ? () => requestGas().then(refresh, (e) => Promise.reject(toActionError(e, 'Asking the faucet'))) : undefined,
      encryption: w.encryption,
    }),
    [w],
  )
}

// A wallet change shows another wallet's numbers: read everything again.
let lastWallet: string | undefined
walletStore.subscribe(() => {
  const who = walletStore.get().address
  if (who === lastWallet) return
  lastWallet = who
  refresh()
})

// ---- deployed: the real thing ---------------------------------------------------------------------------------------

function liveApi(cfg: ChainConfig): Api {
  const core = createCore(cfg, publicClient)

  // values the wallet has decrypted in this visit
  const revealed = new Map<string, bigint>()
  const revealedListeners = new Set<() => void>()
  let revealedFor: string | undefined
  walletStore.subscribe(() => {
    const who = walletStore.get().address
    if (who === revealedFor) return
    revealedFor = who
    revealed.clear()
    for (const l of revealedListeners) l()
  })
  const subscribeRevealed = (l: () => void) => {
    revealedListeners.add(l)
    return () => void revealedListeners.delete(l)
  }

  /** Runs an action with the connected wallet, then refreshes what is on screen. */
  async function act<T>(run: (s: ReturnType<typeof requireSession>) => Promise<T>): Promise<T> {
    try {
      return await run(requireSession())
    } finally {
      refresh()
    }
  }

  return {
    useWallet,
    useBalances() {
      const { address } = useWalletState()
      return useRead(['balances', address], () => core.readBalances(address!), 6_000, !!address)
    },
    useMarkets() {
      // two lists, merged: the markets still running (polled often) and the newest ones whatever their state
      const live = useRead(['markets', 'live'], () => core.readLiveMarkets(), 6_000)
      const recent = useRead(['markets', 'recent'], () => core.readMarkets(), 30_000)
      const data = useMemo(() => {
        if (!live.data && !recent.data) return undefined
        const byId = new Map<number, Market>()
        for (const m of recent.data ?? []) byId.set(m.id, m)
        for (const m of live.data ?? []) byId.set(m.id, m)
        return [...byId.values()].sort((x, y) => y.id - x.id)
      }, [live.data, recent.data])
      return {
        data,
        isLoading: !data && (live.isLoading || recent.isLoading),
        error: data ? null : (live.error ?? recent.error),
        refetch: () => (live.refetch(), recent.refetch()),
      }
    },
    useMarket: (id) => useRead(['market', id], () => core.readMarket(id), 2_500, Number.isInteger(id) && id > 0),
    useBatches: (id) => useRead(['batches', id], () => core.readBatches(id), 5_000, Number.isInteger(id) && id > 0),
    usePositions(ids) {
      const { address } = useWalletState()
      return useRead(['positions', address, ids.join(',')], () => core.readPositions(ids, address!), 4_000, !!address && ids.length > 0)
    },
    useFeeds: () => useRead(['feeds'], () => core.readFeeds(), 15_000),
    useMyVote(market) {
      const { address } = useWalletState()
      const enabled = !!address && market.resolver.kind === 'court'
      return useRead(['vote', market.id, address], () => core.readVote(market, address!), 6_000, enabled)
    },

    async reveal(handles, contract) {
      const clear = await core.reveal(requireSession(), handles, contract)
      for (const [h, v] of Object.entries(clear)) revealed.set(h, v)
      for (const l of revealedListeners) l()
      return clear
    },
    useRevealed(handle: Handle) {
      return useSyncExternalStore(subscribeRevealed, () => revealed.get(handle), () => undefined)
    },

    mintTestUsdc: (amount, onStep) => act((s) => core.mintTestUsdc(s, amount, onStep)),
    shield: (amount, onStep) => act((s) => core.shield(s, amount, onStep)),
    unshield: (amount, onStep) => act((s) => core.unshield(s, amount, onStep)),
    approveMarkets: (onStep) => act((s) => core.approveMarkets(s, onStep)),
    placeOrder: (order, onStep) => act((s) => core.placeOrder(s, order, onStep)),
    cancelOrder: (id, onStep) => act((s) => core.cancelOrder(s, id, onStep)),
    redeem: (id, onStep) => act((s) => core.redeem(s, id, onStep)),
    createMarket: (input, onStep) => act((s) => core.createMarket(s, input, onStep)),
    grantView: (id, viewer, onStep) => act((s) => core.grantView(s, id, viewer, onStep)),
    readShared: (id, owner) => core.readShared(requireSession(), id, owner),
    vote: (market, choice, onStep) => act((s) => core.vote(s, market, choice, onStep)),
    claimVote: (market, onStep) => act((s) => core.claimVote(s, market, onStep)),
    sealBatch: (id, onStep) => act((s) => core.sealBatch(s, id, onStep)),
    clearBatch: (id, onStep) => act((s) => core.clearBatch(s, id, onStep)),
    settleOrders: (id, onStep) => act((s) => core.settleOrders(s, id, onStep)),
    resolve: (id, onStep) => act((s) => core.resolve(s, id, onStep)),

    addresses: {
      markets: cfg.addresses.markets,
      token: cfg.addresses.token,
      usdc: cfg.addresses.usdc,
      chainlinkResolver: cfg.addresses.chainlinkResolver,
      court: cfg.addresses.court,
    },
    explorer: cfg.explorer,
    chainName: cfg.label,
  }
}

// ---- not deployed on this network: nothing to read, nothing to send -------------------------------------------------

/**
 * The Api of a build whose network has no contracts yet. A wallet can still connect (and its encryption runtime
 * loads), every list is empty and every action says why it cannot run. The app's frame shows `unavailable` in place
 * of its pages.
 */
function idleApi(reason: string): Api {
  const read = <T,>(data: T): Read<T> => ({ data, isLoading: false, error: null, refetch: () => {} })
  const none: Sealed = { handle: NO_HANDLE }
  const ZERO: Address = `0x${'00'.repeat(20)}`
  const empty = {
    markets: read<Market[]>([]),
    market: { data: undefined, isLoading: false, error: new ActionError(reason), refetch: () => {} } satisfies Read<Market>,
    batches: read<Batch[]>([]),
    positions: read<Position[]>([]),
    feeds: read<Feed[]>([]),
    vote: read({ voted: false, claimed: false, choice: none }),
  }
  const refuse = async (): Promise<never> => {
    throw new ActionError(reason)
  }
  return {
    useWallet,
    useBalances() {
      // only the gas balance exists without the contracts
      const { address } = useWalletState()
      const gas = async (): Promise<Balances> => ({ bnb: await publicClient.getBalance({ address: address! }), usdc: 0n, cusdc: none, operatorApproved: false })
      return useRead(['gas', address], gas, 6_000, !!address)
    },
    useMarkets: () => empty.markets,
    useMarket: () => empty.market,
    useBatches: () => empty.batches,
    usePositions: () => empty.positions,
    useFeeds: () => empty.feeds,
    useMyVote: () => empty.vote,
    reveal: refuse,
    useRevealed: () => undefined,
    mintTestUsdc: refuse,
    shield: refuse,
    unshield: refuse,
    approveMarkets: refuse,
    placeOrder: refuse,
    cancelOrder: refuse,
    redeem: refuse,
    createMarket: refuse,
    grantView: refuse,
    readShared: refuse,
    vote: refuse,
    claimVote: refuse,
    sealBatch: refuse,
    clearBatch: refuse,
    settleOrders: refuse,
    resolve: refuse,
    addresses: { markets: ZERO, token: ZERO, usdc: ZERO, chainlinkResolver: ZERO, court: ZERO },
    explorer: network.explorer,
    chainName: network.label,
    unavailable: reason,
  }
}

export const api: Api = chainConfig ? liveApi(chainConfig) : idleApi(notDeployed ?? 'The contracts are not deployed on this network.')
