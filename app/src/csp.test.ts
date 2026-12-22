// @vitest-environment node
// The content security policy has to allow what the app really connects to. Three files say what that is: the RPC list
// in src/lib/chain/config.ts, csp.mjs (which server.mjs sends) and the copy in vercel.json. This keeps them together.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { connectSources, contentSecurityPolicy, FHE_ENDPOINTS, TESTNET_RPCS } from '../csp.mjs'

const app = resolve(__dirname, '..')
const read = (file: string) => readFileSync(resolve(app, file), 'utf8')
const directive = (policy: string, name: string) =>
  policy
    .split(';')
    .map((d) => d.trim().split(/\s+/))
    .find(([n]) => n === name)
    ?.slice(1) ?? []

describe('content security policy', () => {
  const testnet = contentSecurityPolicy({ api: 'chain', network: 'bsc-testnet' })

  it('allows every RPC endpoint the chain config can use', () => {
    const config = read('src/lib/chain/config.ts')
    const from = config.indexOf('const TESTNET_RPCS = [')
    const list = config.slice(from, config.indexOf('\n]', from))
    const urls = [...list.matchAll(/'(https:\/\/[^']+)'/g)].map((m) => m[1])
    expect(urls.length).toBeGreaterThan(0)
    expect(urls).toEqual(TESTNET_RPCS)
    for (const url of urls) expect(directive(testnet, 'connect-src')).toContain(new URL(url).origin)
  })

  it('allows the relayer, the key bucket and the Sepolia RPC of the SDK’s bscTestnet preset', () => {
    const sdk = read('node_modules/@zama-fhe/sdk/dist/esm/chains/index.js')
    const configs = read(`node_modules/@zama-fhe/sdk/dist/esm/${/from"\.\.\/(configs-[^"]+)"/.exec(sdk)?.[1]}`)
    const connect = directive(testnet, 'connect-src')
    for (const url of FHE_ENDPOINTS) expect(connect).toContain(url)
    // the preset's own relayer and the RPC of the chain it verifies keys on
    expect(configs).toContain('relayerUrl:`https://relayer.testnet.zama.org`')
    expect(configs).toContain('network:`https://ethereum-sepolia-rpc.publicnode.com`')
  })

  it('keeps scripts to this site and WebAssembly, and workers to this site and blob:', () => {
    expect(directive(testnet, 'script-src')).toEqual(["'self'", "'wasm-unsafe-eval'"])
    expect(directive(testnet, 'worker-src')).toEqual(["'self'", 'blob:'])
    expect(directive(testnet, 'default-src')).toEqual(["'self'"])
  })

  it('adds the build’s own RPC and faucet, and nothing for a build that talks to no chain', () => {
    const own = connectSources({ api: 'chain', network: 'bsc-testnet', rpcUrl: 'https://rpc.example.org/key/abc', faucetUrl: 'https://keeper.example.org/faucet' })
    expect(own).toContain('https://rpc.example.org')
    expect(own).toContain('https://keeper.example.org')
    expect(connectSources({ api: 'chain', network: 'local' })).toEqual(['data:', 'http://127.0.0.1:8545'])
    expect(connectSources({})).toEqual([])
    expect(directive(contentSecurityPolicy({}), 'connect-src')).toEqual(["'self'"])
  })

  it('is the policy vercel.json sends, next to the two isolation headers', () => {
    const vercel = JSON.parse(read('vercel.json')) as { headers: { source: string; headers: { key: string; value: string }[] }[] }
    const all = Object.fromEntries(vercel.headers.find((h) => h.source === '/(.*)')!.headers.map((h) => [h.key, h.value]))
    expect(all['Content-Security-Policy']).toBe(testnet)
    expect(all['Cross-Origin-Opener-Policy']).toBe('same-origin')
    expect(all['Cross-Origin-Embedder-Policy']).toBe('require-corp')
  })

  it('is sent by server.mjs with the two isolation headers', () => {
    const server = read('server.mjs')
    expect(server).toContain("'content-security-policy': csp")
    expect(server).toContain("'cross-origin-opener-policy': 'same-origin'")
    expect(server).toContain("'cross-origin-embedder-policy': 'require-corp'")
  })
})
