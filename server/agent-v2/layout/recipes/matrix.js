/**
 * Layout recipe: 2×2 matrix (T8 effort / impact). Em places each item on the
 * axes; A6 sorts items into quadrants, writes the heads and keeps the order
 * fixed: high y on top, low x on the left, so "high" is never at the bottom.
 * The quick-win quadrant (high y, low x) gets the emphasis mark (brick
 * heading and edge) unless `highlight` names another quadrant or "none".
 * The same inputs work for any 2×2 (urgent / important, risk / reward).
 *
 *   { title, x: { label, low, high }, y: { label, low, high },
 *     items: [{ text, x: "low"|"high", y: "low"|"high" }],
 *     highlight?: "top-left" | "top-right" | "bottom-left" | "bottom-right" | "none",
 *     titles?: { "top-left": "Do first", ... } }
 */

import { RADIUS, STROKE } from '../../../../src/canvas-engine/layout/boardTokens.js'
import { boardWidth, capitalize, clean, text } from './parts.js'

export const id = 'matrix'
export const QUADRANTS = ['top-left', 'top-right', 'bottom-left', 'bottom-right']
const ALIASES = { 'quick-wins': 'top-left', 'quick wins': 'top-left' }
const QUADRANT_W = 520
const MAX_ITEMS = 60

const side = (v) => {
  const s = String(v ?? '').trim().toLowerCase()
  if (['low', 'l', '0', 'false', 'left', 'bottom'].includes(s)) return 'low'
  if (['high', 'h', '1', 'true', 'right', 'top'].includes(s)) return 'high'
  return null
}
const axis = (raw, fallback) => ({
  label: clean(raw?.label, 40) || fallback,
  low: clean(raw?.low, 30) || 'low',
  high: clean(raw?.high, 30) || 'high',
})
const escape = word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * One end of an axis in a head: "High impact" from low/high "high" and label
 * "impact". When the end already says the label ("High impact", "Low
 * effort"), it is used as given, so a head never reads "High impact Impact"
 * (A6-589).
 */
export function axisEnd(end, label) {
  const words = String(label || '').trim()
  if (!words) return end
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escape(words)}($|[^\\p{L}\\p{N}])`, 'iu').test(end) ? end : `${end} ${words}`
}

const quadrantOf = (x, y) => `${y === 'high' ? 'top' : 'bottom'}-${x === 'low' ? 'left' : 'right'}`

export function expand(inputs = {}, look) {
  const notes = []
  const title = clean(inputs.title, 120) || 'Matrix'
  const x = axis(inputs.x, 'effort')
  const y = axis(inputs.y, 'impact')
  const items = Array.isArray(inputs.items) ? inputs.items.slice(0, MAX_ITEMS) : []
  if (Array.isArray(inputs.items) && inputs.items.length > MAX_ITEMS) notes.push(`matrix draws the first ${MAX_ITEMS} items.`)
  const sorted = Object.fromEntries(QUADRANTS.map(q => [q, []]))
  for (const item of items) {
    const words = clean(typeof item === 'string' ? item : item?.text)
    if (!words) continue
    const ix = side(item?.x)
    const iy = side(item?.y)
    if (!ix || !iy) { notes.push(`"${words.slice(0, 30)}" needs x and y as "low" or "high"; left it out.`); continue }
    sorted[quadrantOf(ix, iy)].push(words)
  }

  const titles = {}
  for (const [k, v] of Object.entries(inputs.titles && typeof inputs.titles === 'object' ? inputs.titles : {})) {
    const q = ALIASES[k] || k
    if (QUADRANTS.includes(q) && clean(v, 60)) titles[q] = clean(v, 60)
    else notes.push(`titles.${k} is not a quadrant (${QUADRANTS.join(', ')}); ignored it.`)
  }
  const rawHighlight = inputs.highlight === undefined ? 'top-left' : inputs.highlight
  const highlight = rawHighlight === false || rawHighlight === 'none' ? null : (ALIASES[rawHighlight] || rawHighlight)
  if (highlight && !QUADRANTS.includes(highlight)) notes.push(`highlight "${rawHighlight}" is not a quadrant; highlighted none.`)

  const head = (q) => {
    const [vy, hx] = q.split('-')
    const ys = vy === 'top' ? y.high : y.low
    const xs = hx === 'left' ? x.low : x.high
    // The second phrase runs on in sentence case ("High impact, low effort"); an acronym keeps its capitals.
    const second = axisEnd(xs, x.label).replace(/^([A-Z])(?=[a-z])/, c => c.toLowerCase())
    return titles[q] || capitalize(`${axisEnd(ys, y.label)}, ${second}`)
  }
  const quadrant = (q) => {
    const marked = q === highlight
    const name = head(q)
    return {
      type: 'stack',
      key: `quadrant:${q}`,
      name,
      gap: look.space('s'),
      padding: look.space('m'),
      fill: look.fill('surface'),
      radius: RADIUS.m,
      ...(marked ? { stroke: look.emphasis, weight: STROKE.regular } : {}),
      children: [
        text(look, 'heading', name, { kind: 'interface', tone: marked ? look.emphasis : undefined, key: `quadrant:${q}:head` }),
        ...sorted[q].map(words => text(look, 'body', words)),
      ],
    }
  }

  const gap = look.space('m')
  const tree = {
    type: 'stack',
    key: 'board',
    gap,
    padding: look.space('xl'),
    fill: look.fill('paper'),
    children: [
      text(look, 'title', title, { key: 'title' }),
      text(look, 'caption', `${capitalize(y.label)} (up) vs ${x.label} (right)`, { kind: 'interface', key: 'axes' }),
      // The quadrant heads name both ends of both axes; the caption says which way is up.
      { type: 'multiples', key: 'quadrants', name: `${title} quadrants`, columns: 2, gap, children: QUADRANTS.map(quadrant) },
    ],
  }
  return { tree, label: title, width: boardWidth(4, 2, QUADRANT_W, gap, look.space('xl')), links: [], notes }
}
