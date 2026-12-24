/**
 * SVG markup to plain geometry: every drawn element as straight and cubic
 * segments in the root <svg>'s own coordinates, with the paint that decides
 * what shows. Pure, no DOM, no deps, so it runs in Node, in the window and in
 * Em's sandbox alike. shared/svgGeometryLint.js reads what this returns.
 *
 * Element: { name, order, stroked, stroke, strokeWidth, filled, fill, fillRule, round, subpaths }
 * Subpath: { segs: [{ a, b, c1?, c2? }], closed }   (c1/c2: a cubic's handles)
 */
import { parseMarkup } from './designLintAdapters.js'

const SKIPPED_TAGS = new Set([
  'defs', 'clipPath', 'mask', 'pattern', 'symbol', 'marker', 'linearGradient', 'radialGradient',
  'filter', 'text', 'title', 'desc', 'style', 'metadata', 'image', 'use',
])
const PAINT_KEYS = ['fill', 'stroke', 'stroke-width', 'fill-opacity', 'stroke-opacity', 'fill-rule', 'display', 'visibility']
const KAPPA = 0.5522847498307936
const IDENTITY = [1, 0, 0, 1, 0, 0]

const num = (value, fallback = 0) => {
  const n = parseFloat(value)
  return Number.isFinite(n) ? n : fallback
}

// ── Transforms ─────────────────────────────────────────────────────────────

/** a∘b: apply b first, then a. */
function multiply(a, b) {
  return [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
  ]
}

function rotation(deg, cx = 0, cy = 0) {
  const r = (deg * Math.PI) / 180
  const cos = Math.cos(r)
  const sin = Math.sin(r)
  return [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy]
}

const TRANSFORMS = {
  matrix: v => (v.length === 6 ? v : IDENTITY),
  translate: v => [1, 0, 0, 1, v[0] || 0, v[1] || 0],
  scale: v => [v[0] ?? 1, 0, 0, v[1] ?? v[0] ?? 1, 0, 0],
  rotate: v => rotation(v[0] || 0, v[1], v[2]),
  skewX: v => [1, 0, Math.tan(((v[0] || 0) * Math.PI) / 180), 1, 0, 0],
  skewY: v => [1, Math.tan(((v[0] || 0) * Math.PI) / 180), 0, 1, 0, 0],
}

export function parseTransform(text) {
  let matrix = IDENTITY
  for (const m of String(text || '').matchAll(/(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g)) {
    const values = m[2].split(/[\s,]+/).filter(Boolean).map(Number)
    matrix = multiply(matrix, TRANSFORMS[m[1]](values))
  }
  return matrix
}

const apply = (m, [x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]

// ── Path data ──────────────────────────────────────────────────────────────

const ARG_COUNT = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 }
const PATH_TOKEN = /([MmLlHhVvCcSsQqTtAaZz])|(-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g

/** An arc's two flags may be written with no gap ("01.5"): split them off. */
function arcArgs(tokens, at) {
  const out = []
  let i = at
  while (out.length < 7 && i < tokens.length && tokens[i].kind === 'n') {
    const text = tokens[i].text
    const isFlag = out.length === 3 || out.length === 4
    if (isFlag && text.length > 1 && /^[01]/.test(text)) {
      out.push(Number(text[0]))
      tokens[i] = { kind: 'n', text: text.slice(1) }
      continue
    }
    out.push(Number(text))
    i += 1
  }
  return { args: out, next: i }
}

function plainArgs(tokens, at, count) {
  const out = []
  let i = at
  while (out.length < count && i < tokens.length && tokens[i].kind === 'n') out.push(Number(tokens[i++].text))
  return { args: out, next: i }
}

/** Path data as [{ cmd, args }], one entry per drawn step (repeats unrolled). */
export function readPathCommands(d) {
  const tokens = [...String(d || '').matchAll(PATH_TOKEN)].map(m => (m[1] ? { kind: 'c', text: m[1] } : { kind: 'n', text: m[2] }))
  const out = []
  let i = 0
  let cmd = null
  while (i < tokens.length) {
    if (tokens[i].kind === 'c') cmd = tokens[i++].text
    if (!cmd) { i += 1; continue }
    const count = ARG_COUNT[cmd.toUpperCase()]
    if (count === 0) { out.push({ cmd, args: [] }); cmd = null; continue }
    const read = cmd.toUpperCase() === 'A' ? arcArgs(tokens, i) : plainArgs(tokens, i, count)
    if (read.args.length < count) break
    out.push({ cmd, args: read.args })
    i = read.next
    // After a move, further pairs are lines.
    if (cmd === 'M') cmd = 'L'
    else if (cmd === 'm') cmd = 'l'
  }
  return out
}

const angleBetween = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)

/** One elliptical arc as cubic segments (the W3C endpoint-to-centre recipe). */
export function arcToCubics(p0, rxIn, ryIn, phiDeg, large, sweep, p1) {
  if (!rxIn || !ryIn) return [{ a: p0, b: p1 }]
  if (p0[0] === p1[0] && p0[1] === p1[1]) return []
  const phi = (phiDeg * Math.PI) / 180
  const cos = Math.cos(phi)
  const sin = Math.sin(phi)
  const dx = (p0[0] - p1[0]) / 2
  const dy = (p0[1] - p1[1]) / 2
  const x1 = cos * dx + sin * dy
  const y1 = -sin * dx + cos * dy
  let rx = Math.abs(rxIn)
  let ry = Math.abs(ryIn)
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
  if (lambda > 1) { rx *= Math.sqrt(lambda); ry *= Math.sqrt(lambda) }
  const over = rx * rx * y1 * y1 + ry * ry * x1 * x1
  const k = (Boolean(large) === Boolean(sweep) ? -1 : 1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - over) / over))
  const cxp = (k * rx * y1) / ry
  const cyp = (-k * ry * x1) / rx
  const cx = cos * cxp - sin * cyp + (p0[0] + p1[0]) / 2
  const cy = sin * cxp + cos * cyp + (p0[1] + p1[1]) / 2
  const start = Math.atan2((y1 - cyp) / ry, (x1 - cxp) / rx)
  let sweepAngle = angleBetween((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry)
  if (!sweep && sweepAngle > 0) sweepAngle -= 2 * Math.PI
  if (sweep && sweepAngle < 0) sweepAngle += 2 * Math.PI
  return arcPieces({ cx, cy, rx, ry, cos, sin, start, sweepAngle, p0, p1 })
}

