// Builds the Zama SDK for one signer. Loaded on first use only: the encryption runtime is several megabytes of WASM.
import type { PublicClient, WalletClient } from 'viem'
import type { ZamaSDK } from '@zama-fhe/sdk'
import type { FheChain } from '@zama-fhe/sdk/chains'
import type { ChainConfig } from './core'
import { LOCAL_STACK } from './local-stack'

export async function createSdk(name: ChainConfig['name'], rpcUrl: string, publicClient: PublicClient, walletClient: WalletClient): Promise<ZamaSDK> {
  const [{ ZamaSDK, cleartext }, { createConfig }, chains] = await Promise.all([
    import('@zama-fhe/sdk'),
    import('@zama-fhe/sdk/viem'),
    import('@zama-fhe/sdk/chains'),
  ])
  if (name === 'local') {
    // A local node has no coprocessor or KMS: values are kept in clear by a mock executor, behind the same API.
    const chain = { ...chains.anvil, ...LOCAL_STACK, network: rpcUrl } as FheChain
    return new ZamaSDK(createConfig({ chains: [chain], publicClient, walletClient, relayers: { [chain.id]: cleartext() } }))
  }
  // The proof of an encryption is computed in a worker, so the page stays responsive. The worker is named here and
  // not left to the SDK, so the bundler emits it as a file of this site in the dev server and in the build alike.
  const [{ web }, { default: EncryptWorker }] = await Promise.all([
    import('@zama-fhe/sdk/web'),
    import('@zama-fhe/sdk/encrypt.worker.js?worker'),
  ])
  const chain = { ...chains.bscTestnet, network: rpcUrl } as FheChain
  const relayer = web({ offloadWorker: () => new EncryptWorker({ name: 'zama-fhe-encrypt' }) })
  return new ZamaSDK(createConfig({ chains: [chain], publicClient, walletClient, relayers: { [chain.id]: relayer } }))
}
