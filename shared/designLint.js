/**
 * Design lint: a tool-agnostic check of how a finished board area looks.
 *
 * Input is a flat list of plain boxes in absolute board coordinates:
 *   { id, kind, parent, x, y, w, h, text, fontSize, fontWeight, fill, stroke, textColor, grows }
 * kind is 'sticky' | 'text' | 'shape' | 'frame' | 'line' | 'connector'.
 * parent is the id of the frame or section that holds the box, or null.
 * grows: true means the tool sizes the box to its text, so text cannot overflow it.
 *
 * Output is { score, checks, metrics }. Pure, no DOM, no deps, deterministic:
 * the same boxes give the same result, so Em can run it inside every edit
 * receipt and A6 can be compared with Figma and Miro on the same rules.
 * Adapters that build the boxes live in shared/designLintAdapters.js.
 */

/**
 * Penalty per finding and the most one rule can take off the score.
 * Score = 100 minus the sum of capped penalties, clamped to 0–100.
 */
export const DESIGN_LINT_WEIGHTS = Object.freeze({
  overlap: { each: 8, cap: 40 },
  outside: { each: 8, cap: 32 },
  contrast: { each: 6, cap: 30 },
  textFit: { each: 5, cap: 25 },
  spacing: { each: 4, cap: 20 },
  alignment: { each: 3, cap: 15 },
  sizeConsistency: { each: 3, cap: 15 },
  typeScale: { each: 4, cap: 12 },
  slotAlignment: { each: 3, cap: 12 },
  orphanRow: { each: 3, cap: 6 },
  groupGap: { each: 4, cap: 16 },
  density: { each: 4, cap: 16 },
})

export const DESIGN_LINT_RULES = Object.freeze(Object.keys(DESIGN_LINT_WEIGHTS))

const KINDS = new Set(['sticky', 'text', 'shape', 'frame', 'line', 'connector'])
const STROKES = new Set(['line', 'connector'])
const OVERLAP_TOLERANCE = 2 // px of shared edge that does not count as overlap
const OUTSIDE_TOLERANCE = 1
const NEAR_MISS_MIN = 1
const NEAR_MISS_MAX = 6
const SPACING_CV_LIMIT = 0.3
const MAX_FONT_SIZES = 4
const CHAR_WIDTH = 0.55
const LINE_HEIGHT = 1.3
const PADDING = { sticky: 16, shape: 12, text: 0, frame: 0 }
const SLOT_TOLERANCE = 4
const SET_SIZE_SPREAD = 0.15
const GROUP_GAP_RATIO = 1.5
const DENSITY_WARN = 0.62
const DENSITY_ERROR = 0.75
const MAX_SCAN_ITEMS = 9
const ROOT = '\u0000root'

const num = value => (Number.isFinite(Number(value)) ? Number(value) : null)
const round1 = value => Math.round(value * 10) / 10
const round2 = value => Math.round(value * 100) / 100

/** The box kind, or 'shape' when it is missing or unknown. */
function boxKind(raw) {
  return KINDS.has(raw?.kind) ? raw.kind : 'shape'
}

/** The box id as a string, or a name made from its place in the list. */
function boxId(raw, index) {
  return raw?.id != null ? String(raw.id) : `item-${index}`
}

/** The parent id as a string, or null when there is none. */
function boxParent(raw) {
  return raw?.parent != null && raw.parent !== '' ? String(raw.parent) : null
}

/** Position and size as numbers: 0 when unreadable, and never a negative size. */
function boxGeometry(raw) {
  return {
    x: num(raw?.x) ?? 0,
    y: num(raw?.y) ?? 0,
    w: Math.max(0, num(raw?.w) ?? 0),
    h: Math.max(0, num(raw?.h) ?? 0),
  }
}

/** A string field of the box, or the fallback when it is not a string. */
function stringField(raw, key, fallback) {
  return typeof raw?.[key] === 'string' ? raw[key] : fallback
}

/** Font weight as a number: 'bold' is 700, anything unreadable is 400. */
function boxFontWeight(raw) {
  return num(raw?.fontWeight) ?? (raw?.fontWeight === 'bold' ? 700 : 400)
}

function normalize(raw, index) {
  const kind = boxKind(raw)
  return {
    id: boxId(raw, index),
    kind,
    parent: boxParent(raw),
    ...boxGeometry(raw),
    text: stringField(raw, 'text', ''),
    fontSize: num(raw?.fontSize),
    fontWeight: boxFontWeight(raw),
    fill: stringField(raw, 'fill', null),
    stroke: stringField(raw, 'stroke', null),
    textColor: stringField(raw, 'textColor', null),
    grows: raw?.grows === true,
  }
}

const right = b => b.x + b.w
const bottom = b => b.y + b.h
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
const byPosition = (a, b) => a.y - b.y || a.x - b.x || byId(a, b)

function intersection(a, b) {
  const w = Math.min(right(a), right(b)) - Math.max(a.x, b.x)
  const h = Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y)
  return { w, h }
}

function contains(outer, inner) {
  return inner.x >= outer.x && inner.y >= outer.y && right(inner) <= right(outer) && bottom(inner) <= bottom(outer)
}

function inArea(item, area) {
  if (!area) return true
  const { w, h } = intersection(item, area)
  return w > 0 && h > 0
}

// ── Color ──────────────────────────────────────────────────────────────────

const NAMED_COLORS = {
  white: [255, 255, 255], black: [0, 0, 0], red: [255, 0, 0], green: [0, 128, 0], blue: [0, 0, 255],
  yellow: [255, 255, 0], orange: [255, 165, 0], gray: [128, 128, 128], grey: [128, 128, 128],
}