function arcPieces({ cx, cy, rx, ry, cos, sin, start, sweepAngle, p0, p1 }) {
  const count = Math.max(1, Math.ceil(Math.abs(sweepAngle) / (Math.PI / 2) - 1e-9))
  const step = sweepAngle / count
  const handle = (4 / 3) * Math.tan(step / 4)
  const point = t => [cx + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin, cy + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos]
  const slope = t => [-rx * Math.sin(t) * cos - ry * Math.cos(t) * sin, -rx * Math.sin(t) * sin + ry * Math.cos(t) * cos]
  const segs = []
  for (let i = 0; i < count; i += 1) {
    const t0 = start + i * step
    const t1 = t0 + step
    const a = i === 0 ? p0 : point(t0)
    const b = i === count - 1 ? p1 : point(t1)
    const [s0, s1] = [slope(t0), slope(t1)]
    segs.push({ a, b, c1: [a[0] + handle * s0[0], a[1] + handle * s0[1]], c2: [b[0] - handle * s1[0], b[1] - handle * s1[1]] })
  }
  return segs
}

const reflect = (ctrl, cur) => (ctrl ? [2 * cur[0] - ctrl[0], 2 * cur[1] - ctrl[1]] : cur)
const quadToCubic = (a, q, b) => ({
  a, b,
  c1: [a[0] + (2 / 3) * (q[0] - a[0]), a[1] + (2 / 3) * (q[1] - a[1])],
  c2: [b[0] + (2 / 3) * (q[0] - b[0]), b[1] + (2 / 3) * (q[1] - b[1])],
})

/** Each step: (state, absolute args) → segments. State keeps the pen and the last handle. */
const STEPS = {
  L: (s, v) => [{ a: s.cur, b: [v[0], v[1]] }],
  H: (s, v) => [{ a: s.cur, b: [v[0], s.cur[1]] }],
  V: (s, v) => [{ a: s.cur, b: [s.cur[0], v[0]] }],
  C: (s, v) => { s.cubic = [v[2], v[3]]; return [{ a: s.cur, c1: [v[0], v[1]], c2: [v[2], v[3]], b: [v[4], v[5]] }] },
  S: (s, v) => { const c1 = reflect(s.lastCubic, s.cur); s.cubic = [v[0], v[1]]; return [{ a: s.cur, c1, c2: [v[0], v[1]], b: [v[2], v[3]] }] },
  Q: (s, v) => { s.quad = [v[0], v[1]]; return [quadToCubic(s.cur, s.quad, [v[2], v[3]])] },
  T: (s, v) => { s.quad = reflect(s.lastQuad, s.cur); return [quadToCubic(s.cur, s.quad, [v[0], v[1]])] },
  A: (s, v) => arcToCubics(s.cur, v[0], v[1], v[2], v[3], v[4], [v[5], v[6]]),
}

