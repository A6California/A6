/**
 * The adapter that turns an A6 board into the plain boxes lintDesign() reads
 * (shared/designLint.js), in absolute board coordinates, plus the small
 * markup reader (parseMarkup) that shared/svgGeometry.js uses. No deps: the
 * markup is read with a small tokeniser, not a full XML parser.
 */

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback)
const numOrNull = value => (value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value))

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

function decode(text) {
  return String(text ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return Number.isFinite(n) ? String.fromCodePoint(n) : match
    }
    return ENTITIES[code.toLowerCase()] ?? match
  })
}

/** Rich label markup to plain text: <br> and block ends become newlines. */
export function plainText(markup) {
  return decode(String(markup ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]*>/g, ''))
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim()
}

function weight(value) {
  if (value == null || value === '') return null
  const text = String(value).toLowerCase()
  if (text === 'bold' || text === 'bolder') return 700
  if (text === 'normal') return 400
  return numOrNull(text)
}

// ── Tiny XML reader ────────────────────────────────────────────────────────

const TOKEN = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"']+))?)*)\s*(\/?)>/g
const ATTR = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g

function readAttrs(source) {
  const attrs = {}
  for (const m of source.matchAll(ATTR)) attrs[m[1]] = decode(m[2] ?? m[3] ?? m[4] ?? '')
  return attrs
}

/**
 * Parse into { tag, attrs, children, inner } nodes. `inner` is the raw markup
 * between the open and close tag, so rich text bodies (<b>, <br/>) survive.
 */
export function parseMarkup(source) {
  const text = String(source ?? '')
  const root = { tag: '#root', attrs: {}, children: [], start: 0 }
  const stack = [root]
  for (const m of text.matchAll(TOKEN)) {
    if (!m[2]) continue
    const [whole, closing, tag, attrSource, selfClosing] = m
    if (closing) {
      const at = stack.map(n => n.tag).lastIndexOf(tag)
      if (at <= 0) continue
      // Pops the match and anything left unclosed inside it.
      while (stack.length > at) {
        const node = stack.pop()
        node.inner = text.slice(node.start, m.index)
      }
      continue
    }
    const node = { tag, attrs: readAttrs(attrSource), children: [], start: m.index + whole.length, inner: '' }
    stack[stack.length - 1].children.push(node)
    if (!selfClosing) stack.push(node)
  }
  return root
}

// ── A6 ─────────────────────────────────────────────────────────────────────

// Mirrors NOTE_COLORS in src/canvas-engine/shapes/NoteShape.jsx (a test pins it).
export const A6_NOTE_COLORS = Object.freeze({
  yellow: '#F5CA49', orange: '#F5956B', green: '#8ECFA0', blue: '#7BB3D6', purple: '#B39ED6', pink: '#F0A0B8',
  grey: '#D4D0CB', white: '#FFFFFF', red: '#E86B5F', teal: '#7DCDC3', lime: '#B5D46E',
})

function a6NoteFill(color) {
  if (!color) return A6_NOTE_COLORS.yellow
  if (color.startsWith('#') || color.startsWith('rgb')) return color
  return A6_NOTE_COLORS[color] ?? A6_NOTE_COLORS.yellow
}

/** Same rule as textColorForBackground in src/canvas-engine/utils/colorContrast.js. */
function a6AutoInk(fill) {
  const m = /^#([0-9a-f]{6})/i.exec(fill || '')
  if (!m) return 'rgba(0,0,0,0.85)'
  const [r, g, b] = [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16))
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.45 ? 'rgba(255,255,255,0.92)' : 'rgba(0,0,0,0.85)'
}

function a6Text(props = {}) {
  return plainText(props.content || props.htmlContent || props.text || props.label || props.title || '')
}

const A6_SKIP = new Set(['draw', 'highlight'])

/**
 * A6 canvas shapes (the store's records, an array, or a snapshot with
 * `shapes`) to lint boxes. A6 keeps every shape, a frame's children included,
 * at absolute page x/y/w/h (see src/canvas-engine/layout/flowLayout.js), so no
 * offset is added. parentId is the holding frame. Notes and text boxes grow to
 * their text unless resized by hand (props.fixedHeight). Primitive labels
 * without a set size are fitted by the canvas, so they carry no font size.
 * Rotation is ignored.
 * @param {object[]|Record<string, object>|{shapes: object}} shapes
 * @param {{ pageId?: string }} [opts]
 */
export function fromA6Shapes(shapes, opts = {}) {
  return a6ShapeList(shapes).filter(shape => a6Included(shape, opts)).map(a6Box)
}

/** The shapes as a list, from an array, a record by id, or a snapshot with `shapes`. */
function a6ShapeList(shapes) {
  const source = shapes && !Array.isArray(shapes) && shapes.shapes ? shapes.shapes : shapes
  return Array.isArray(source) ? source : Object.values(source || {})
}

function a6Included(shape, opts) {
  if (!shape || A6_SKIP.has(shape.type)) return false
  if (opts.pageId && shape.pageId && shape.pageId !== opts.pageId) return false
  return true
}

/** One shape to one lint box: where it is, then what kind of box it is. */
function a6Box(shape) {
  const props = shape.props || {}
  const base = {
    id: String(shape.id),
    parent: shape.parentId || null,
    x: num(shape.x),
    y: num(shape.y),
    w: num(shape.w ?? props.w),
    h: num(shape.h ?? props.h),
  }
  const kind = A6_KINDS.get(shape.type)
  // Images, documents, portals, mind nodes, computed blocks: boxes that
  // take part in layout; their text is not judged.
  return kind ? kind(base, props) : { ...base, kind: 'shape', text: '' }
}

function a6Note(base, props) {
  const variant = props.variant ?? 'card'
  const fill = a6NoteFill(props.color)
  return {
    ...base,
    kind: 'sticky',
    text: a6Text(props),
    fontSize: num(props.fontSize, variant === 'sticky' ? 36 : 14),
    fontWeight: weight(props.fontWeight) ?? 500,
    fill,
    textColor: a6AutoInk(fill),
    grows: props.fixedHeight !== true,
  }
}

function a6TextBox(base, props) {
  return {
    ...base,
    kind: 'text',
    text: a6Text(props),
    fontSize: num(props.fontSize, 18),
    fontWeight: weight(props.fontWeight) ?? 400,
    fill: null,
    textColor: props.color ?? 'rgba(0,0,0,0.85)',
    grows: props.fixedHeight !== true,
  }
}

function a6Frame(base, props) {
  return { ...base, kind: 'frame', text: '', fill: props.background ?? '#ffffff', stroke: props.stroke ?? null, layout: props.layout ?? null }
}

function a6Primitive(base, props) {
  const fill = props.fill ?? '#6E9AC9'
  return {
    ...base,
    kind: 'shape',
    text: plainText(props.label ?? ''),
    fontSize: numOrNull(props.labelFontSize ?? props.fontSize),
    fontWeight: weight(props.labelFontWeight) ?? 500,
    fill: fill === 'none' || fill === 'transparent' ? null : fill,
    textColor: props.labelColor ?? null,
  }
}

// A Map, so a type such as "constructor" finds nothing.
const A6_KINDS = new Map([
  ['note', a6Note],
  ['text', a6TextBox],
  ['frame', a6Frame],
  ['arrow', base => ({ ...base, kind: 'connector', text: '' })],
  ['line', base => ({ ...base, kind: 'line', text: '' })],
  ['primitive', a6Primitive],
])
