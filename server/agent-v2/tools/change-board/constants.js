/**
 * Shared constants and small field-reading helpers for change_board.
 * Leaf module under change-board/: imports only canvas-engine utilities.
 */

import { markdownToWrittenHtml } from '../../../../src/canvas-engine/utils/writtenShapes.js'

export const MAX_CHANGES = 200
export const OPS = ['create', 'compose', 'duplicate', 'update', 'move', 'arrange', 'align', 'distribute', 'connect', 'group', 'ungroup', 'delete', 'show']

// show: how the person is shown items. zoom brings them into view gently (keeps
// the zoom when they fit, selects nothing), fit refits the view to them,
// highlight draws a hull, select selects.
export const SHOW_HOW = ['zoom', 'fit', 'highlight', 'select']

// Text edits that change part of an item's text, done after the board list by
// the same code classic edit_shape_content and transform_content ran.
export const TEXT_EDIT_TYPES = new Set(['note', 'text', 'document', 'text-document', 'mindnode'])
export const MARK_TYPES = new Set(['note', 'text', 'document', 'text-document'])

export const ALIGNS = ['left', 'center', 'right', 'top', 'middle', 'bottom']
// Edge words the model reaches for, read to the board's six.
export const ALIGN_WORDS = {
  left: 'left', lefts: 'left', 'left edges': 'left',
  center: 'center', centre: 'center', centered: 'center', centred: 'center', 'center-x': 'center', 'horizontal center': 'center', 'horizontal centre': 'center',
  right: 'right', rights: 'right', 'right edges': 'right',
  top: 'top', tops: 'top', 'top edges': 'top',
  middle: 'middle', 'center-y': 'middle', 'vertical center': 'middle', 'vertical centre': 'middle',
  bottom: 'bottom', bottoms: 'bottom', 'bottom edges': 'bottom',
}
// Which edges line up a row and which a column.
export const ROW_ALIGNS = new Set(['top', 'middle', 'bottom'])
export const COLUMN_ALIGNS = new Set(['left', 'center', 'right'])
export const alignWord = (value) => ALIGN_WORDS[String(value ?? '').toLowerCase().trim()] || null

export const SHAPE_GEOS = new Set(['rectangle', 'rounded-rect', 'ellipse', 'circle', 'diamond', 'triangle', 'star', 'hexagon', 'pill', 'capsule', 'squircle', 'icon'])
export const PLACE_GAP = 40
// Room inside a frame: its sides, and the top where its label sits.
export const FRAME_PAD = 32
export const FRAME_TOP = 64
export const HOST_TYPES = new Set(['frame', 'group'])
export const ROUTINGS = ['curved', 'elbow', 'straight']
export const DASHES = ['solid', 'dashed', 'dotted']
export const ARROWHEADS = ['arrow', 'none', 'dot', 'bar', 'triangle', 'diamond']
// The board calls a straight arrow "direct"; the model says many things.
export const ROUTING_WORDS = {
  curved: 'curved', curve: 'curved', smooth: 'curved',
  elbow: 'elbow', elbowed: 'elbow', orthogonal: 'elbow', angled: 'elbow', step: 'elbow', 'right-angle': 'elbow', manhattan: 'elbow',
  straight: 'direct', direct: 'direct', line: 'direct', linear: 'direct',
}