/** Relative arguments made absolute. H and V carry one axis; an arc only moves its end point. */
function absolute(cmd, args, cur) {
  const upper = cmd.toUpperCase()
  if (cmd === upper) return args
  if (upper === 'H') return [args[0] + cur[0]]
  if (upper === 'V') return [args[0] + cur[1]]
  if (upper === 'A') return [...args.slice(0, 5), args[5] + cur[0], args[6] + cur[1]]
  return args.map((value, i) => value + cur[i % 2])
}

/** Path data as subpaths of segments, in the path's own coordinates. */
export function readPath(d) {
  const subpaths = []
  const s = { cur: [0, 0], start: [0, 0], lastCubic: null, lastQuad: null }
  let open = null
  const begin = (at) => { open = { segs: [], closed: false }; subpaths.push(open); s.start = at }
  for (const { cmd, args } of readPathCommands(d)) {
    const upper = cmd.toUpperCase()
    if (upper === 'Z') {
      if (open) open.closed = true
      s.cur = s.start
      open = null
      continue
    }
    const v = absolute(cmd, args, s.cur)
    if (upper === 'M') { s.cur = [v[0], v[1]]; begin(s.cur); continue }
    if (!open) begin(s.cur)
    s.cubic = null
    s.quad = null
    const segs = STEPS[upper](s, v)
    open.segs.push(...segs)
    if (segs.length) s.cur = segs[segs.length - 1].b
    s.lastCubic = s.cubic
    s.lastQuad = s.quad
  }
  return subpaths.filter(sub => sub.segs.length)
}

// ── Basic shapes ───────────────────────────────────────────────────────────

const polySegs = (points, closed) => {
  const segs = []
  for (let i = 1; i < points.length; i += 1) segs.push({ a: points[i - 1], b: points[i] })
  if (closed && points.length > 2) segs.push({ a: points[points.length - 1], b: points[0] })
  return segs
}

function readPoints(text) {
  const values = String(text || '').split(/[\s,]+/).filter(Boolean).map(Number)
  const points = []
  for (let i = 0; i + 1 < values.length; i += 2) points.push([values[i], values[i + 1]])
  return points
}

function ellipseSegs(cx, cy, rx, ry) {
  const ox = rx * KAPPA
  const oy = ry * KAPPA
  const [e, s, w, n] = [[cx + rx, cy], [cx, cy + ry], [cx - rx, cy], [cx, cy - ry]]
  return [
    { a: e, c1: [cx + rx, cy + oy], c2: [cx + ox, cy + ry], b: s },
    { a: s, c1: [cx - ox, cy + ry], c2: [cx - rx, cy + oy], b: w },
    { a: w, c1: [cx - rx, cy - oy], c2: [cx - ox, cy - ry], b: n },
    { a: n, c1: [cx + ox, cy - ry], c2: [cx + rx, cy - oy], b: e },
  ]
}

/** tag → (attrs) → { subpaths, round?, centre? } in the element's own coordinates. */
const SHAPES = {
  path: a => ({ subpaths: readPath(a.d) }),
  line: a => ({ subpaths: [{ segs: [{ a: [num(a.x1), num(a.y1)], b: [num(a.x2), num(a.y2)] }], closed: false }] }),
  polyline: a => ({ subpaths: [{ segs: polySegs(readPoints(a.points), false), closed: false }] }),
  polygon: a => ({ subpaths: [{ segs: polySegs(readPoints(a.points), true), closed: true }] }),
  rect: (a) => {
    const [x, y, w, h] = [num(a.x), num(a.y), num(a.width), num(a.height)]
    const corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
    return { subpaths: [{ segs: polySegs(corners, true), closed: true }], round: num(a.rx) > 0 || num(a.ry) > 0 }
  },
  circle: a => ({ subpaths: [{ segs: ellipseSegs(num(a.cx), num(a.cy), num(a.r), num(a.r)), closed: true }], round: true, centre: [num(a.cx), num(a.cy)] }),
  ellipse: a => ({ subpaths: [{ segs: ellipseSegs(num(a.cx), num(a.cy), num(a.rx), num(a.ry)), closed: true }], round: true, centre: [num(a.cx), num(a.cy)] }),
}

// ── Paint ──────────────────────────────────────────────────────────────────

function readDeclarations(text) {
  const out = {}
  for (const part of String(text || '').split(';')) {
    const at = part.indexOf(':')
    if (at > 0) out[part.slice(0, at).trim().toLowerCase()] = part.slice(at + 1).trim()
  }
  return out
}