/** Parse #rgb, #rgba, #rrggbb, #rrggbbaa, rgb(), rgba() and a few names into [r, g, b, a]. */
/** #rgb, #rgba, #rrggbb or #rrggbbaa as [r, g, b, a]; null for other lengths. */
function parseHex(digitsIn) {
  let digits = digitsIn
  if (digits.length === 3 || digits.length === 4) digits = [...digits].map(d => d + d).join('')
  if (digits.length !== 6 && digits.length !== 8) return null
  const channel = i => parseInt(digits.slice(i, i + 2), 16)
  return [channel(0), channel(2), channel(4), digits.length === 8 ? channel(6) / 255 : 1]
}

/** The alpha part of rgb()/rgba(): 1 when missing, a percent or a number. */
function rgbAlpha(part) {
  if (part == null) return 1
  return part.endsWith('%') ? parseFloat(part) / 100 : parseFloat(part)
}

/** The inside of rgb()/rgba() as [r, g, b, a], clamped; null when unreadable. */
function parseRgb(inside) {
  const parts = inside.split(/[\s,/]+/).filter(Boolean)
  if (parts.length < 3) return null
  const channels = parts.slice(0, 3).map(p => (p.endsWith('%') ? parseFloat(p) * 2.55 : parseFloat(p)))
  let alpha = rgbAlpha(parts[3])
  if (channels.some(c => !Number.isFinite(c)) || !Number.isFinite(alpha)) return null
  alpha = Math.min(1, Math.max(0, alpha))
  return [...channels.map(c => Math.min(255, Math.max(0, c))), alpha]
}

export function parseColor(value) {
  if (typeof value !== 'string') return null
  const text = value.trim().toLowerCase()
  if (!text || text === 'none' || text === 'transparent') return null
  if (NAMED_COLORS[text]) return [...NAMED_COLORS[text], 1]
  const hex = text.match(/^#([0-9a-f]{3,8})$/)
  if (hex) return parseHex(hex[1])
  const rgb = text.match(/^rgba?\(([^)]+)\)$/)
  if (rgb) return parseRgb(rgb[1])
  return null
}

function over(top, base) {
  const a = top[3]
  return [0, 1, 2].map(i => top[i] * a + base[i] * (1 - a)).concat(1)
}

function luminance([r, g, b]) {
  const linear = v => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

/** WCAG 2 contrast ratio of two opaque [r, g, b] colors. */
export function contrastRatio(fg, bg) {
  const l1 = luminance(fg)
  const l2 = luminance(bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

// ── Rules ──────────────────────────────────────────────────────────────────

/**
 * Text that grows to fit (grows: true) often comes with a stored height that
 * is only the tool's guess (Miro exports 45px for one 16px line). For overlap,
 * use the height the text needs instead (lines × font size × 1.3, centred in
 * the stored box), never taller than the stored box.
 */
function inkBox(box) {
  if (box.kind !== 'text' || !box.grows || !box.fontSize || !box.text.trim() || box.w <= 0) return box
  const lines = box.text.trim().split('\n')
    .reduce((sum, para) => sum + Math.max(1, Math.ceil((para.length * box.fontSize * CHAR_WIDTH) / box.w)), 0)
  const need = lines * box.fontSize * LINE_HEIGHT
  if (need >= box.h) return box
  return { ...box, y: box.y + (box.h - need) / 2, h: need }
}

/**
 * Overlap: two boxes with the same parent cover each other by more than 2px
 * each way. A child inside its own frame is not a sibling, so it never counts,
 * and neither does a box sitting on a backdrop (see findBackdrops). Lines and
 * connectors are skipped. A text box that sits wholly inside a sibling sticky
 * or shape is treated as a label on a card and skipped too.
 */
function checkOverlap(groups) {
  const out = []
  for (const siblings of groups.values()) {
    const boxes = siblings.filter(b => !STROKES.has(b.kind) && b.w > 0 && b.h > 0)
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i]
        const b = boxes[j]
        const { w, h } = intersection(inkBox(a), inkBox(b))
        if (w <= OVERLAP_TOLERANCE || h <= OVERLAP_TOLERANCE) continue
        const label = (t, card) => t.kind === 'text' && card.kind !== 'text' && card.kind !== 'frame' && contains(card, t)
        if (label(a, b) || label(b, a)) continue
        out.push({
          rule: 'overlap',
          severity: 'error',
          ids: [a.id, b.id].sort(),
          message: `${a.id} and ${b.id} overlap by ${Math.round(w)}×${Math.round(h)}px.`,
        })
      }
    }
  }
  return out
}

/**
 * Backdrops: on whiteboards stickies often sit on a big rectangle (a quadrant
 * or lane background) without being parented to it. A box that lies at least
 * 90% inside a sibling shape or frame that is half as big again, whose own
 * text is blank or a short one-line heading, belongs to that backdrop: the
 * smallest such backdrop becomes its effective parent, so it is grouped,
 * spacing-checked, edge-checked and contrast-checked against it, and is not
 * an overlap with it. A sticky half off a shape stays an overlap.
 */
/** A shape or frame with no text, or a short one-line label, that other boxes can sit on. */
function isBackdrop(b) {
  return (b.kind === 'shape' || b.kind === 'frame')
    && b.w > 0 && b.h > 0
    && (!b.text.trim() || (b.text.trim().length <= 60 && !b.text.trim().includes('\n')))
}

