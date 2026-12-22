import { useMemo } from 'react'

/** A small picture drawn from an address: a mirrored 5 × 5 grid in a colour of its own. The same address, the same picture. */
export function AccountAvatar({ address, size = 24 }: { address?: string | null; size?: number }) {
  const { cells, hue } = useMemo(() => {
    let h = 2166136261
    const text = (address ?? '').toLowerCase()
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0
    const bits: boolean[] = []
    let x = h || 1
    for (let i = 0; i < 15; i++) {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0
      bits.push((x >>> 16) % 2 === 0)
    }
    return { cells: bits, hue: h % 360 }
  }, [address])

  if (!address) {
    return <span aria-hidden className="inline-block rounded-md bg-white/[0.08]" style={{ width: size, height: size }} />
  }
  const fill = `hsl(${hue} 55% 52%)`
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 5 5" className="rounded-md" style={{ background: `hsl(${hue} 40% 92%)` }} shapeRendering="crispEdges">
      {cells.map((on, i) => {
        if (!on) return null
        const col = i % 3
        const row = Math.floor(i / 3)
        return (
          <g key={i}>
            <rect x={col} y={row} width="1" height="1" fill={fill} />
            {col < 2 && <rect x={4 - col} y={row} width="1" height="1" fill={fill} />}
          </g>
        )
      })}
    </svg>
  )
}
