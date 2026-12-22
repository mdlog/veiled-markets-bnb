/// <reference types="vitest/config" />
import { defineConfig, loadEnv, type Plugin } from 'vite'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import react from '@vitejs/plugin-react'
import { buildFromEnv, contentSecurityPolicy } from './csp.mjs'

// The encryption WASM (added with the chain implementation) uses threads, so the page must be cross-origin isolated.
// With these headers every font, image and script has to be same-origin or sent with CORS: fonts come from
// @fontsource packages (bundled), not from a font CDN.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

/**
 * Records the content security policy that fits the bundle being built (which network, which RPC, which faucet) as
 * dist/csp.json. server.mjs sends it, so the policy always names the endpoints the bundle really uses. `vite preview`
 * sends it too. The dev server does not: hot reloading needs inline scripts and a websocket.
 */
function recordPolicy(policy: string): Plugin {
  return {
    name: 'veiled:csp',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'csp.json', source: JSON.stringify({ policy }, null, 2) + '\n' })
    },
  }
}

/** The policy of the bundle in dist/, for `vite preview`: the one its build recorded. */
function recordedPolicy(fallback: string): string {
  try {
    return (JSON.parse(readFileSync(resolve(__dirname, 'dist/csp.json'), 'utf8')) as { policy: string }).policy || fallback
  } catch {
    return fallback
  }
}

export default defineConfig(({ mode, command }) => {
  const policy = contentSecurityPolicy(buildFromEnv(loadEnv(mode, process.cwd(), 'VITE_')))
  return {
    plugins: [react(), recordPolicy(policy)],
    resolve: {
      alias: { '@': resolve(__dirname, 'src') },
      dedupe: ['react', 'react-dom'],
    },
    server: { port: 3200, host: true, headers: isolation },
    preview: { port: 3201, host: true, headers: { ...isolation, 'Content-Security-Policy': command === 'serve' ? recordedPolicy(policy) : policy } },
    worker: { format: 'es' },
    build: {
      // es2022: src/lib/api/index.ts picks its implementation with a top-level await.
      target: 'es2022',
      chunkSizeWarningLimit: 900,
      rollupOptions: {
        output: {
          // Libraries that change rarely, apart from the pages: they stay cached across deploys.
          manualChunks: {
            react: ['react', 'react-dom', 'react-router-dom'],
            motion: ['framer-motion'],
            charts: ['recharts'],
          },
        },
      },
    },
    test: {
      include: ['src/**/*.test.{ts,tsx}'],
      environment: 'jsdom',
      setupFiles: ['src/test/setup.ts'],
      css: false,
    },
  }
})