/** Boxes by the id of the frame or section that holds them (ROOT for none), in list order. */
function byParent(items) {
  const groups = new Map()
  for (const item of items) {
    const key = item.parent ?? ROOT
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  return groups
}

/** Whether backdrop b can hold item: bigger in both sides, 1.5× its area, covering 90% of it. */
function holds(b, item, area) {
  if (b === item || b.w < item.w || b.h < item.h || b.w * b.h < 1.5 * area) return false
  const { w, h } = intersection(item, b)
  return w > 0 && h > 0 && (w * h) / area >= 0.9
}

/** The smallest backdrop that holds the item (ties go to the smaller id), or null. */
function tightestBackdrop(item, backdrops) {
  const area = item.w * item.h
  let best = null
  for (const b of backdrops) {
    if (!holds(b, item, area)) continue
    if (!best || b.w * b.h < best.w * best.h || (b.w * b.h === best.w * best.h && b.id < best.id)) best = b
  }
  return best
}

function findBackdrops(items) {
  const assigned = new Map()
  for (const siblings of byParent(items).values()) {
    const backdrops = siblings.filter(isBackdrop)
    if (!backdrops.length) continue
    for (const item of siblings) {
      if (STROKES.has(item.kind) || item.w <= 0 || item.h <= 0) continue
      const best = tightestBackdrop(item, backdrops)
      if (best) assigned.set(item.id, best.id)
    }
  }
  return assigned
}

/** Outside: a child that sticks out past the edge of the frame or section that holds it. */
function checkOutside(items, index) {
  const out = []
  for (const child of items) {
    if (!child.parent || STROKES.has(child.kind)) continue
    const parent = index.get(child.parent)
    if (!parent || parent.w <= 0 || parent.h <= 0) continue
    const spill = Math.max(
      parent.x - child.x,
      parent.y - child.y,
      right(child) - right(parent),
      bottom(child) - bottom(parent),
    )
    if (spill <= OUTSIDE_TOLERANCE) continue
    out.push({
      rule: 'outside',
      severity: 'error',
      ids: [child.id, parent.id],
      message: `${child.id} sticks ${Math.round(spill)}px out of ${parent.id}.`,
    })
  }
  return out
}

/**
 * Alignment: sibling left edges or top edges that are 1–6px apart. Exactly
 * equal edges are aligned and far-apart edges are a choice; a few pixels off
 * is a near miss that reads as sloppy. Edges are chained into clusters (each
 * step ≤ 6px) so one ragged column is one finding, not one per pair.
 */
function checkAlignment(groups) {
  const out = []
  for (const siblings of groups.values()) {
    const boxes = siblings.filter(b => !STROKES.has(b.kind))
    for (const [edge, key] of [['left', 'x'], ['top', 'y']]) {
      const sorted = [...boxes].sort((a, b) => a[key] - b[key] || byId(a, b))
      let cluster = []
      const flush = () => {
        if (cluster.length > 1) {
          const values = cluster.map(b => b[key])
          const spread = Math.max(...values) - Math.min(...values)
          if (spread >= NEAR_MISS_MIN) {
            out.push({
              rule: 'alignment',
              severity: 'warn',
              ids: cluster.map(b => b.id).sort(),
              message: `${edge} edges almost line up (${round1(spread)}px apart): ${cluster.map(b => b.id).sort().join(', ')}.`,
            })
          }
        }
        cluster = []
      }
      for (const box of sorted) {
        const last = cluster[cluster.length - 1]
        if (last && box[key] - last[key] > NEAR_MISS_MAX) flush()
        cluster.push(box)
      }
      flush()
    }
  }
  return out
}

/** Group boxes into rows (axis 'x') or columns (axis 'y'): their cross-axis extents overlap by half. */
function lines(boxes, axis) {
  const cross = axis === 'x' ? ['y', 'h'] : ['x', 'w']
  const sorted = [...boxes].sort((a, b) => a[cross[0]] - b[cross[0]] || a[axis] - b[axis] || byId(a, b))
  const result = []
  const used = new Set()
  for (const seed of sorted) {
    if (used.has(seed.id)) continue
    const line = [seed]
    used.add(seed.id)
    for (const other of sorted) {
      if (used.has(other.id)) continue
      const shared = Math.min(seed[cross[0]] + seed[cross[1]], other[cross[0]] + other[cross[1]])
        - Math.max(seed[cross[0]], other[cross[0]])
      if (shared >= 0.5 * Math.min(seed[cross[1]], other[cross[1]])) {
        line.push(other)
        used.add(other.id)
      }
    }
    if (line.length >= 3) result.push(line.sort((a, b) => a[axis] - b[axis] || byId(a, b)))
  }
  return result
}

/**
 * Something else (a label, a divider, a heading) sits in the gap between two
 * neighbours, so the gap is spoken for: not a hole and not part of the rhythm.
 */
function gapOccupied(a, b, axis, siblings) {
  const cross = axis === 'x' ? ['y', 'h'] : ['x', 'w']
  const size = axis === 'x' ? 'w' : 'h'
  const lo = a[axis] + a[size]
  const hi = b[axis]
  const crossLo = Math.min(a[cross[0]], b[cross[0]])
  const crossHi = Math.max(a[cross[0]] + a[cross[1]], b[cross[0]] + b[cross[1]])
  return siblings.some(o => {
    if (o === a || o === b) return false
    const oLo = o[axis]
    const oHi = o[axis] + Math.max(o[size], 1)
    const cLo = o[cross[0]]
    const cHi = o[cross[0]] + Math.max(o[cross[1]], 1)
    return oLo < hi && oHi > lo && cLo < crossHi && cHi > crossLo
  })
}

const median = values => {
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

function cv(values) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  if (mean <= 0) return 0
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length
  return Math.sqrt(variance) / mean
}

/**
 * Spacing rhythm: in each row and column of three or more siblings, the gaps
 * between neighbours should repeat. A gap that fits one or two missing items
 * at the row's own pitch is a hole (something was moved out). A gap with room
 * for more than two items splits the row into two groups on purpose. Inside
 * each group, a coefficient of variation over 0.3 (or more than 4px spread
 * between touching items) is uneven rhythm. Text and boxes are measured
 * apart: an axis label beside tiled quadrants is not part of their rhythm.
 * A gap with something else in it (a label, a divider) is spoken for: it
 * splits the row like a group break instead of counting as a hole.
 */
/** The hole in one row or column, if one or two items would fit it, and the runs of gaps between breaks. */
function gapRuns(gaps, occupied, typical, pitch) {
  const segments = [[]]
  let hole = null
  gaps.forEach((gap, i) => {
    if (occupied[i]) {
      segments.push([])
      return
    }
    const missing = pitch > 0 ? (gap - typical) / pitch : 0
    const slots = Math.round(missing)
    if (typical >= 0 && gap > typical + 8 && slots >= 1 && slots <= 2 && Math.abs(missing - slots) <= 0.25) {
      hole = hole || { gap, i, slots }
    } else if (pitch > 0 && missing > 2.25) {
      segments.push([])
      return
    }
    segments[segments.length - 1].push(gap)
  })
  return { hole, segments }
}

/** Findings for one row (axis x) or column (axis y) of siblings. */
function lineSpacing(line, axis, siblings, metrics) {
  const size = axis === 'x' ? 'w' : 'h'
  const direction = axis === 'x' ? 'row' : 'column'
  const gaps = []
  for (let i = 1; i < line.length; i += 1) gaps.push(line[i][axis] - (line[i - 1][axis] + line[i - 1][size]))
  if (gaps.some(g => g < 0)) return [] // a stack, not a row; overlap reports it
  const occupied = gaps.map((_, i) => gapOccupied(line[i], line[i + 1], axis, siblings))
  const free = gaps.filter((_, i) => !occupied[i])
  if (!free.length) return []
  // Lower median: with few gaps a single hole must not drag the norm up.
  const typical = [...free].sort((a, b) => a - b)[Math.floor((free.length - 1) / 2)]
  const pitch = median(line.map(b => b[size])) + typical
  const { hole, segments } = gapRuns(gaps, occupied, typical, pitch)
  if (hole) {
    return [{
      rule: 'spacing',
      severity: 'warn',
      ids: [line[hole.i].id, line[hole.i + 1].id],
      message: `Hole in a ${direction}: a ${Math.round(hole.gap)}px gap between ${line[hole.i].id} and ${line[hole.i + 1].id} where ${hole.slots === 1 ? 'one item' : 'two items'} would fit; the rest are ${Math.round(typical)}px.`,
    }]
  }
  const ids = line.map(b => b.id)
  const out = []
  for (const seg of segments) {
    if (seg.length < 2) continue
    const variation = cv(seg)
    metrics.spacingCv.push(round2(variation))
    const mean = seg.reduce((a, b) => a + b, 0) / seg.length
    const spread = Math.max(...seg) - Math.min(...seg)
    const uneven = mean < 2 ? spread > 4 : variation > SPACING_CV_LIMIT && spread > 4
    if (!uneven) continue
    out.push({
      rule: 'spacing',
      severity: 'warn',
      ids,
      message: `Uneven gaps in a ${direction} (${seg.map(g => Math.round(g)).join(', ')}px; variation ${round2(variation)}).`,
    })
  }
  return out
}

function checkSpacing(groups, metrics) {
  const out = []
  for (const siblings of groups.values()) {
    const boxes = siblings.filter(b => !STROKES.has(b.kind) && b.kind !== 'frame' && b.w > 0 && b.h > 0)
    const classes = [boxes.filter(b => b.kind === 'text'), boxes.filter(b => b.kind !== 'text')]
    for (const [axis, members] of [['x', classes[0]], ['x', classes[1]], ['y', classes[0]], ['y', classes[1]]]) {
      for (const line of lines(members, axis)) out.push(...lineSpacing(line, axis, siblings, metrics))
    }
  }
  return out
}

/**
 * Size consistency: stickies, shapes or frames of one kind in one group should
 * share a size. When most of them share one, the others that are close to it
 * (within 0.6–1.6×, so not a deliberate hero) are flagged. When three or more
 * all differ with no common size, the group is flagged once.
 */
function checkSizes(groups) {
  const out = []
  const close = (a, b) => Math.abs(a.w - b.w) <= 2 && Math.abs(a.h - b.h) <= 2
  for (const siblings of groups.values()) {
    for (const kind of ['sticky', 'shape', 'frame']) {
      const boxes = siblings.filter(b => b.kind === kind && b.w > 0 && b.h > 0).sort(byPosition)
      if (boxes.length < 3) continue
      const clusters = []
      for (const box of boxes) {
        const home = clusters.find(c => close(c[0], box))
        if (home) home.push(box)
        else clusters.push([box])
      }
      if (clusters.length === 1) continue
      clusters.sort((a, b) => b.length - a.length)
      const main = clusters[0]
      if (main.length === clusters[1].length && main.length === 1) {
        out.push({
          rule: 'sizeConsistency',
          severity: 'warn',
          ids: boxes.map(b => b.id).sort(),
          message: `${boxes.length} ${kind} items in one group all have different sizes.`,
        })
        continue
      }
      if (main.length * 2 < boxes.length) continue
      const ref = main[0]
      const outliers = clusters.slice(1).flat().filter(b => {
        const rw = b.w / ref.w
        const rh = b.h / ref.h
        return rw >= 0.6 && rw <= 1.6 && rh >= 0.6 && rh <= 1.6
      })
      if (!outliers.length) continue
      out.push({
        rule: 'sizeConsistency',
        severity: 'warn',
        ids: outliers.map(b => b.id).sort(),
        message: `${outliers.map(b => b.id).sort().join(', ')} ${outliers.length === 1 ? 'is' : 'are'} nearly but not quite ${Math.round(ref.w)}×${Math.round(ref.h)} like the other ${kind} items.`,
      })
    }
  }
  return out
}

/**
 * Type scale: more than four font sizes in the area is a weak scale. A heading
 * (a short, single-line text box that is bold or the first text in its group)
 * must be larger than the body text (text boxes of 40+ characters) beside it.
 */
function checkTypeScale(items, groups, metrics) {
  const out = []
  const sized = items.filter(b => b.text.trim() && b.fontSize)
  const sizes = [...new Set(sized.map(b => round1(b.fontSize)))].sort((a, b) => a - b)
  metrics.fontSizes = sizes
  if (sizes.length > MAX_FONT_SIZES) {
    out.push({
      rule: 'typeScale',
      severity: 'warn',
      ids: sized.map(b => b.id).sort(),
      message: `${sizes.length} font sizes (${sizes.join(', ')}px); keep it to ${MAX_FONT_SIZES} or fewer.`,
    })
  }
  for (const siblings of groups.values()) {
    const texts = siblings.filter(b => b.kind === 'text' && b.text.trim() && b.fontSize).sort(byPosition)
    if (texts.length < 2) continue
    const short = b => b.text.trim().length <= 80 && !b.text.includes('\n')
    const headings = texts.filter((b, i) => short(b) && (b.fontWeight >= 600 || i === 0))
    const body = texts.filter(b => !headings.includes(b) && b.text.trim().length >= 40)
    if (!body.length) continue
    const bodySize = median(body.map(b => b.fontSize))
    for (const heading of headings) {
      if (heading.fontSize > bodySize) continue
      out.push({
        rule: 'typeScale',
        severity: 'warn',
        ids: [heading.id, ...body.map(b => b.id)].sort(),
        message: `Heading ${heading.id} is ${heading.fontSize}px, not larger than the ${bodySize}px body text.`,
      })
    }
  }
  return out
}

/**
 * Contrast: WCAG ratio of the text color on the box fill, or on the nearest
 * parent fill when the box is see-through, or on the board background. Needs
 * 4.5:1, or 3:1 for text 24px and up (or bold 18.66px and up). Boxes with no
 * known text color (the tool picks one for the fill) are skipped and counted.
 */
function checkContrast(items, index, opts, metrics) {
  const out = []
  const board = parseColor(opts.background) || [255, 255, 255, 1]
  const backdrop = item => {
    const chain = []
    let cur = item
    const seen = new Set()
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id)
      chain.push(cur)
      cur = cur.parent ? index.get(cur.parent) : null
    }
    let color = [board[0], board[1], board[2], 1]
    for (const layer of chain.reverse()) {
      if (layer.kind === 'text') continue
      const fill = parseColor(layer.fill)
      if (fill) color = over(fill, color)
    }
    return color
  }
  let min = null
  for (const item of items) {
    if (!item.text.trim() || STROKES.has(item.kind) || item.kind === 'frame') continue
    const fg = parseColor(item.textColor)
    if (!fg) {
      metrics.contrastSkipped += 1
      continue
    }
    const bg = backdrop(item)
    const ratio = contrastRatio(over(fg, bg), bg)
    min = min == null ? ratio : Math.min(min, ratio)
    const size = item.fontSize ?? 14
    const large = size >= 24 || (item.fontWeight >= 700 && size >= 18.66)
    const need = large ? 3 : 4.5
    if (ratio >= need) continue
    out.push({
      rule: 'contrast',
      severity: 'error',
      ids: [item.id],
      message: `${item.id} text contrast is ${round2(ratio)}:1; needs ${need}:1.`,
    })
  }
  metrics.minContrast = min == null ? null : round2(min)
  return out
}

