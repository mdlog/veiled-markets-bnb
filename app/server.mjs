// Serves the built app (dist/): index.html for every route, long caching for hashed assets, and the headers the app
// depends on.   npm run build && node server.mjs
//
//   Cross-Origin-Opener-Policy / Cross-Origin-Embedder-Policy   let the encryption WASM use several threads
//   Content-Security-Policy                                     only this site's own scripts run, and the page talks
//                                                               only to the chain, Zama's relayer and the faucet
//
// The policy is the one the build recorded for its bundle (dist/csp.json), so it names exactly the endpoints that
// bundle was built with. Without that file it is made from this process's VITE_* variables (see csp.mjs).
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildFromEnv, contentSecurityPolicy } from './csp.mjs'

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), 'dist')
const port = Number(process.env.PORT ?? 8080)
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
}

function policy() {
  try {
    const recorded = JSON.parse(readFileSync(join(root, 'csp.json'), 'utf8')).policy
    if (typeof recorded === 'string' && recorded) return recorded
  } catch {
    // an older build, or dist/ is not there yet
  }
  return contentSecurityPolicy(buildFromEnv(process.env))
}
const csp = policy()

createServer((req, res) => {
  let path = '/'
  try {
    path = decodeURIComponent((req.url ?? '/').split('?')[0])
  } catch {
    // a malformed escape: serve the app, which shows its not-found page
  }
  let file = normalize(join(root, path))
  if (!file.startsWith(root)) file = join(root, 'index.html')
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(root, 'index.html')
  const hashed = file.startsWith(join(root, 'assets'))
  res.writeHead(200, {
    'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
    'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-embedder-policy': 'require-corp',
    'content-security-policy': csp,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
  })
  if (req.method === 'HEAD') return res.end()
  createReadStream(file).pipe(res)
}).listen(port, () => console.log(`app on :${port}\ncontent-security-policy: ${csp}`))
