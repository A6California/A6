/**
 * Layout trees — the words Em and the style reader use for page structure.
 *
 * A tree is nested boxes, a small subset of CSS flexbox and grid:
 *
 *   { type: 'stack', gap, padding, align, justify, children: [...] }   top to bottom
 *   { type: 'row',   gap, padding, align, justify, children: [...] }   left to right
 *   { type: 'grid',  columns, gap, padding, children: [...] }          equal columns
 *   { type: 'multiples', columns, gap, children: [...] }   a set built from one template:
 *        members share the largest size and line up slot by slot; columns is the
 *        most per row, and A6 picks a count that fills the rows (flowLayout.js).
 *        `stretch: true` makes a box in slot k as tall as slot k (lanes read as
 *        strips); `lead` (px) gives the first member its own width (row labels)
 *   { type: 'text',  role, text, align }       role: title subtitle heading body label numeral caption emphasis
 *   { type: 'rule' }                           a hairline across its box
 *   { type: 'shape', shape: 'rectangle' | 'circle', aspect, fill, label }
 *
 * Any node can take `span` (grid columns), `grow` (share spare room) and
 * `repeat` (draw it n times; the style reader uses it for "ten numbered
 * points"). Containers can take `fill`, `stroke`, `weight` (stroke px),
 * `radius` and `height` (the least height: a phone screen). Padding can be
 * one value or [vertical, horizontal]. Text can take `font` (sans, serif,
 * mono), `size` (px) and `exactTone` (keep `tone` even when it reads badly:
 * a person asked for it; the receipt says so).
 * Spacing takes a token (none, xs, s, m, l, xl, page) or px at page scale.
 * Colours take a palette role (paper, ink, muted, surface, rule, accent, accent2…accent8),
 * white, emphasis (the one brick highlight), a category name (yellow, orange,
 * red, pink, violet, blue, teal, green, gray: the soft set) or #hex.
 *
 * This module only cleans a tree; composeLayout.js draws it. Pure: it imports
 * only the board tokens, so the style card can carry a tree too.
 */

import { CATEGORY } from '../../../src/canvas-engine/layout/boardTokens.js'

export const CONTAINER_TYPES = ['stack', 'row', 'grid', 'multiples']
export const LEAF_TYPES = ['text', 'rule', 'shape']
export const TEXT_ROLES = ['title', 'subtitle', 'heading', 'body', 'label', 'numeral', 'caption', 'emphasis']
export const SPACE_TOKENS = ['none', 'xs', 's', 'm', 'l', 'xl', 'page']
export const COLOR_ROLES = ['paper', 'ink', 'muted', 'surface', 'rule', 'accent', 'accent2', 'none', 'white', 'emphasis', ...Object.keys(CATEGORY)]
const ALIGNS = ['start', 'center', 'end', 'stretch']
const JUSTIFIES = ['start', 'center', 'end', 'space-between']
const TEXT_ALIGNS = ['left', 'center', 'right']
const FONTS = ['sans', 'serif', 'mono']
export const TREE_LIMITS = { depth: 6, nodes: 160, text: 600, repeat: 24 }

const oneOf = (v, list) => (list.includes(v) ? v : undefined)
const intIn = (v, lo, hi) => (Number.isFinite(Number(v)) ? Math.round(Math.min(hi, Math.max(lo, Number(v)))) : undefined)

function space(v) {
  if (typeof v === 'string' && SPACE_TOKENS.includes(v)) return v
  if (Number.isFinite(Number(v))) return Math.min(800, Math.max(0, Number(v)))
  return undefined
}

function padding(v) {
  if (Array.isArray(v)) {
    const parts = v.slice(0, 4).map(space)
    return parts.length && parts.every(p => p !== undefined) ? parts : undefined
  }
  return space(v)
}

function color(v) {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  if (COLOR_ROLES.includes(s) || /^accent[1-8]$/.test(s)) return s
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : undefined
}

function prune(obj) {
  for (const k of Object.keys(obj)) if (obj[k] === undefined) delete obj[k]
  return obj
}

/** The box type a node asks for, with other names for it folded in; null (and a warning) when A6 can't draw it. */
function resolveType(node, warnings) {
  let type = typeof node.type === 'string' ? node.type.toLowerCase() : ''
  if (type === 'column' || type === 'vstack') type = 'stack'
  if (type === 'hstack') type = 'row'
  if (type === 'set' || type === 'cards') type = 'multiples'
  if (type === 'line' || type === 'divider') type = 'rule'
  if (!CONTAINER_TYPES.includes(type) && !LEAF_TYPES.includes(type)) {
    // A bare { text } is a text box; anything else is a box we can't draw yet.
    if (typeof node.text === 'string') type = 'text'
    else {
      warnings.push(`Skipped a "${node.type || 'untyped'}" box (not drawable yet).`)
      return null
    }
  }
  return type
}

/** The keys any box can take: span, grow, repeat, name and key. */
function commonProps(node) {
  return prune({
    span: intIn(node.span, 1, 12),
    grow: Number(node.grow) > 0 ? Math.min(10, Number(node.grow)) : undefined,
    repeat: intIn(node.repeat, 1, TREE_LIMITS.repeat),
    name: typeof node.name === 'string' ? node.name.slice(0, 60) : undefined,
    // A stable part key (a recipe's "step 2"), kept in meta.key so a redo keeps the id.
    key: typeof node.key === 'string' && node.key.trim() ? node.key.trim().slice(0, 80) : undefined,
  })
}