/**
 * Text fit: a rough guess that the text needs more room than the box has.
 * Each character is about 0.55 × font size wide and each line 1.3 × font size
 * tall, inside the kind's padding. Boxes that grow to fit their text are skipped.
 */
function checkTextFit(items) {
  const out = []
  for (const item of items) {
    const text = item.text.trim()
    if (!text || !item.fontSize || item.grows || STROKES.has(item.kind) || item.kind === 'frame') continue
    if (item.w <= 0 || item.h <= 0) continue
    const pad = PADDING[item.kind] ?? 0
    const innerW = Math.max(1, item.w - 2 * pad)
    const innerH = Math.max(1, item.h - 2 * pad)
    const charW = item.fontSize * CHAR_WIDTH
    const needed = text.split('\n').reduce((sum, para) => sum + Math.max(1, Math.ceil((para.length * charW) / innerW)), 0)
    const fits = Math.max(1, Math.floor(innerH / (item.fontSize * LINE_HEIGHT)))
    const longest = Math.max(...text.split(/\s+/).map(word => word.length)) * charW
    if (needed <= fits && longest <= innerW) continue
    out.push({
      rule: 'textFit',
      severity: 'warn',
      ids: [item.id],
      message: longest > innerW
        ? `${item.id}: a word is wider than the box at ${item.fontSize}px.`
        : `${item.id}: text needs about ${needed} lines at ${item.fontSize}px; the box holds ${fits}.`,
    })
  }
  return out
}

