// A small HTTP face for the keeper: /health for whoever hosts it, and (if FAUCET=1) /faucet, which sends a little
// test BNB to a wallet that has none, so a visitor with a burner wallet can try the app without finding a faucet.
// Test networks only. Requests are queued and paid from the main loop, so the keeper never sends two transactions
// at once.
import { createServer } from 'node:http'
import { formatEther, isAddress, parseEther, type Address } from 'viem'
import { log, mined, network, type Ctx } from './chain.js'

const PORT = Number(process.env.PORT ?? 8787)
const ORIGIN = process.env.CORS_ORIGIN ?? '*'
const DRIP = parseEther(process.env.FAUCET_DRIP ?? '0.003')
const DAILY_CAP = parseEther(process.env.FAUCET_DAILY_CAP ?? '0.15')
const PER_IP_A_DAY = 3
const DAY = 86_400_000

export const status = { startedAt: Date.now(), lastTick: 0, lastError: '', ticks: 0 }
const queue: Address[] = []
const served = new Map<string, number>() // address -> when
const byIp = new Map<string, number[]>()
let spentToday = 0n
let dayStarted = Date.now()

export function startServer(ctx: Ctx) {
  const faucet = process.env.FAUCET === '1' && network !== 'local'
  createServer(async (req, res) => {
    const send = (code: number, body: unknown) => {
      res.writeHead(code, {
        'content-type': typeof body === 'string' ? 'text/plain' : 'application/json',
        'access-control-allow-origin': ORIGIN,
        'access-control-allow-headers': 'content-type',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
      })
      res.end(typeof body === 'string' ? body : JSON.stringify(body))
    }
    try {
      if (req.method === 'OPTIONS') return send(204, '')
      if (req.method === 'GET' && (req.url === '/health' || req.url === '/')) {
        const balance = await ctx.publicClient.getBalance({ address: ctx.address })
        const fresh = Date.now() - status.lastTick < 120_000
        return send(fresh ? 200 : 503, {
          ok: fresh,
          network,
          keeper: ctx.address,
          balance: formatEther(balance),
          markets: ctx.deployment.markets,
          ticks: status.ticks,
          secondsSinceTick: Math.round((Date.now() - status.lastTick) / 1000),
          lastError: status.lastError || undefined,
          faucet,
        })
      }
      if (req.method === 'POST' && req.url === '/faucet') {
        if (!faucet) return send(404, 'There is no faucet here.')
        let raw = ''
        for await (const chunk of req) {
          raw += chunk
          if (raw.length > 1000) return send(413, 'Too long.')
        }
        const address = (JSON.parse(raw || '{}') as { address?: string }).address
        if (!address || !isAddress(address)) return send(400, 'Send {"address": "0x…"}.')
        const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0]!.trim()
        const now = Date.now()
        if (now - dayStarted > DAY) {
          dayStarted = now
          spentToday = 0n
        }
        const recent = (byIp.get(ip) ?? []).filter((t) => now - t < DAY)
        if (now - (served.get(address.toLowerCase()) ?? 0) < DAY) return send(429, 'This wallet already got test BNB today.')
        if (recent.length >= PER_IP_A_DAY) return send(429, 'Too many requests from here today.')
        if (spentToday + DRIP > DAILY_CAP) return send(429, 'The faucet is empty for today. Use the BNB Chain testnet faucet.')
        if ((await ctx.publicClient.getBalance({ address })) >= DRIP / 2n) return send(200, { sent: false, reason: 'This wallet has gas already.' })
        served.set(address.toLowerCase(), now)
        byIp.set(ip, [...recent, now])
        spentToday += DRIP
        queue.push(address)
        return send(202, { sent: true, amount: formatEther(DRIP) })
      }
      send(404, 'Not found.')
    } catch (e) {
      send(500, 'Something went wrong.')
      log('server:', e instanceof Error ? e.message.split('\n')[0] : e)
    }
  }).listen(PORT, () => log(`listening on :${PORT} (health${faucet ? ', faucet' : ''})`))
}

/** Pays the queued faucet requests. Called from the main loop. */
export async function drainFaucet(ctx: Ctx) {
  while (queue.length) {
    const to = queue.shift()!
    try {
      await mined(ctx, `faucet ${formatEther(DRIP)} to ${to}`, ctx.walletClient.sendTransaction({ to, value: DRIP }))
    } catch (e) {
      log('faucet:', e instanceof Error ? e.message.split('\n')[0] : e)
    }
  }
}