/** `.name { … }` rules from <style> blocks: the only selectors Em's SVG uses. */
function readClassRules(markup) {
  const rules = {}
  for (const block of String(markup).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    for (const rule of block[1].matchAll(/\.([\w-]+)\s*\{([^}]*)\}/g)) rules[rule[1]] = { ...rules[rule[1]], ...readDeclarations(rule[2]) }
  }
  return rules
}

function paintOf(node, inherited, classRules) {
  const own = {}
  for (const name of String(node.attrs.class || '').split(/\s+/).filter(Boolean)) Object.assign(own, classRules[name])
  for (const key of PAINT_KEYS) if (node.attrs[key] != null) own[key] = node.attrs[key]
  Object.assign(own, readDeclarations(node.attrs.style))
  const paint = { ...inherited }
  for (const key of PAINT_KEYS) if (own[key] != null && own[key] !== 'inherit') paint[key] = own[key]
  return paint
}

const isNoPaint = value => !value || /^(none|transparent)$/i.test(String(value).trim())
const isHidden = paint => paint.display === 'none' || paint.visibility === 'hidden'

function paintFacts(paint, matrix) {
  const scale = Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2])) || 1
  const width = num(paint['stroke-width'], 1) * scale
  return {
    stroked: !isNoPaint(paint.stroke) && width > 0 && num(paint['stroke-opacity'], 1) > 0,
    strokeWidth: width,
    filled: !isNoPaint(paint.fill ?? 'black') && num(paint['fill-opacity'], 1) >= 0.5,
    fill: String(paint.fill ?? 'black').trim().toLowerCase(),
    stroke: String(paint.stroke ?? 'none').trim().toLowerCase(),
    fillRule: paint['fill-rule'] === 'evenodd' ? 'evenodd' : 'nonzero',
  }
}

// ── Walk ───────────────────────────────────────────────────────────────────

const moveSeg = (m, seg) => ({
  a: apply(m, seg.a),
  b: apply(m, seg.b),
  ...(seg.c1 ? { c1: apply(m, seg.c1), c2: apply(m, seg.c2) } : {}),
})

function findSvg(node) {
  if (node.tag === 'svg') return node
  for (const child of node.children) {
    const found = findSvg(child)
    if (found) return found
  }
  return null
}

function sizeOf(svg) {
  const box = String(svg.attrs.viewBox || '').split(/[\s,]+/).filter(Boolean).map(Number)
  if (box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0) return { w: box[2], h: box[3] }
  const [w, h] = [num(svg.attrs.width, 0), num(svg.attrs.height, 0)]
  return w > 0 && h > 0 ? { w, h } : null
}

/**
 * @param {string} markup  one <svg>…</svg> (a ``` fence or XML prolog around it is ignored)
 * @returns {{ size: {w,h}|null, elements: object[] } | null} null when there is no <svg>
 */
export function readSvgGeometry(markup) {
  const svg = findSvg(parseMarkup(markup))
  if (!svg) return null
  const classRules = readClassRules(markup)
  const elements = []
  const counts = {}
  const walk = (node, matrix, inherited) => {
    if (SKIPPED_TAGS.has(node.tag)) return
    const paint = paintOf(node, inherited, classRules)
    if (isHidden(paint)) return
    const here = node.attrs.transform ? multiply(matrix, parseTransform(node.attrs.transform)) : matrix
    const shape = SHAPES[node.tag]?.(node.attrs)
    if (shape) {
      counts[node.tag] = (counts[node.tag] || 0) + 1
      const subpaths = shape.subpaths
        .map(sub => ({ closed: sub.closed, segs: sub.segs.map(seg => moveSeg(here, seg)) }))
        .filter(sub => sub.segs.length)
      if (subpaths.length) {
        elements.push({
          name: node.attrs.id ? `${node.tag}#${node.attrs.id}` : `${node.tag} ${counts[node.tag]}`,
          order: elements.length,
          round: Boolean(shape.round),
          ...(shape.centre ? { centre: apply(here, shape.centre) } : {}),
          ...paintFacts(paint, here),
          subpaths,
        })
      }
    }
    for (const child of node.children) walk(child, here, paint)
  }
  for (const child of svg.children) walk(child, IDENTITY, paintOf(svg, {}, classRules))
  return { size: sizeOf(svg), elements }
}

/** A cubic as `steps` straight pieces; a straight segment as itself. */
export function flattenSeg(seg, steps = 8) {
  if (!seg.c1) return [seg.a, seg.b]
  const points = []
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps
    const u = 1 - t
    const [k0, k1, k2, k3] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
    points.push([
      k0 * seg.a[0] + k1 * seg.c1[0] + k2 * seg.c2[0] + k3 * seg.b[0],
      k0 * seg.a[1] + k1 * seg.c1[1] + k2 * seg.c2[1] + k3 * seg.b[1],
    ])
  }
  return points
}
