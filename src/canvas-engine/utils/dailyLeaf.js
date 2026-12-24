/**
 * The calendar leaf a new daily board opens with: an A6 card (340×480) drawn
 * like a tear-off desk calendar page for the board's date. It is made of
 * ordinary shapes (card, tear line, four text lines) grouped together, so the
 * person can move it, edit it, ungroup it or delete it like anything else.
 *
 * Writing is serif (day number, weekday); structure is sans (month, week).
 */

const INK = 'rgba(0,0,0,0.85)'
const MUTED = 'rgba(0,0,0,0.45)'
const HAIRLINE = 'rgba(0,0,0,0.10)'

export const LEAF_W = 340
export const LEAF_H = 480
/** Top-left of the leaf on a fresh board: two 80px grid cells in from the origin. */
export const LEAF_ORIGIN = { x: 160, y: 160 }

/** @returns {Date | null} UTC midnight for a YYYY-MM-DD string, else null. */
export function parseBoardDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ''))
  if (!m) return null
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  // Reject roll-overs like 2026-02-31.
  if (date.getUTCMonth() !== Number(m[2]) - 1 || date.getUTCDate() !== Number(m[3])) return null
  return date
}

/** ISO 8601 week number and its year (weeks start Monday; week 1 holds Jan 4). */
export function isoWeek(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const day = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - day)
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1)
  return { week: Math.ceil(((d - yearStart) / 86400000 + 1) / 7), year: d.getUTCFullYear() }
}

/** @returns {{ month: string, day: string, weekday: string, week: string } | null} */
export function dailyLeafText(value) {
  const date = parseBoardDate(value)
  if (!date) return null
  const fmt = (opts) => date.toLocaleDateString('en-US', { timeZone: 'UTC', ...opts })
  const { week, year } = isoWeek(date)
  return {
    month: fmt({ month: 'long' }),
    day: String(date.getUTCDate()),
    weekday: fmt({ weekday: 'long' }),
    week: `Week ${week} · ${year}`,
  }
}

/**
 * Shapes for the leaf, ready for store.addShape (group them afterwards).
 * @param {string} value YYYY-MM-DD
 * @param {{ x: number, y: number }} [origin]
 * @returns {object[]} [] when the date is not valid
 */
export function dailyLeafShapes(value, origin = LEAF_ORIGIN) {
  const text = dailyLeafText(value)
  if (!text) return []
  const { x, y } = origin
  const line = (props) => ({
    type: 'text',
    x,
    w: LEAF_W,
    props: { color: INK, textAlign: 'center', lineHeight: 1, ...props },
  })
  return [
    {
      type: 'primitive',
      x,
      y,
      w: LEAF_W,
      h: LEAF_H,
      props: { geo: 'rectangle', fill: '#FFFFFF', stroke: HAIRLINE, strokeWidth: 1, borderRadius: 6 },
      meta: { dailyLeaf: 'card' },
    },
    {
      // Tear line near the top edge, like the perforation on a desk calendar.
      type: 'line',
      x,
      y: y + 20,
      w: LEAF_W,
      h: 1,
      props: {
        points: [{ x: 0, y: 0 }, { x: LEAF_W, y: 0 }],
        spline: 'line',
        color: HAIRLINE,
        strokeWidth: 1,
        dash: 'dashed',
      },
      meta: { dailyLeaf: 'tear' },
    },
    {
      ...line({ content: text.month, fontFamily: 'sans', fontSize: 14, fontWeight: 500, color: MUTED, letterSpacing: 0.16, textTransform: 'uppercase' }),
      y: y + 64,
      h: 14,
      meta: { dailyLeaf: 'month' },
    },
    {
      ...line({ content: text.day, fontFamily: 'serif', fontSize: 200 }),
      y: y + 86,
      h: 200,
      meta: { dailyLeaf: 'day' },
    },
    {
      ...line({ content: text.weekday, fontFamily: 'serif', fontSize: 32 }),
      y: y + 336,
      h: 32,
      meta: { dailyLeaf: 'weekday' },
    },
    {
      ...line({ content: text.week, fontFamily: 'sans', fontSize: 12, color: MUTED, letterSpacing: 0.12, textTransform: 'uppercase' }),
      y: y + LEAF_H - 40,
      h: 12,
      meta: { dailyLeaf: 'week' },
    },
  ]
}