// ── Principle 6: small multiples share one template ───────────────────────

/** Children in reading order: top to bottom, and left to right on one line. */
function readingOrder(boxes) {
  return [...boxes].sort((a, b) => (Math.abs(a.y - b.y) <= SLOT_TOLERANCE ? a.x - b.x : a.y - b.y) || byId(a, b))
}

/**
 * Sets: three or more same-kind siblings (not text or lines) of similar size,
 * each within 15% of the set's median width and height (a button, a divider
 * row and a field stacked in a form are not one set). They read as
 * members of one set: a row of cards, a grid of stickies. Unequal sizes inside
 * a set are left to sizeConsistency so they are not counted twice.
 */
function findSets(groups) {
  const sets = []
  for (const siblings of groups.values()) {
    for (const kind of ['sticky', 'shape', 'frame']) {
      const boxes = siblings.filter(b => b.kind === kind && b.w > 0 && b.h > 0)
      if (boxes.length < 3) continue
      const mw = median(boxes.map(b => b.w))
      const mh = median(boxes.map(b => b.h))
      const near = (v, m) => v / m >= 1 - SET_SIZE_SPREAD && v / m <= 1 + SET_SIZE_SPREAD
      const members = boxes.filter(b => near(b.w, mw) && near(b.h, mh))
      if (members.length >= 3) sets.push(readingOrder(members))
    }
  }
  return sets
}

