// @vitest-environment node
// The landing page and the docs tell docs/DESIGN.md's facts in user words. This keeps the two from drifting apart where
// a drift would be a wrong promise: the list of ways out, and a few words the page must never use.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as protocol from './protocol'
import { FAILURES, FAQ, GLOSSARY, SEALED_ROWS } from './protocol'

const design = readFileSync(resolve(__dirname, '../../../docs/DESIGN.md'), 'utf8')

/** The body rows of the first table under a `## heading`, without its header and separator rows. */
function tableRows(markdown: string, heading: string): string[][] {
  const lines = markdown.split('\n')
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`)
  if (start < 0) throw new Error(`docs/DESIGN.md has no section "${heading}"`)
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => /^#{1,6} /.test(l))
  const rows = (end < 0 ? rest : rest.slice(0, end)).filter((l) => l.trim().startsWith('|'))
  return rows
    .filter((l) => !/^\|[\s:|-]+\|?$/.test(l.trim()))
    .slice(1)
    .map((l) =>
      l
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((c) => c.trim()),
    )
}

/** Every string the module exports, however deep. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out))
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => strings(v, out))
  return out
}

const all = strings(protocol)

describe('protocol content', () => {
  it('lists a way out for every row of "If something stops" in docs/DESIGN.md', () => {
    const rows = tableRows(design, 'If something stops')
    expect(rows.length).toBeGreaterThan(0)
    expect(FAILURES).toHaveLength(rows.length)
    for (const f of FAILURES) {
      expect(f.failure.trim()).not.toBe('')
      expect(f.wayOut.trim()).not.toBe('')
    }
  })

  it('says what is not solved where the design says so', () => {
    const rows = tableRows(design, 'If something stops')
    rows.forEach(([, wayOut], i) => {
      expect(/not solved/i.test(FAILURES[i].wayOut), `row ${i + 1}: ${FAILURES[i].failure}`).toBe(/not solved/i.test(wayOut))
    })
  })

  it('never calls the code audited or secure', () => {
    expect(all.length).toBeGreaterThan(50)
    for (const s of all) expect(s).not.toMatch(/\baudit(ed)?\b|\bunaudited\b|\bsecure\b/i)
  })

  it('never says a vote cannot be shown or sold', () => {
    for (const s of all) expect(s).not.toMatch(/cannot be (shown|sold)/i)
  })

  it('says who can read a ballot and a forecast', () => {
    const ballot = SEALED_ROWS.find((r) => /vote in the sealed court/i.test(r.value))
    expect(ballot?.who).toBe('The voter, and anyone the voter chooses to show it to')
    expect(SEALED_ROWS.some((r) => /forecast/i.test(r.value) && r.kind === 'sealed')).toBe(true)
    expect(SEALED_ROWS.some((r) => /crowd forecast/i.test(r.value) && r.kind === 'opens')).toBe(true)
  })

  it('scores a forecast against the pot’s prior, never against a price', () => {
    for (const s of all) {
      expect(s).not.toMatch(/baseline/i)
      expect(s).not.toMatch(/price (was )?when it was sent|price at the moment (it|a forecast) was sent/i)
    }
    expect(all.some((s) => s.includes('against the pot’s prior'))).toBe(true)
  })

  it('does not promise a refund for orders that are waiting when trading ends', () => {
    const row = FAILURES.find((f) => /orders that have not cleared/i.test(f.failure))
    expect(row?.wayOut).toMatch(/^They still trade\./)
    expect(row?.wayOut).toContain('void it after one day')
  })

  it('gives a price feed the long delay, and only the pots’ seed the short one', () => {
    const governor = GLOSSARY.find((g) => g.term === 'Governor')?.meaning ?? ''
    expect(governor).toContain('7 days for a change of resolvers, price feeds, keys or ownership')
    expect(governor).toContain('72 hours for putting the pots’ seed into a pot')
  })

  it('explains the words the new screens use', () => {
    const terms = GLOSSARY.map((g) => g.term)
    for (const term of ['Dispute', 'Second vote', 'Evidence pot', 'Sealed forecast', 'Crowd forecast', 'Prior', 'Governor', 'Guardian', 'Sealed court', 'INVALID']) {
      expect(terms).toContain(term)
    }
    expect(new Set(terms).size).toBe(terms.length)
    expect(new Set(FAQ.map((f) => f.q)).size).toBe(FAQ.length)
  })
})
