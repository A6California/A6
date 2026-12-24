/**
 * Auto-layout helpers for change_board and scene serialization.
 *
 * Translates friendly frame auto-layout and child layoutItem values into the
 * canvas engine's flowLayout format, and seeds provisional positions along a
 * layout frame's primary axis so flowLayout's reading-order sort preserves
 * Em's exact item order (and optional insertion index).
 */
import { flowOrder, layoutOf, normalizeLayout, normalizeLayoutItem } from '../../../src/canvas-engine/layout/flowLayout.js'

const CLEAR_WORDS = new Set(['none', 'free', 'off', 'false'])
const MODE_SHORTHANDS = {
  column: { mode: 'stack', direction: 'column', gap: 16, padding: 24 },
  stack: { mode: 'stack', direction: 'column', gap: 16, padding: 24 },
  vstack: { mode: 'stack', direction: 'column', gap: 16, padding: 24 },
  row: { mode: 'stack', direction: 'row', gap: 16, padding: 0 },
  hstack: { mode: 'stack', direction: 'row', gap: 16, padding: 0 },
  grid: { mode: 'grid', columns: 2, gap: 16, padding: 24 },
  multiples: { mode: 'multiples', columns: 6, gap: 16, padding: 24 },
}
const ITEM_KEYS = ['span', 'grow', 'align', 'aspect', 'ignore', 'before']

function normalizeModeFields(raw) {
  const out = { ...raw }
  const mode = typeof out.mode === 'string' ? out.mode.trim().toLowerCase() : null
  if (mode === 'row' || mode === 'hstack') {
    out.mode = 'stack'
    out.direction = 'row'
  } else if (mode === 'column' || mode === 'vstack') {
    out.mode = 'stack'
    out.direction = 'column'
  } else if (mode) {
    out.mode = mode
  }
  if (out.direction === 'horizontal') out.direction = 'row'
  if (out.direction === 'vertical') out.direction = 'column'
  return out
}

function parseAutoLayoutString(raw) {
  const key = raw.trim().toLowerCase()
  if (CLEAR_WORDS.has(key)) return { clear: true }
  if (MODE_SHORTHANDS[key]) return { layout: normalizeLayout(MODE_SHORTHANDS[key]) }
  return { error: `autoLayout "${raw}" is not valid. Use "column", "row", "grid", "multiples", "none", or an object like { mode: "stack", direction: "column", gap: 16, padding: 24 }.` }
}

/**
 * Parse `autoLayout` from change_board: string shorthand, object, or null/"none"
 * to clear. Merges partial updates over `existingLayout` when provided.
 */
export function parseAutoLayout(raw, existingLayout = null) {
  if (raw === null || raw === false) return { clear: true }
  if (typeof raw === 'string') return parseAutoLayoutString(raw)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'autoLayout must be "column", "row", "grid", "none", null, or an object.' }
  }
  const fields = normalizeModeFields(raw)
  if (fields.mode && CLEAR_WORDS.has(fields.mode)) return { clear: true }
  const base = existingLayout && typeof existingLayout === 'object' ? existingLayout : {}
  const merged = { ...base, ...fields }
  if (!merged.mode) merged.mode = merged.columns ? 'grid' : 'stack'
  const layout = normalizeLayout(merged)
  if (!layout) {
    return { error: `autoLayout mode "${fields.mode}" is not one of stack, row, column, grid, multiples, none.` }
  }
  return { layout }
}

/**
 * Parse `layoutItem` from change_board: null to clear, or an object with any
 * subset of { span, grow, align, aspect, ignore, before }.
 */
export function parseLayoutItem(raw) {
  if (raw === null || raw === false) return { clear: true }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'layoutItem must be null or an object with span, grow, align, aspect, ignore, or before.' }
  }
  const present = ITEM_KEYS.filter((key) => Object.prototype.hasOwnProperty.call(raw, key) && raw[key] !== undefined)
  if (!present.length) {
    return { error: `layoutItem needs at least one of: ${ITEM_KEYS.join(', ')}.` }
  }
  const normalized = normalizeLayoutItem(raw)
  const item = {}
  for (const key of present) {
    if (key === 'ignore') item.ignore = raw.ignore === true
    else if (key === 'before') item.before = Number(raw.before) ? normalized.before : 0
    else if (key === 'aspect') item.aspect = Number(raw.aspect) > 0 ? normalized.aspect : null
    else if (key === 'align') item.align = normalized.align ?? null
    else item[key] = normalized[key]
  }
  return { item }
}

/** The layout a frame will hold after this batch (created/updated, else existing). */
export function frameLayoutAfterBatch(s, frameId) {
  if (s.frameLayouts?.has(frameId)) return s.frameLayouts.get(frameId)
  return layoutOf(s.shapes[frameId])
}

/** Existing children staying in `frameId`, in flow order (excluding items leaving this frame in the batch). */
function stayingFlowKids(s, frameId, movingIds) {
  const leaving = s.reparented || new Set()
  const all = Object.values(s.shapes).filter((shape) => {
    if (!shape || s.deleted.has(shape.id) || movingIds.has(shape.id)) return false
    if (shape.parentId === frameId && leaving.has(shape.id)) return false
    return true
  })
  const ordered = flowOrder(all, frameId)
  if (ordered) return ordered
  return all
    .filter((shape) => shape.parentId === frameId && shape.type !== 'arrow' && !shape.props?.layoutItem?.ignore)
    .sort((a, b) => (a.y - b.y) || (a.x - b.x))
}