// Look words the model may set on an item: the classic update_shape words
// (props, textColor, shadow…), so a lean turn can do what a classic turn did.
// test/em-capability-parity.test.js fails when a classic word has no home here.
export const LOOK_KEYS = [
  'color', 'fill', 'background', 'textColor', 'stroke', 'strokeWidth', 'opacity', 'dash',
  'fontSize', 'fontFamily', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'textTransform',
  'textAlign', 'verticalAlign', 'shadow', 'rotation', 'geo', 'icon', 'matteFrame', 'hairlineBorder',
  'borderRadius', 'variant', 'label',
]
// Words an update sends through the board's style edit (the path classic
// update_shape used): it maps each word to the prop the type draws, refuses
// a word the type cannot draw, and colours mind-map nodes. dash and label
// stay on the plain update, where an arrow's line is read.
export const STYLE_KEYS = LOOK_KEYS.filter((key) => !['dash', 'label'].includes(key))
// Words a new item takes in its create; the rest follow as a style edit on it.
export const CREATE_KEYS = new Set(['color', 'fill', 'background', 'geo', 'icon', 'label', 'variant', 'dash', 'stroke', 'strokeWidth', 'opacity', 'borderRadius', 'fontSize', 'textAlign', 'verticalAlign', 'shadow', 'matteFrame', 'hairlineBorder', 'rotation'])
// "into" these words takes items out of their frame, onto the board itself.
export const OUT_OF_FRAME = new Set(['board', 'none', 'null', 'canvas', 'out'])
export const DIAGRAM_TYPES = new Set(['mermaid', 'diagram', 'computed', 'flowchart'])
export const SVG_SIZE_DEFAULTS = { w: 320, h: 240 }
/** Types the board does not size from their text: they need their default size sent. */
export const KEEPS_PLANNED_SIZE = new Set(['document', 'frame', 'primitive', 'computed', 'image'])
/** Room between new items joined by arrows in the same call: an arrowhead and a label need more than PLACE_GAP. */
export const LINKED_GAP = 120
/** The line weight of an arrow Em draws with connect when it gives no strokeWidth. */
export const EM_ARROW_STROKE_WIDTH = 1
export const ANCHOR_SIDES = new Set(['n', 's', 'e', 'w'])
export const MARK_TRANSFORM_BY_KIND = Object.freeze({
  bold: 'bold_instances',
  highlight: 'highlight_instances',
  underline: 'underline_instances',
})
// Op words the model reaches for that mean one of OPS.
export const OP_ALIASES = {
  add: 'create', new: 'create', make: 'create',
  copy: 'duplicate', clone: 'duplicate', duplicate_items: 'duplicate',
  edit: 'update', set: 'update', patch: 'update', restyle: 'update', style: 'update',
  remove: 'delete', erase: 'delete',
  layout: 'arrange', tidy: 'arrange', grid: 'arrange', line_up: 'arrange',
  link: 'connect', arrow: 'connect',
  zoom: 'show', focus: 'show', fit: 'show', highlight: 'show', navigate: 'show', select: 'show',
}

const HTML_TAG_RE = /<[a-z][\s\S]*?>/i

export const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
export const rectOfShape = (shape) => ({ x: shape?.x ?? 0, y: shape?.y ?? 0, w: shape?.w ?? 0, h: shape?.h ?? 0 })
export const clampRange = (n, lo, hi) => Math.max(lo, Math.min(hi, n))
export const quoted = (ids) => ids.map((id) => `"${id}"`).join(', ')
export const isDocumentType = (type) => type === 'document' || type === 'text-document'

/** The op a change names, read through the aliases. */
export function opOf(change) {
  const said = String(change?.op || change?.operation || '').toLowerCase()
  return OP_ALIASES[said] || said
}

export function idsOf(change) {
  // update_shape and older skills say target(s) or shapeId(s); read them as ids.
  const list = [change.ids, change.targets, change.shapeIds].find(Array.isArray)
  const one = [change.id, change.target, change.shapeId].find((value) => value != null && value !== '')
  const raw = list || (one != null ? [one] : [])
  return [...new Set(raw.filter((id) => id != null && id !== '').map(String))]
}

export function lookOf(change, keys = LOOK_KEYS) {
  const look = {}
  for (const key of keys) if (change[key] !== undefined && change[key] !== null && change[key] !== '') look[key] = change[key]
  return look
}

/** "into" that means off every frame: "board", "none", or null. */
export function outOfFrame(change) {
  const said = ['into', 'parentId', 'frame', 'inside'].find((key) => Object.prototype.hasOwnProperty.call(change, key))
  if (!said) return false
  const value = change[said]
  return value === null || OUT_OF_FRAME.has(String(value).toLowerCase().trim())
}

/** The frame a change puts items in: "into", or the older names for it. */
export function intoOf(change) {
  if (outOfFrame(change)) return null
  const value = [change.into, change.parentId, change.frame, change.inside].find((v) => v != null && v !== '')
  return value == null ? null : String(value)
}

/**
 * The words for an item. The model sometimes puts them under content, label
 * or title; an item that lands empty is worse than reading the other name.
 */
export function wordsOf(change) {
  for (const key of ['text', 'content', 'label', 'title']) {
    if (typeof change[key] === 'string' && change[key].trim()) return change[key]
  }
  return ''
}

/**
 * A document's body is HTML. The model usually writes Markdown, so headings,
 * lists and bold are turned into the real thing here; HTML passes through.
 */
