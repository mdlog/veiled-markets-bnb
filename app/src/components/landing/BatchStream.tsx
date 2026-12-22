import { useEffect, useMemo, useRef } from 'react'
import { useReducedMotion } from 'framer-motion'
import { cn } from '@/lib/cn'
import { useTheme } from '@/lib/theme'
import {
  batchClock,
  cipherText,
  crossesVeil,
  EXAMPLE_PRICES,
  orderSamples,
  orderText,
  scrambled,
  STREAM_INK,
  type BatchPrice,
  type OrderSample,
  type StreamInk,
} from './batch-stream'

const SANS = '"Instrument Sans", "SF Pro Display", system-ui, sans-serif'
const MONO = '"JetBrains Mono", "SF Mono", ui-monospace, monospace'
const SERIF = '"DM Serif Display", Georgia, serif'

/** Card geometry, in CSS pixels. */
const CARD_H = 68
const ROW_H = 20
const PAD = 13
/** How far down the stage the veil runs. */
const VEIL_AT = 0.34
/** The batch plaque at the foot of the stage. */
const PLAQUE_H = 92
const PLAQUE_GAP = 14
/** Seconds between two orders, and the speed they fall at (px/s on a 640 px stage). */
const SPAWN_EVERY = 2.5
const FALL_SPEED = 36
/** Seconds the stream runs off screen before it is first shown, so the stage starts full on both sides of the veil. */
const PRE_RUN = 20
const MAX_GRAINS = 4000
/** Seconds an order takes to turn into ciphertext once it reaches the veil. */
const ENCRYPT_S = 1.2
/** The pointer pushes grains out of this radius. */
const SCATTER = 90
/** Room on the right for the labels on the veil, in the two-lane layout. */
const GUTTER = 175
/** Seconds the veil takes to draw across the stage when the page opens. */
const REVEAL = 1.6

interface Card {
  /** The card's number in the stream, so its ciphertext differs from its neighbours'. */
  id: number
  sample: OrderSample
  x: number
  y: number
  w: number
  /** When the order reached the veil, in stream seconds; null above it. */
  crossedAt: number | null
  /** The batch it joined, once it has reached the plaque. */
  joined: boolean
}

interface Grain {
  x: number
  y: number
  vx: number
  vy: number
  age: number
  life: number
  size: number
  phase: number
}

interface Layout {
  w: number
  h: number
  veilY: number
  lanes: number[]
  cardW: number
  speed: number
  plaque: { x: number; y: number; w: number; h: number }
}

function layoutFor(w: number, h: number): Layout {
  const veilY = Math.round(h * VEIL_AT)
  const speed = FALL_SPEED * Math.min(1.4, Math.max(0.8, h / 640))
  const plaqueY = h - PLAQUE_H - PLAQUE_GAP
  if (w >= 600) {
    const room = w - GUTTER
    const cardW = Math.min(330, room * 0.56)
    const left = room * 0.1
    return { w, h, veilY, speed, cardW, lanes: [left, room - cardW - 8], plaque: { x: left - 14, y: plaqueY, w: room - left + 22, h: PLAQUE_H } }
  }
  const cardW = Math.min(360, w - 32)
  return { w, h, veilY, speed, cardW, lanes: [(w - cardW) / 2], plaque: { x: 12, y: plaqueY, w: w - 24, h: PLAQUE_H } }
}

/** `text` cut to `max` px with an ellipsis. */
function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (ctx.measureText(text.slice(0, mid) + '…').width <= max) lo = mid
    else hi = mid - 1
  }
  return text.slice(0, lo).trimEnd() + '…'
}

