/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import { resolve } from 'path'
import react from '@vitejs/plugin-react'

// The encryption WASM (added with the chain implementation) uses threads, so the page must be cross-origin isolated.
// With these headers every font, image and script has to be same-origin or sent with CORS: fonts come from
// @fontsource packages (bundled), not from a font CDN.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@': resolve(__dirname, 'src') },
    dedupe: ['react', 'react-dom'],
  },
  server: { port: 3200, host: true, headers: isolation },
  preview: { port: 3201, host: true, headers: isolation },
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
})