function centerAlong(shape, isRow) {
  return isRow ? (shape.x ?? 0) + (shape.w ?? 0) / 2 : (shape.y ?? 0) + (shape.h ?? 0) / 2
}

/** Provisional coordinate along the primary axis for inserting at `index` among `staying`. */
function coordForIndex(staying, index, size, isRow, gap) {
  const extent = isRow ? (size.w || 40) : (size.h || 40)
  const step = Math.max(gap, 16)
  if (index <= 0) {
    const first = staying[0]
    const start = isRow ? (first.x ?? 0) : (first.y ?? 0)
    return Math.round(start - extent - step)
  }
  if (index >= staying.length) {
    const last = staying[staying.length - 1]
    const tail = isRow ? (last.x ?? 0) + (last.w ?? 0) : (last.y ?? 0) + (last.h ?? 0)
    return Math.round(tail + step)
  }
  const prevC = centerAlong(staying[index - 1], isRow)
  const nextC = centerAlong(staying[index], isRow)
  return Math.round((prevC + nextC) / 2 - extent / 2)
}

/** Order newly placed items when a frame starts fresh, honoring any explicit 0-based `index`. */
function orderedFreshItems(items) {
  const plain = items.filter((item) => !(Number.isInteger(item.index) && item.index >= 0))
  const indexed = items.filter((item) => Number.isInteger(item.index) && item.index >= 0).sort((a, b) => a.index - b.index)
  const out = [...plain]
  for (const item of indexed) out.splice(Math.min(item.index, out.length), 0, item)
  return out
}

function tailCursor(staying, base, isRow, gap) {
  if (!staying.length) return base
  const edges = staying.map((k) => (isRow ? (k.x ?? 0) + (k.w ?? 0) : (k.y ?? 0) + (k.h ?? 0)))
  return Math.round(Math.max(...edges) + gap)
}

function assignFlowCoords(item, staying, isRow, baseX, baseY, gap, cursor) {
  const config = item.operation.params.config
  const hasIndex = Number.isInteger(item.index) && item.index >= 0 && staying.length > 0
  const primary = hasIndex ? coordForIndex(staying, item.index, item.size, isRow, gap) : cursor
  config.x = isRow ? primary : baseX
  config.y = isRow ? baseY : primary
  if (hasIndex) return cursor
  const extent = isRow ? (item.size.w || 40) : (item.size.h || 40)
  return cursor + Math.max(extent, 24) + gap
}

/**
 * Seed provisional x/y for items entering a layout frame so flowLayout's
 * reading-order sort places them in Em's exact order (or at `item.index`).
 */
export function placeIntoFlowFrame(s, frameId, layout, items, frameRect) {
  const isRow = layout.mode === 'stack' && layout.direction === 'row'
  const [pt, , , pl] = layout.padding
  const gap = Math.max(layout.gap || 0, 12)
  const staying = stayingFlowKids(s, frameId, new Set(items.map((item) => item.id)))
  const baseX = Math.round((frameRect.x ?? 0) + pl)
  const baseY = Math.round((frameRect.y ?? 0) + pt)
  const list = staying.length ? items : orderedFreshItems(items)
  let cursor = tailCursor(staying, isRow ? baseX : baseY, isRow, gap)

  for (const item of list) {
    cursor = assignFlowCoords(item, staying, isRow, baseX, baseY, gap, cursor)
  }
}

function compactPadding(padding) {
  const [t, r, b, l] = padding
  return (t === r && r === b && b === l) ? t : padding
}

function applyOptionalLayoutFields(out, layout) {
  if (layout.rowGap !== layout.gap) out.rowGap = layout.rowGap
  if (layout.columnGap !== layout.gap) out.columnGap = layout.columnGap
  if (layout.align !== 'stretch') out.align = layout.align
  if (layout.justify !== 'start') out.justify = layout.justify
  if (!layout.hug) out.hug = false
  if (layout.minHeight) out.minHeight = layout.minHeight
  if (layout.wrap) out.wrap = true
  if (layout.stretch) out.stretch = true
  if (layout.lead) out.lead = layout.lead
  return out
}

/** Compact non-default layout config for scene graphs and open.json. */
export function compactLayoutConfig(raw) {
  const layout = normalizeLayout(raw)
  if (!layout) return undefined
  const out = { mode: layout.mode }
  if (layout.mode === 'stack') out.direction = layout.direction
  if (layout.mode === 'grid' || layout.mode === 'multiples') out.columns = layout.columns
  out.gap = layout.gap
  out.padding = compactPadding(layout.padding)
  return applyOptionalLayoutFields(out, layout)
}

/** Compact non-default layoutItem for scene graphs and open.json. */
export function compactLayoutItem(raw) {
  if (!raw || typeof raw !== 'object') return undefined
  const item = normalizeLayoutItem(raw)
  const out = {}
  if (item.span > 1) out.span = item.span
  if (item.grow > 0) out.grow = item.grow
  if (item.align) out.align = item.align
  if (item.aspect) out.aspect = Math.round(item.aspect * 1000) / 1000
  if (item.ignore) out.ignore = true
  if (item.before) out.before = item.before
  return Object.keys(out).length ? out : undefined
}
