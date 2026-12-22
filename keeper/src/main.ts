// Runs the keeper loop.  NETWORK=bsc-testnet npm start   (a local node by default)
//   PRICE_ROUNDS=1   keep one hourly price round open per asset in ROUND_ASSETS (default BTC)
//   DEMO_TRADER=1    place a small random order now and then, so batches keep clearing (disclosed in the README)
//   FAUCET=1         serve POST /faucet: a little test BNB for wallets that have none
//   SERVER=0         no HTTP server at all
import { connect, loadKey, log, network, rpcUrls } from './chain.js'
import { tick } from './keeper.js'
import { rollPriceRounds } from './rounds.js'
import { demoTrade } from './demo-trader.js'
import { drainFaucet, startServer, status } from './server.js'

const ctx = connect(loadKey())
const every = Number(process.env.TICK_SECONDS ?? 4) * 1000
log(`keeper ${ctx.address} on ${network} (${rpcUrls.join(', ')}), markets ${ctx.deployment.markets}`)
if (process.env.SERVER !== '0') startServer(ctx)

let stopping = false
process.on('SIGINT', () => (stopping = true))
process.on('SIGTERM', () => (stopping = true))

while (!stopping) {
  const started = Date.now()
  try {
    await drainFaucet(ctx)
    await tick(ctx)
    if (process.env.PRICE_ROUNDS === '1') await rollPriceRounds(ctx)
    if (process.env.DEMO_TRADER === '1') await demoTrade(ctx)
    status.lastError = ''
  } catch (e) {
    status.lastError = e instanceof Error ? e.message.split('\n')[0]! : String(e)
    log('tick failed:', status.lastError)
  }
  status.lastTick = Date.now()
  status.ticks += 1
  await new Promise((r) => setTimeout(r, Math.max(500, every - (Date.now() - started))))
}
ctx.sdk.terminate?.()
log('keeper stopped')
process.exit(0)