/**
 * Slot alignment: members of a set should share one template, so their inner
 * slots line up. Each member's children are read in order; the first child
 * (the heading) must sit at the same offset from the member's top in every
 * member, and when three or more members have the same structure (the same
 * kinds in the same order), so must every later slot. A slot more than 4px
 * from the set's median offset is flagged, one finding per slot row.
 */
function checkSlotAlignment(groups, sets) {
  const out = []
  const slotsOf = member => readingOrder((groups.get(member.id) || []).filter(c => !STROKES.has(c.kind)))
  for (const set of sets) {
    const filled = set.map(member => ({ member, slots: slotsOf(member) })).filter(m => m.slots.length)
    if (filled.length < 3) continue
    const check = (rows, k) => {
      const offsets = rows.map(r => r.slots[k].y - r.member.y)
      const mid = median(offsets)
      const off = rows.filter((_, i) => Math.abs(offsets[i] - mid) > SLOT_TOLERANCE)
      if (!off.length) return
      const name = k === 0 ? 'Headings' : `Slot ${k + 1} (${rows[0].slots[k].kind})`
      out.push({
        rule: 'slotAlignment',
        severity: 'warn',
        ids: off.map(r => r.slots[k].id).sort(),
        message: `${name} sit at different heights across the set: ${off.map(r => `${r.slots[k].id} is ${Math.round(Math.abs(r.slots[k].y - r.member.y - mid))}px off`).join(', ')}.`,
      })
    }
    check(filled, 0)
    const shapes = new Map()
    for (const row of filled) {
      const signature = row.slots.map(c => c.kind).join('>')
      if (!shapes.has(signature)) shapes.set(signature, [])
      shapes.get(signature).push(row)
    }
    for (const rows of shapes.values()) {
      if (rows.length < 3) continue
      for (let k = 1; k < rows[0].slots.length; k += 1) check(rows, k)
    }
  }
  return out
}

/** Rows of a set: members whose vertical extents overlap by half share a row. */
function setRows(members) {
  const rows = []
  for (const box of [...members].sort((a, b) => a.y - b.y || a.x - b.x || byId(a, b))) {
    const row = rows.find(r => {
      const seed = r[0]
      return Math.min(bottom(seed), bottom(box)) - Math.max(seed.y, box.y) >= 0.5 * Math.min(seed.h, box.h)
    })
    if (row) row.push(box)
    else rows.push([box])
  }
  return rows
}

/** Columns of a set: members whose horizontal extents overlap by half. */
function setColumns(members) {
  const flip = b => ({ ...b, x: b.y, y: b.x, w: b.h, h: b.w, source: b })
  return setRows(members.map(flip)).map(column => column.map(b => b.source))
}

/**
 * Orphan row: a set wrapped into rows (every full row the same count, three
 * or more) whose last row holds one member. The rows do not fill; rebalance.
 */
function checkOrphanRows(sets) {
  const out = []
  for (const set of sets) {
    const rows = setRows(set)
    if (rows.length < 2) continue
    const last = rows[rows.length - 1]
    const full = rows.slice(0, -1)
    // A wrapped grid has the same count in every full row; 5 + 4 + 1 is
    // columns of uneven length (a timeline), not rows that failed to fill.
    if (last.length !== 1 || full[0].length < 3 || !full.every(r => r.length === full[0].length)) continue
    out.push({
      rule: 'orphanRow',
      severity: 'warn',
      ids: [last[0].id],
      message: `Rows don't fill: ${last[0].id} sits alone on the last row of a set laid out ${rows.map(r => r.length).join(' + ')}.`,
    })
  }
  return out
}

// ── Principle 7: room to breathe ──────────────────────────────────────────

/**
 * Gaps between neighbours: pairs that share at least half of the smaller one's
 * extent across the axis, sit apart along it, and have nothing between them.
 */
function neighbourGaps(boxes) {
  const gaps = []
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      for (const axis of ['x', 'y']) {
        const [a, b] = boxes[i][axis] <= boxes[j][axis] ? [boxes[i], boxes[j]] : [boxes[j], boxes[i]]
        const size = axis === 'x' ? 'w' : 'h'
        const cross = axis === 'x' ? ['y', 'h'] : ['x', 'w']
        const shared = Math.min(a[cross[0]] + a[cross[1]], b[cross[0]] + b[cross[1]]) - Math.max(a[cross[0]], b[cross[0]])
        if (shared < 0.5 * Math.min(a[cross[1]], b[cross[1]])) continue
        const gap = b[axis] - (a[axis] + a[size])
        if (gap < 0 || gapOccupied(a, b, axis, boxes)) continue
        gaps.push({ a, b, gap })
      }
    }
  }
  return gaps
}

const solid = siblings => (siblings || []).filter(b => !STROKES.has(b.kind) && b.w > 0 && b.h > 0)

/**
 * Group gap (proximity): when a container holds groups (two or more child
 * containers), the gap between neighbouring groups must be at least 1.5× the
 * median gap inside them, or the groups read as one mass. Groups that touch
 * are tiled on purpose and skipped. And a container's inner padding (its
 * tightest side, ignoring full-bleed edges at 0px) must be at least its
 * largest gap between children, or the edges feel cramped; gaps of 1.5× the
 * median or more are group breaks and do not count against the padding.
 */