export function documentBody(text) {
  const body = String(text ?? '')
  return HTML_TAG_RE.test(body) ? body : markdownToWrittenHtml(body)
}

/** Mermaid or SVG code as the model often sends it: inside a ```mermaid (or ```svg) fence. */
export function stripFence(source) {
  const fenced = /^\s*```(?:mermaid|svg|xml|html)?\s*\n([\s\S]*?)\n?```\s*$/i.exec(source)
  return (fenced ? fenced[1] : source).trim()
}

/** The numbers a change gives for these keys, and nothing else. */
export function numbersOf(change, keys) {
  const out = {}
  for (const key of keys) if (finite(change[key]) !== undefined) out[key] = change[key]
  return out
}

/** The size to plan with for an item on the board; a size the change gives wins. */
export function plannedSize(shape, change = {}) {
  return { w: finite(change.w) ?? shape?.w ?? 200, h: finite(change.h) ?? shape?.h ?? 200 }
}

export function optionalInsertIndex(value) {
  return Number.isInteger(value) && value >= 0 ? { index: value } : {}
}

export function addToFrame(s, frameId, item) {
  if (!s.intoFrame.has(frameId)) s.intoFrame.set(frameId, [])
  s.intoFrame.get(frameId).push(item)
}

/** The frame a change puts items into: its id, null when it names none, false after naming the problem. */
export function frameNamed(s, change, n, what) {
  if (!intoOf(change)) return null
  const into = s.resolve(intoOf(change))
  if (!s.known(into)) {
    s.problem(n, what, `into "${into}" is not on the board: ${s.hint(into)}.`, { missing: into })
    return false
  }
  if (!s.isHost(into)) {
    s.problem(n, what, `into "${into}" is a ${s.typeOf(into)}, not a frame.`)
    return false
  }
  return into
}

/**
 * An arrow's line words from a change: { style } or { error }. Routing words
 * are read to the board's three (curved, elbow, direct); a straight arrow has
 * no bend, so an old bend is cleared with it.
 */
export function arrowStyleOf(change) {
  const style = {}
  if (change.routing != null && change.routing !== '') {
    const routing = ROUTING_WORDS[String(change.routing).toLowerCase().trim()]
    if (!routing) return { error: `routing "${change.routing}" is not one of ${ROUTINGS.join(', ')}.` }
    style.routing = routing
    style.bend = 0
  }
  if (change.dash != null && change.dash !== '') {
    const dash = String(change.dash).toLowerCase()
    if (!DASHES.includes(dash)) return { error: `dash "${change.dash}" is not one of ${DASHES.join(', ')}.` }
    style.dash = dash
  }
  if (finite(change.bend) !== undefined) style.bend = change.bend
  if (change.elbowAxis === 'x' || change.elbowAxis === 'y') style.elbowAxis = change.elbowAxis
  for (const key of ['arrowheadStart', 'arrowheadEnd']) {
    if (change[key] == null || change[key] === '') continue
    const head = String(change[key]).toLowerCase()
    if (!ARROWHEADS.includes(head)) return { error: `${key} "${change[key]}" is not one of ${ARROWHEADS.join(', ')}.` }
    style[key] = head
  }
  return { style }
}

export function normalizeConnectAnchor(raw, label) {
  if (raw == null) return { anchor: null }
  if (typeof raw !== 'object') return { error: `${label} must be an object with { side, t } or { rx, ry }.` }
  if (raw.side != null) {
    const side = String(raw.side).toLowerCase()
    if (!ANCHOR_SIDES.has(side)) return { error: `${label}.side "${raw.side}" must be one of n, s, e, w.` }
    const t = finite(raw.t) !== undefined ? clampRange(raw.t, 0, 1) : 0.5
    const gap = finite(raw.gap) !== undefined ? clampRange(raw.gap, 0, 40) : null
    return { anchor: { side, t, ...(raw.level === true ? { level: true } : {}), ...(gap ? { gap } : {}) } }
  }
  if (finite(raw.rx) !== undefined && finite(raw.ry) !== undefined) {
    return { anchor: { rx: clampRange(raw.rx, -0.25, 1.25), ry: clampRange(raw.ry, -0.25, 1.25) } }
  }
  return { error: `${label} needs { side, t } or { rx, ry }.` }
}