/** '#rrggbb' at `a`. */
function hexAlpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${Math.max(0, Math.min(1, a)).toFixed(3)})`
}

type Ctx = CanvasRenderingContext2D & { letterSpacing?: string }

/** The order row's box on a card: the second line, under the wallet. */
function orderBox(card: Card) {
  return { x: card.x + PAD, y: card.y + CARD_H - PAD - ROW_H, w: card.w - PAD * 2, h: ROW_H }
}

/** Grains where the order's letters are: the row's text drawn off screen and sampled. */
function grainsFor(card: Card, rnd: () => number): Grain[] {
  const box = orderBox(card)
  const off = document.createElement('canvas')
  off.width = Math.ceil(box.w)
  off.height = box.h
  const o = off.getContext('2d')
  if (!o) return []
  o.font = `600 12px ${MONO}`
  o.textBaseline = 'middle'
  o.fillStyle = '#000'
  o.fillText(orderText(card.sample), 0, box.h / 2 + 0.5)
  const data = o.getImageData(0, 0, off.width, off.height).data
  const out: Grain[] = []
  for (let y = 0; y < off.height; y++) {
    for (let x = 0; x < off.width; x++) {
      if (data[(y * off.width + x) * 4 + 3] < 110 || rnd() < 0.4) continue
      out.push({
        x: box.x + x,
        y: box.y + y,
        vx: (rnd() - 0.5) * 46,
        vy: -8 + rnd() * 40,
        age: 0,
        life: 1.6 + rnd() * 1.8,
        size: rnd() < 0.3 ? 2.2 : 1.5,
        phase: rnd() * Math.PI * 2,
      })
    }
  }
  return out
}

/**
 * The veil: a haze of gold over whatever is crossing it, a bright line, and dither that flickers along it. `reveal`
 * (0–1) is how far across it is drawn: it sweeps in from the left when the page opens.
 */
function drawVeil(ctx: Ctx, L: Layout, ink: StreamInk, t: number, reveal: number) {
  const y = L.veilY
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, L.w * reveal, L.h)
  ctx.clip()
  const haze = ctx.createLinearGradient(0, y - 46, 0, y + 46)
  haze.addColorStop(0, hexAlpha(ink.gold, 0))
  haze.addColorStop(0.5, hexAlpha(ink.gold, 0.2))
  haze.addColorStop(1, hexAlpha(ink.gold, 0))
  ctx.fillStyle = haze
  ctx.fillRect(0, y - 46, L.w, 92)

  // A highlight that travels along the veil.
  const sx = ((t * 160) % (L.w + 500)) - 250
  ctx.save()
  ctx.translate(sx, y)
  ctx.scale(1, 0.14)
  const shine = ctx.createRadialGradient(0, 0, 0, 0, 0, 220)
  shine.addColorStop(0, hexAlpha(ink.gold, 0.45))
  shine.addColorStop(1, hexAlpha(ink.gold, 0))
  ctx.fillStyle = shine
  ctx.fillRect(-220, -220, 440, 440)
  ctx.restore()

  // Three rows of dither on and around the line.
  const step = 6
  const n = Math.ceil(L.w / step)
  for (let row = -1; row <= 1; row++) {
    for (let i = 0; i < n; i++) {
      const h = Math.sin(i * 12.9898 + row * 78.233) * 43758.5453
      const r = h - Math.floor(h)
      if (Math.abs(row) === 1 && r < 0.45) continue
      const a = (row === 0 ? 0.55 : 0.3) * Math.abs(Math.sin(t * (0.9 + r * 2.4) + i * 0.7 + row))
      ctx.fillStyle = hexAlpha(ink.gold, a)
      const s = r < 0.25 ? 2.5 : 1.5
      ctx.fillRect(i * step + r * 4, y + row * 9 - s / 2, s, s)
    }
  }

  ctx.shadowColor = hexAlpha(ink.gold, 0.9)
  ctx.shadowBlur = 10
  ctx.fillStyle = hexAlpha(ink.gold, 0.95)
  ctx.fillRect(0, y - 0.75, L.w, 1.5)
  ctx.restore()

  // The leading edge of the sweep.
  if (reveal < 1) {
    const x = L.w * reveal
    const tip = ctx.createRadialGradient(x, y, 0, x, y, 70)
    tip.addColorStop(0, hexAlpha(ink.gold, 0.9))
    tip.addColorStop(1, hexAlpha(ink.gold, 0))
    ctx.fillStyle = tip
    ctx.fillRect(x - 70, y - 70, 140, 140)
  }
}

/** The labels on the veil, on a backing of the page colour so a card passing under them never hides them. */
function drawLabels(ctx: Ctx, L: Layout, ink: StreamInk, reveal: number, chain: string) {
  if (reveal < 1) return
  ctx.font = `500 10px ${MONO}`
  ctx.letterSpacing = '2px'
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'right'
  const x = L.w - 30
  const label = (text: string, y: number, color: string) => {
    const w = ctx.measureText(text).width + 14
    ctx.fillStyle = hexAlpha(ink.page, 0.82)
    ctx.beginPath()
    ctx.roundRect(x - w + 4, y - 10, w + 3, 20, 10)
    ctx.fill()
    ctx.fillStyle = color
    ctx.fillText(text, x, y + 0.5)
  }
  // One lane fills a narrow stage: only the veil is named there, and the caption under the stage says the rest.
  const wide = L.lanes.length > 1
  if (wide) label('IN YOUR BROWSER ↑', L.veilY - 26, ink.muted)
  label('ENCRYPTED HERE', L.veilY, ink.gold)
  if (wide) label(`ON ${chain} ↓`, L.veilY + 26, ink.muted)
  ctx.letterSpacing = '0px'
  ctx.textAlign = 'left'
}

function drawCard(ctx: Ctx, L: Layout, ink: StreamInk, card: Card, t: number) {
  const { x, y, w } = card
  // Fade in under the top edge, and out as the order slides into the batch.
  const alpha = Math.min(1, Math.max(0, (y + CARD_H) / 90), Math.max(0, (L.plaque.y + 26 - y - CARD_H * 0.4) / 70))
  if (alpha <= 0) return
  ctx.globalAlpha = alpha
  const below = card.crossedAt !== null

  ctx.beginPath()
  ctx.roundRect(x, y, w, CARD_H, 14)
  ctx.fillStyle = ink.card
  ctx.fill()
  ctx.strokeStyle = below ? hexAlpha(ink.gold, 0.34) : ink.cardLine
  ctx.lineWidth = 1
  ctx.stroke()

  // Who: the wallet. It reads the same on both sides of the veil: who sent an order is public.
  ctx.font = `500 11.5px ${MONO}`
  ctx.textBaseline = 'middle'
  const chipW = Math.ceil(ctx.measureText(card.sample.wallet).width) + 28
  const chipY = y + PAD - 1
  ctx.beginPath()
  ctx.roundRect(x + PAD, chipY, chipW, 22, 11)
  ctx.fillStyle = ink.chip
  ctx.fill()
  ctx.fillStyle = ink.wallet
  ctx.beginPath()
  ctx.arc(x + PAD + 10, chipY + 11, 3.5, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillText(card.sample.wallet, x + PAD + 20, chipY + 11.5)

  ctx.font = `500 9.5px ${MONO}`
  ctx.letterSpacing = '1.4px'
  ctx.textAlign = 'right'
  ctx.fillStyle = below ? ink.gold : ink.muted
  ctx.fillText(below ? 'SEALED ORDER' : 'ORDER', x + w - PAD, chipY + 11.5)
  ctx.textAlign = 'left'
  ctx.letterSpacing = '0px'

  // What: the side and the size above the veil; below it, four ciphertexts.
  const row = orderBox(card)
  const mid = row.y + row.h / 2 + 0.5
  const p = card.crossedAt === null ? 0 : Math.min(1, (t - card.crossedAt) / ENCRYPT_S)
  ctx.font = `600 12px ${MONO}`
  if (p === 0) {
    const head = `${card.sample.kind.toUpperCase()} ${card.sample.side.toUpperCase()}`
    ctx.fillStyle = card.sample.side === 'yes' ? ink.yes : ink.no
    ctx.fillText(head, row.x, mid)
    ctx.fillStyle = ink.muted
    ctx.font = `500 12px ${MONO}`
    ctx.textAlign = 'right'
    ctx.fillText(`${card.sample.amount} ${card.sample.kind === 'buy' ? 'USDC' : 'shares'}`, row.x + row.w, mid)
    ctx.textAlign = 'left'
  } else {
    // The order turns into ciphertext: its characters scramble, then settle left to right into four hex groups.
    ctx.globalAlpha = alpha * Math.min(1, p * 3)
    ctx.fillStyle = ink.gold
    // A small padlock.
    ctx.beginPath()
    ctx.roundRect(row.x, mid - 2.5, 9, 7.5, 1.5)
    ctx.fill()
    ctx.strokeStyle = ink.gold
    ctx.lineWidth = 1.4
    ctx.beginPath()
    ctx.arc(row.x + 4.5, mid - 3, 2.6, Math.PI, 0)
    ctx.stroke()
    ctx.globalAlpha = alpha
    ctx.fillText(fit(ctx, scrambled(orderText(card.sample), cipherText(card.id), p, Math.floor(t * 16), card.id), row.w - 16), row.x + 15, mid)
  }
  ctx.globalAlpha = 1
}

/** The batch the sealed orders gather in, and the one public price it gives. */
function drawPlaque(ctx: Ctx, L: Layout, ink: StreamInk, t: number, joined: number, prices: BatchPrice[], question: string, real: boolean) {
  const { x, y, w, h } = L.plaque
  const clock = batchClock(t)
  const at = (i: number) => prices[((i % prices.length) + prices.length) % prices.length]
  // The price on show is the last cleared batch's; while a batch clears, its own price arrives.
  const clearing = clock.phase === 'clearing'
  const shown = clearing && clock.progress > 0.35 ? at(clock.index) : at(clock.index - 1)
  const running = at(clock.index)
  const flash = clearing ? Math.max(0, 1 - Math.abs(clock.progress - 0.35) * 2.4) : 0

  ctx.save()
  ctx.shadowColor = hexAlpha(ink.gold, 0.25 + flash * 0.5)
  ctx.shadowBlur = 18 + flash * 26
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, 16)
  ctx.fillStyle = ink.plaque
  ctx.fill()
  ctx.restore()
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, 16)
  ctx.strokeStyle = hexAlpha(ink.gold, 0.3 + flash * 0.6)
  ctx.lineWidth = 1
  ctx.stroke()

  // The batch's clock: a hairline along the top that fills while the batch is open.
  const fill = clearing ? 1 : clock.progress
  ctx.fillStyle = hexAlpha(ink.gold, 0.14)
  ctx.fillRect(x + 16, y + 0.5, w - 32, 2)
  ctx.fillStyle = hexAlpha(ink.gold, 0.9)
  ctx.fillRect(x + 16, y + 0.5, (w - 32) * fill, 2)

  const narrow = w < 380
  const priceW = narrow ? 104 : 132
  const leftW = w - priceW - 44

  // Left: the batch, its sealed orders and the noise order.
  ctx.textBaseline = 'alphabetic'
  ctx.font = `500 10px ${MONO}`
  ctx.letterSpacing = '1.6px'
  ctx.fillStyle = ink.gold
  const head = real ? `BATCH #${running.id}` : 'A BATCH'
  ctx.fillText(clearing ? `${head} · CLEARED` : `${head} · OPEN`, x + 18, y + 24)
  ctx.letterSpacing = '0px'

  ctx.font = `600 13.5px ${SANS}`
  ctx.fillStyle = ink.text
  ctx.fillText(fit(ctx, question, leftW), x + 18, y + 45)

  // One mark per sealed order, and a hatched one for the noise order every batch gets.
  const marks = Math.min(joined, 6)
  let mx = x + 18
  const my = y + 60
  for (let i = 0; i < marks; i++) {
    ctx.fillStyle = hexAlpha(ink.gold, 0.85)
    ctx.beginPath()
    ctx.roundRect(mx, my, 16, 9, 2)
    ctx.fill()
    mx += 20
  }
  ctx.strokeStyle = hexAlpha(ink.gold, 0.85)
  ctx.lineWidth = 1
  ctx.setLineDash([2, 2])
  ctx.beginPath()
  ctx.roundRect(mx + 0.5, my + 0.5, 15, 8, 2)
  ctx.stroke()
  ctx.setLineDash([])
  mx += 24
  ctx.font = `500 11px ${MONO}`
  ctx.fillStyle = ink.muted
  ctx.textBaseline = 'middle'
  const count = `${joined} sealed ${joined === 1 ? 'order' : 'orders'} + noise`
  ctx.fillText(fit(ctx, narrow ? `${joined} + noise` : count, x + 18 + leftW - mx), mx, my + 5)

  // Right: the one number that leaves the batch.
  const px = x + w - 18
  ctx.textAlign = 'right'
  ctx.textBaseline = 'alphabetic'
  ctx.font = `500 9.5px ${MONO}`
  ctx.letterSpacing = '1.4px'
  ctx.fillStyle = ink.day
  ctx.fillText('ONE PUBLIC PRICE', px, y + 24)
  ctx.letterSpacing = '0px'
  const pop = 1 + flash * 0.08
  ctx.save()
  ctx.translate(px, y + 66)
  ctx.scale(pop, pop)
  ctx.font = `400 ${narrow ? 32 : 38}px ${SERIF}`
  ctx.fillStyle = ink.text
  const cents = `${Math.round(shown.price * 100)}¢`
  ctx.fillText(cents, 0, 0)
  const centsW = ctx.measureText(cents).width
  ctx.font = `600 11px ${MONO}`
  ctx.fillStyle = ink.yes
  ctx.fillText('YES', -centsW - 8, -2)
  ctx.restore()
  ctx.textAlign = 'left'
}