/** Groups in one parent that sit closer to each other than their own members do. */
function betweenGroups(key, boxes, groups) {
  const subgroups = boxes.filter(b => solid(groups.get(b.id)).length >= 2)
  if (subgroups.length < 2) return null
  const inside = subgroups.flatMap(g => neighbourGaps(solid(groups.get(g.id))).map(n => n.gap))
  // Groups that touch (gap under 1px) are tiled on purpose, like matrix quadrants.
  const between = neighbourGaps(boxes).filter(n => n.gap >= 1 && subgroups.includes(n.a) && subgroups.includes(n.b))
  if (!inside.length || !between.length) return null
  const inner = median(inside)
  const tight = between.filter(n => n.gap < GROUP_GAP_RATIO * inner)
  if (!tight.length) return null
  const where = key === ROOT ? 'on the board' : `in ${key}`
  return {
    rule: 'groupGap',
    severity: 'warn',
    ids: [...new Set(tight.flatMap(n => [n.a.id, n.b.id]))].sort(),
    message: `Groups ${where} read as one mass: ${Math.round(Math.min(...tight.map(n => n.gap)))}px between groups vs ${Math.round(inner)}px inside them (want ${GROUP_GAP_RATIO}× or more).`,
  }
}

/** A container whose padding is less than the widest gap inside one of its groups. */
function crampedEdges(container, boxes) {
  const pads = [
    Math.min(...boxes.map(b => b.x)) - container.x,
    Math.min(...boxes.map(b => b.y)) - container.y,
    right(container) - Math.max(...boxes.map(right)),
    bottom(container) - Math.max(...boxes.map(bottom)),
  ].filter(p => p > 0.5)
  // Gaps that break the children into groups are meant to be wide; padding
  // answers to the widest gap inside a group, not to those breaks.
  const all = neighbourGaps(boxes).map(n => n.gap)
  const typical = all.length ? median(all) : 0
  const gaps = all.filter(g => g < GROUP_GAP_RATIO * typical || g <= typical)
  if (!pads.length || !gaps.length) return null
  const pad = Math.min(...pads)
  const widest = Math.max(...gaps)
  if (pad + 1 >= widest) return null
  return {
    rule: 'groupGap',
    severity: 'warn',
    ids: [container.id],
    message: `${container.id} is cramped at the edges: ${Math.round(pad)}px padding is less than the ${Math.round(widest)}px gap inside it.`,
  }
}

function checkGroupGaps(groups, index) {
  const out = []
  for (const [key, siblings] of groups) {
    const boxes = solid(siblings)
    const mass = betweenGroups(key, boxes, groups)
    if (mass) out.push(mass)
    const container = key === ROOT ? null : index.get(key)
    if (!container || container.w <= 0 || container.h <= 0 || boxes.length < 2) continue
    const cramped = crampedEdges(container, boxes)
    if (cramped) out.push(cramped)
  }
  return out
}

/** A box drawn see-through on purpose (fill "transparent" or alpha 0) with no stroke. An unknown fill is not see-through. */
function invisible(box) {
  const clear = value => {
    if (typeof value !== 'string' || !value.trim()) return null
    const c = parseColor(value)
    return !c || c[3] === 0
  }
  return clear(box.fill) === true && clear(box.stroke) !== false
}

/** The part of a box that carries ink: growing text by its lines, a short line by its length. */
function inkArea(box) {
  const ink = inkBox(box)
  if (ink.kind !== 'text' || !ink.fontSize || !ink.text.trim()) return ink
  const longest = Math.max(...ink.text.trim().split('\n').map(line => line.length)) * ink.fontSize * CHAR_WIDTH
  return { ...ink, w: Math.min(ink.w, longest) }
}

/** Area covered by the union of boxes, clipped to a frame (coordinate compression). */
function unionArea(boxes, frame) {
  const clipped = boxes.map(b => ({
    x1: Math.max(b.x, frame.x), y1: Math.max(b.y, frame.y),
    x2: Math.min(right(b), right(frame)), y2: Math.min(bottom(b), bottom(frame)),
  })).filter(r => r.x2 > r.x1 && r.y2 > r.y1)
  const xs = [...new Set(clipped.flatMap(r => [r.x1, r.x2]))].sort((a, b) => a - b)
  let total = 0
  for (let i = 0; i + 1 < xs.length; i += 1) {
    const spans = clipped.filter(r => r.x1 <= xs[i] && r.x2 >= xs[i + 1]).map(r => [r.y1, r.y2]).sort((a, b) => a[0] - b[0])
    let covered = 0
    let end = -Infinity
    for (const [y1, y2] of spans) {
      if (y2 <= end) continue
      covered += y2 - Math.max(y1, end)
      end = y2
    }
    total += covered * (xs[i + 1] - xs[i])
  }
  return total
}

/**
 * Density: in each container (frame, section or backdrop with children) the
 * children's union area (text by the room its lines take, not its box) over
 * the container's area is its fill. Above 0.62 is
 * dense (warn), above 0.75 crammed (error). The board root, which has no size,
 * is skipped, and so is a container whose one child fills it (a full-bleed
 * image). A backdrop (see findBackdrops) is not fill in its parent; it is a
 * container measured on its own. Any group, the root included, with more
 * than nine loose items is too many to scan at once; members of a set count
 * per row or column instead, so a wrapped grid only fails when a single row
 * or column runs past nine. A container nobody can see (no fill, no stroke:
 * an auto-layout wrapper around a set of cards) is not a surface, so its
 * fill is not judged; the visible container around it is.
 */
const densityWhere = key => (key === ROOT ? 'The board' : key)

/**
 * Members of a set are already wrapped into rows and columns, so the eye
 * scans them a row or a column at a time; count those, and the loose items
 * on their own.
 */
function scanFindings(key, boxes, sets) {
  const out = []
  const mine = sets.filter(set => set.every(b => boxes.includes(b)))
  const inSet = new Set(mine.flat())
  const loose = boxes.filter(b => !inSet.has(b))
  if (loose.length > MAX_SCAN_ITEMS) {
    out.push({
      rule: 'density',
      severity: 'warn',
      ids: loose.map(b => b.id).sort(),
      message: `${densityWhere(key)} holds ${loose.length} loose items: too many to scan; split or wrap them into groups.`,
    })
  }
  for (const set of mine) {
    const runs = [...setRows(set), ...setColumns(set)].filter(run => run.length > MAX_SCAN_ITEMS)
    for (const run of runs) {
      out.push({
        rule: 'density',
        severity: 'warn',
        ids: run.map(b => b.id).sort(),
        message: `${densityWhere(key)} lines up ${run.length} items in one run: too many to scan; wrap them.`,
      })
    }
  }
  return out
}