/** A cleaned stack, row, grid or multiples box around children that are already clean. */
function containerBox(node, type, common, children) {
  return prune({
    type,
    ...common,
    columns: type === 'grid' ? (intIn(node.columns, 1, 12) || 2) : type === 'multiples' ? (intIn(node.columns, 1, 12) || 6) : undefined,
    gap: space(node.gap),
    rowGap: space(node.rowGap),
    padding: padding(node.padding),
    align: oneOf(node.align, ALIGNS),
    justify: oneOf(node.justify, JUSTIFIES),
    fill: color(node.fill),
    stroke: color(node.stroke),
    radius: intIn(node.radius, 0, 999),
    weight: intIn(node.weight, 1, 12),
    height: intIn(node.height, 1, 4000),
    stretch: type === 'multiples' && node.stretch === true ? true : undefined,
    lead: type === 'multiples' ? intIn(node.lead, 1, 2000) : undefined,
    hug: node.hug === false ? false : undefined,
    children,
  })
}

/** A cleaned text box; null when text is required and there is none. */
function textBox(node, type, common, requireText) {
  const text = typeof node.text === 'string' ? node.text.slice(0, TREE_LIMITS.text) : ''
  if (requireText && !text.trim()) return null
  return prune({
    type,
    ...common,
    role: oneOf(node.role, TEXT_ROLES) || 'body',
    text,
    align: oneOf(node.align, TEXT_ALIGNS),
    tone: color(node.tone),
    font: oneOf(node.font, FONTS),
    size: intIn(node.size, 8, 200),
    exactTone: node.exactTone === true && node.tone ? true : undefined,
  })
}

/** A cleaned shape box: a rectangle unless it asks for a circle or ellipse. */
function shapeBox(node, common) {
  return prune({
    type: 'shape',
    ...common,
    shape: node.shape === 'circle' || node.shape === 'ellipse' ? 'ellipse' : 'rectangle',
    aspect: Number(node.aspect) > 0 ? Math.min(20, Math.max(0.05, Number(node.aspect))) : undefined,
    fill: color(node.fill),
    stroke: color(node.stroke),
    label: typeof node.label === 'string' ? node.label.slice(0, 80) : undefined,
  })
}

/** A cleaned box with no children: text, rule or shape. */
function leafBox(node, type, common, requireText) {
  if (type === 'text') return textBox(node, type, common, requireText)
  if (type === 'rule') return prune({ type, ...common, stroke: color(node.stroke || node.color), weight: intIn(node.weight, 1, 12) })
  return shapeBox(node, common)
}

/**
 * Clean a tree from a model. Unknown types and keys are dropped, sizes are
 * clamped, and `warnings` says what was dropped (the gap list).
 * @returns {{ tree: object|null, nodes: number, warnings: string[] }}
 */
export function normalizeLayoutTree(raw, { requireText = false } = {}) {
  const warnings = []
  let count = 0

  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return null
    if (count >= TREE_LIMITS.nodes) {
      if (count === TREE_LIMITS.nodes) warnings.push(`Layout tree cut at ${TREE_LIMITS.nodes} boxes.`)
      count++
      return null
    }
    const type = resolveType(node, warnings)
    if (type === null) return null
    count++
    const common = commonProps(node)
    if (!CONTAINER_TYPES.includes(type)) return leafBox(node, type, common, requireText)
    if (depth >= TREE_LIMITS.depth) {
      warnings.push(`Layout tree deeper than ${TREE_LIMITS.depth} levels; inner boxes dropped.`)
      return null
    }
    const children = (Array.isArray(node.children) ? node.children : []).map(c => walk(c, depth + 1)).filter(Boolean)
    if (!children.length) return null
    return containerBox(node, type, common, children)
  }

  const tree = walk(raw, 0)
  if (tree && !CONTAINER_TYPES.includes(tree.type)) {
    return { tree: { type: 'stack', children: [tree] }, nodes: count + 1, warnings }
  }
  return { tree, nodes: count, warnings }
}

/** Expand `repeat` into copies (a structure read off a reference has placeholders). */
export function expandRepeats(node) {
  if (!node?.children) return node
  const children = []
  for (const child of node.children) {
    const n = child.repeat || 1
    const { repeat: _r, ...rest } = child
    for (let i = 0; i < n; i++) children.push(expandRepeats(numberCopy(rest, i)))
  }
  return { ...node, children }
}

// "01 /" in the first copy becomes "02 /" in the second, so a repeated
// numbered item reads as a sequence; an accent fill steps through the accents.
function numberCopy(node, i) {
  if (!i) return node
  // Repeated accent tiles walk through the palette's accents, the way a
  // tile grid gives each tile its own colour.
  if (node.fill === 'accent' || node.fill === 'accent1') node = { ...node, fill: `accent${(i % 8) + 1}` }
  // Only a number that leads the text counts ("01 /", "No. 3"), not "about 20 words".
  if (node.type === 'text' && /^\D{0,4}\d+/.test(node.text || '')) {
    return { ...node, text: node.text.replace(/\d+/, (m) => String(Number(m) + i).padStart(m.length, '0')) }
  }
  if (node.children) return { ...node, children: node.children.map(c => numberCopy(c, i)) }
  return node
}

/** One line per box, for a tool result or a prompt. */
export function describeLayoutTree(node, depth = 0) {
  if (!node) return ''
  const pad = '  '.repeat(depth)
  const bits = [node.type]
  if (node.columns) bits.push(`${node.columns} cols`)
  if (node.role) bits.push(node.role)
  if (node.span) bits.push(`span ${node.span}`)
  if (node.repeat) bits.push(`×${node.repeat}`)
  if (node.text) bits.push(`"${node.text.slice(0, 24)}"`)
  const line = `${pad}${bits.join(' ')}`
  return [line, ...(node.children || []).map(c => describeLayoutTree(c, depth + 1))].join('\n')
}