/**
 * The hero's art: example orders fall through the veil. Above it each one is as the trader's browser knows it: wallet,
 * side and size. Crossing the veil, the side and the size dissolve into gold grains and four ciphertexts take their
 * place, while the wallet reads on, because who sent an order is public. At the foot the sealed orders slide into a
 * batch, and every batch gives one public price. The pointer scatters the grains: there is nothing to read in them.
 * It stands still for reduced motion and pauses off screen.
 */
export function BatchStream({
  question,
  prices,
  chainLabel = 'BNB CHAIN',
  className,
}: {
  /** The market the batch belongs to; an example when none is loaded. */
  question?: string
  /** The market's cleared batches, oldest first; examples when empty. */
  prices?: BatchPrice[]
  chainLabel?: string
  className?: string
}) {
  const reduce = useReducedMotion() ?? false
  const theme = useTheme()
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const samples = useMemo(() => orderSamples(), [])
  const real = !!prices && prices.length > 0
  const data = useRef({ prices: real ? prices : EXAMPLE_PRICES, question: question ?? 'Will the price be higher tomorrow?', real, chainLabel })
  data.current = { prices: real ? prices : EXAMPLE_PRICES, question: question ?? 'Will the price be higher tomorrow?', real, chainLabel }
  const inkRef = useRef(STREAM_INK[theme])
  inkRef.current = STREAM_INK[theme]
  const redraw = useRef<() => void>(() => {})

  useEffect(() => {
    const el = canvas.current
    const box = wrap.current
    const ctx = el?.getContext('2d') as Ctx | null
    if (!el || !box || !ctx) return

    let seed = 99
    const rnd = () => {
      seed = (seed * 16807) % 2147483647
      return seed / 2147483647
    }
    let L = layoutFor(1, 1)
    let cards: Card[] = []
    let grains: Grain[] = []
    let t = 0
    let nextSpawn = 0
    let spawned = 0
    /** Orders that have reached the batch that is open now. */
    let joined = 0
    let batchIndex = 0
    /** Seconds the stream has been on screen, for the veil's sweep; a still frame shows it whole. */
    let shown = reduce ? REVEAL : -0.7
    const pointer = { x: -1e4, y: -1e4 }

    const spawn = () => {
      const x = L.lanes[spawned % L.lanes.length] + (rnd() - 0.5) * 24
      cards.push({ id: spawned, sample: samples[spawned % samples.length], x, y: -CARD_H - 8, w: L.cardW, crossedAt: null, joined: false })
      spawned++
    }

    const step = (dt: number, quiet = false) => {
      t += dt
      const clock = batchClock(t)
      if (clock.index !== batchIndex) {
        batchIndex = clock.index
        joined = 0
      }
      if (t >= nextSpawn) {
        spawn()
        // Far enough apart that two cards never overlap, at any stage height.
        nextSpawn = t + Math.max(SPAWN_EVERY, (CARD_H + 24) / L.speed) * (0.95 + rnd() * 0.2)
      }
      for (const c of cards) {
        const before = orderBox(c).y
        c.y += L.speed * dt
        if (c.crossedAt === null && crossesVeil(before, orderBox(c).y, ROW_H, L.veilY)) {
          c.crossedAt = t
          // A card that crossed while the stream was filling off screen arrives already sealed, without grains.
          if (!quiet && grains.length < MAX_GRAINS) grains.push(...grainsFor(c, rnd))
          if (quiet) c.crossedAt = t - ENCRYPT_S
        }
        if (!c.joined && c.y + CARD_H * 0.4 >= L.plaque.y) {
          c.joined = true
          // An order that arrives while its batch is clearing waits for the next one.
          if (clock.phase === 'open') joined++
        }
      }
      cards = cards.filter((c) => c.y < L.plaque.y + 30)
      for (const g of grains) {
        g.age += dt
        g.vx += Math.sin(g.age * 2.6 + g.phase) * 26 * dt
        g.vy += 12 * dt
        const dx = g.x - pointer.x
        const dy = g.y - pointer.y
        const d2 = dx * dx + dy * dy
        if (d2 < SCATTER * SCATTER && d2 > 1) {
          const d = Math.sqrt(d2)
          const push = ((SCATTER - d) / SCATTER) * 1100 * dt
          g.vx += (dx / d) * push
          g.vy += (dy / d) * push
        }
        g.vx *= 0.982
        g.vy *= 0.99
        g.x += g.vx * dt
        g.y += g.vy * dt
      }
      grains = grains.filter((g) => g.age < g.life)
    }

    const draw = () => {
      const ink = inkRef.current
      const d = data.current
      ctx.clearRect(0, 0, L.w, L.h)
      const reveal = Math.max(0, Math.min(1, shown / REVEAL))
      const eased = 1 - Math.pow(1 - reveal, 3)
      for (const c of cards) drawCard(ctx, L, ink, c, t)
      // The veil over the cards, so a card is seen passing through it.
      drawVeil(ctx, L, ink, t, eased)
      ctx.fillStyle = ink.grain
      for (const g of grains) {
        const left = 1 - g.age / g.life
        ctx.globalAlpha = Math.min(1, left * 1.6) * 0.95
        ctx.fillRect(g.x, g.y, g.size, g.size)
      }
      ctx.globalAlpha = 1
      // The batch over the cards, so an order is seen sliding into it.
      drawPlaque(ctx, L, ink, t, joined, d.prices, d.question, d.real)
      drawLabels(ctx, L, ink, reveal, d.chainLabel)
    }

    /** Clears the stage and runs the stream forward off screen, so it starts full. */
    const fill = () => {
      cards = []
      grains = []
      t = 0
      nextSpawn = 0
      spawned = 0
      joined = 0
      batchIndex = 0
      for (let i = 0; i < PRE_RUN * 30; i++) step(1 / 30, true)
    }

    const resize = () => {
      const r = box.getBoundingClientRect()
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      el.width = Math.max(1, Math.round(r.width * dpr))
      el.height = Math.max(1, Math.round(r.height * dpr))
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const before = L
      L = layoutFor(r.width, r.height)
      if (before.w !== L.w || before.h !== L.h) fill()
      draw()
    }

    let raf = 0
    let last = 0
    let running = false
    const frame = (now: number) => {
      const dt = Math.min(0.05, last ? (now - last) / 1000 : 0)
      last = now
      shown += dt
      step(dt)
      draw()
      raf = requestAnimationFrame(frame)
    }
    const play = () => {
      if (running || reduce) return
      running = true
      last = 0
      raf = requestAnimationFrame(frame)
    }
    const pause = () => {
      running = false
      cancelAnimationFrame(raf)
    }

    let visible = true
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting
      if (visible && !document.hidden) play()
      else pause()
    })
    io.observe(box)
    const onVisibility = () => (document.hidden || !visible ? pause() : play())
    document.addEventListener('visibilitychange', onVisibility)
    const ro = new ResizeObserver(resize)
    ro.observe(box)
    const onMove = (e: PointerEvent) => {
      const r = el.getBoundingClientRect()
      pointer.x = e.clientX - r.left
      pointer.y = e.clientY - r.top
    }
    const onLeave = () => {
      pointer.x = -1e4
      pointer.y = -1e4
    }
    el.addEventListener('pointermove', onMove)
    el.addEventListener('pointerleave', onLeave)

    redraw.current = draw
    resize()
    // The canvas draws text: once the page's fonts are in, draw again so the frames use them.
    void document.fonts?.ready.then(() => redraw.current())
    play()

    return () => {
      pause()
      io.disconnect()
      ro.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
      el.removeEventListener('pointermove', onMove)
      el.removeEventListener('pointerleave', onLeave)
      redraw.current = () => {}
    }
  }, [reduce, samples])

  // A theme change, or the market's data arriving, recolours the next frame; a still frame is drawn again.
  useEffect(() => {
    redraw.current()
  }, [theme, question, prices])

  return (
    <div ref={wrap} className={cn('relative h-full w-full', className)}>
      <p className="sr-only">
        An animation: example orders fall through a gold line, where the browser encrypts them. Above the line each order shows its wallet, its side and its size. Below
        it the wallet is still readable, and the side and the size have turned into ciphertext. At the bottom the sealed orders gather in a batch, and each batch gives
        one public price.
      </p>
      <canvas ref={canvas} aria-hidden="true" className="absolute inset-0 h-full w-full touch-pan-y" />
    </div>
  )
}