/**
 * What fills a container: its boxes, minus backdrops (a backdrop is a
 * container, not fill: its own density is measured inside it), and seen
 * through invisible wrappers (what shows is what is inside them).
 */
function fillingOf(boxes, groups, backdropIds) {
  const through = (list, depth = 0) => list.flatMap(b => (depth < 8 && invisible(b) && solid(groups.get(b.id)).length
    ? through(solid(groups.get(b.id)), depth + 1)
    : [b]))
  return through(boxes.filter(b => !backdropIds.has(b.id)))
}

/** How much of a container its contents cover, recorded in metrics; a finding when it is dense or crammed. */
function fillFinding(container, filling, metrics) {
  const fill = unionArea(filling.map(inkArea), container) / (container.w * container.h)
  if (filling.length === 1 && fill >= 0.9) return null
  metrics.density.push({ id: container.id, fill: round2(fill) })
  if (fill <= DENSITY_WARN) return null
  const crammed = fill > DENSITY_ERROR
  return {
    rule: 'density',
    severity: crammed ? 'error' : 'warn',
    ids: [container.id],
    message: `${container.id} is ${crammed ? 'crammed' : 'dense'}: its contents cover ${Math.round(fill * 100)}% of it (keep it under ${Math.round(DENSITY_WARN * 100)}%).`,
  }
}

function checkDensity(groups, index, metrics, sets, backdropIds) {
  const out = []
  for (const [key, siblings] of groups) {
    const boxes = solid(siblings)
    out.push(...scanFindings(key, boxes, sets))
    const container = key === ROOT ? null : index.get(key)
    const filling = fillingOf(boxes, groups, backdropIds)
    if (!container || container.w <= 0 || container.h <= 0 || !filling.length) continue
    if (invisible(container)) continue
    const finding = fillFinding(container, filling, metrics)
    if (finding) out.push(finding)
  }
  return out
}

/**
 * Lint a board area.
 * @param {object[]} items plain boxes (see top of file)
 * @param {{ area?: {x,y,w,h}, background?: string, rules?: string[] }} [opts]
 *   area keeps only boxes that touch it; background is the board color under
 *   everything (default white); rules limits which rules run.
 * @returns {{ score: number, checks: object[], metrics: object }}
 */
/** The area to lint, when opts.area gives all four numbers; else null (the whole board). */
function lintArea(opts) {
  return opts.area && ['x', 'y', 'w', 'h'].every(k => Number.isFinite(Number(opts.area[k])))
    ? { x: +opts.area.x, y: +opts.area.y, w: +opts.area.w, h: +opts.area.h }
    : null
}

/** Drop parents that are not in the list, then move boxes onto their backdrops. */
function settleParents(all, index) {
  for (const item of all) if (item.parent && !index.has(item.parent)) item.parent = null
  const backdrops = findBackdrops(all)
  for (const item of all) {
    item.declaredParent = item.parent
    if (backdrops.has(item.id)) item.parent = backdrops.get(item.id)
  }
  return backdrops
}

function emptyMetrics(scoped, groups, backdrops) {
  return {
    itemCount: scoped.length,
    groupCount: groups.size,
    backdrops: backdrops.size,
    fontSizes: [],
    spacingCv: [],
    minContrast: null,
    contrastSkipped: 0,
    density: [],
    findings: {},
    penalties: {},
  }
}

/** Run the enabled rules in order: their findings, with each rule's capped penalty in metrics. */
function runRules(run, enabled, metrics) {
  const checks = []
  let penalty = 0
  for (const rule of Object.keys(run)) {
    if (!enabled.has(rule)) continue
    const found = run[rule]()
    const weight = DESIGN_LINT_WEIGHTS[rule]
    const taken = Math.min(weight.cap, found.length * weight.each)
    metrics.findings[rule] = found.length
    metrics.penalties[rule] = taken
    penalty += taken
    checks.push(...found)
  }
  return { checks, penalty }
}

export function lintDesign(items, opts = {}) {
  const all = (Array.isArray(items) ? items : []).map(normalize)
  const area = lintArea(opts)
  const index = new Map(all.map(item => [item.id, item]))
  const backdrops = settleParents(all, index)
  const scoped = all.filter(item => inArea(item, area))
  const groups = byParent(scoped)
  const enabled = new Set(Array.isArray(opts.rules) && opts.rules.length ? opts.rules : DESIGN_LINT_RULES)
  const metrics = emptyMetrics(scoped, groups, backdrops)
  let setCache = null
  const sets = () => (setCache ??= findSets(groups))
  const run = {
    overlap: () => checkOverlap(groups),
    outside: () => checkOutside(scoped, index),
    alignment: () => checkAlignment(groups),
    spacing: () => checkSpacing(groups, metrics),
    sizeConsistency: () => checkSizes(groups),
    typeScale: () => checkTypeScale(scoped, groups, metrics),
    contrast: () => checkContrast(scoped, index, opts, metrics),
    textFit: () => checkTextFit(scoped),
    slotAlignment: () => checkSlotAlignment(groups, sets()),
    orphanRow: () => checkOrphanRows(sets()),
    groupGap: () => checkGroupGaps(groups, index),
    density: () => checkDensity(groups, index, metrics, sets(), new Set(backdrops.values())),
  }
  const { checks, penalty } = runRules(run, enabled, metrics)
  metrics.spacingCvMax = metrics.spacingCv.length ? Math.max(...metrics.spacingCv) : 0
  return { score: Math.max(0, Math.min(100, Math.round(100 - penalty))), checks, metrics }
}
