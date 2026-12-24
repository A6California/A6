/**
 * layoutDiagram — place a parsed graph inside a box, by diagram kind.
 *
 * The model says what connects to what (Mermaid) and, optionally, which
 * architecture of thought it is (flow, tree, cycle, hub, pyramid, steps,
 * timeline, layers, comparison, spectrum, tension). This decides where everything goes. Every layout is
 * deterministic and synchronous, so a page compiles in one pass, and every
 * size comes from measured label text, so boxes fit their words.
 *
 * Coordinates are relative to the diagram's top-left. Nothing here knows the
 * style: the caller passes a label font and spacing unit, and diagramLook
 * decides colour, line and corners.
 */

export const DIAGRAM_LAYOUTS = ['flow', 'tree', 'cycle', 'hub', 'pyramid', 'steps', 'timeline', 'layers', 'comparison', 'spectrum', 'tension']

const KIND_ALIASES = {
  loop: 'flow',
  sequence: 'flow',
  process: 'flow',
  chain: 'flow',
  causal: 'flow',
  hierarchy: 'tree',
  org: 'tree',
  decision: 'tree',
  feedback: 'cycle',
  circle: 'cycle',
  cluster: 'hub',
  constellation: 'hub',
  radial: 'hub',
  staircase: 'steps',
  stairs: 'steps',
  stack: 'layers',
  layer: 'layers',
  compare: 'comparison',
  contrast: 'comparison',
  versus: 'comparison',
  vs: 'comparison',
  columns: 'comparison',
  scale: 'spectrum',
  range: 'spectrum',
  continuum: 'spectrum',
  gradient: 'spectrum',
  balance: 'tension',
  tradeoff: 'tension',
  'trade-off': 'tension',
  seesaw: 'tension',
  polarity: 'tension',
}

const CHAR_W = { serif: 0.56, sans: 0.56, mono: 0.62 }
/** Share of a node's box a centered label may use (mirrors canvas labelFit). */
const LABEL_BOX = {
  rectangle: { w: 0.88, h: 0.86 },
  pill: { w: 0.78, h: 0.62 },
  ellipse: { w: 0.72, h: 0.72 },
  diamond: { w: 0.58, h: 0.58 },
  hexagon: { w: 0.78, h: 0.82 },
  triangle: { w: 0.54, h: 0.44 },
  trapezoid: { w: 0.72, h: 0.8 },
}

export function resolveKind(kind) {
  const key = String(kind || '').trim().toLowerCase()
  if (DIAGRAM_LAYOUTS.includes(key)) return key
  return KIND_ALIASES[key] || null
}

/** Character width in px for a label font (caps run wider in proportional faces). */
function charPx(font) {
  const base = CHAR_W[font.fontFamily] || 0.56
  const caps = font.textTransform === 'uppercase' && font.fontFamily !== 'mono' ? 1.14 : 1
  const tracking = 1 + Math.max(0, font.letterSpacing || 0) * 1.6
  return font.fontSize * base * caps * tracking
}

/** Widest explicit line of a label, in px. */
export function labelWidth(text, font) {
  return Math.max(...String(text || '').split('\n').map(line => line.length), 1) * charPx(font)
}

/** Lines a label wraps to at an inner width. */
export function labelLines(text, font, innerW) {
  const perLine = Math.max(3, Math.floor(innerW / charPx(font)))
  return String(text || '').split('\n').reduce((sum, line) => {
    // Wrap at word boundaries the way the browser will.
    let lines = 1
    let used = 0
    for (const word of line.split(/\s+/).filter(Boolean)) {
      const len = word.length
      if (used === 0) used = len
      else if (used + 1 + len <= perLine) used += 1 + len
      else {
        lines += 1
        used = len
      }
      while (used > perLine) {
        lines += 1
        used -= perLine
      }
    }
    return sum + lines
  }, 0)
}

function geoFor(shape) {
  if (shape === 'circle') return 'ellipse'
  if (shape === 'diamond') return 'diamond'
  if (shape === 'hexagon') return 'hexagon'
  if (shape === 'stadium') return 'pill'
  return 'rectangle'
}

/** Height an icon takes above a box label: the glyph and a small gap. */
export function iconRoom(font) {
  return Math.round(font.fontSize * 1.9)
}

/** Kinds whose boxes can carry an icon above the label. */
export const ICON_KINDS = ['flow', 'tree', 'cycle', 'hub', 'steps', 'layers', 'comparison', 'tension']

/**
 * Size one node so its label fits at the given font. `maxW` caps the width;
 * a long label wraps instead of widening the box.
 */
export function sizeNode(node, font, { maxW, minW, padY }) {
  const geo = geoFor(node.shape)
  const box = LABEL_BOX[geo] || LABEL_BOX.rectangle
  const lh = font.fontSize * (font.lineHeight || 1.25)
  const natural = labelWidth(node.label, font) / box.w + font.fontSize * 1.2
  let w = Math.max(minW, Math.min(maxW, natural))
  const lines = labelLines(node.label, font, w * box.w)
  let h = (lines * lh + padY * 2) / Math.min(1, box.h / 0.86) + (node.icon ? iconRoom(font) : 0)
  if (geo === 'ellipse') {
    w = Math.max(w, h)
    h = w
  }
  if (geo === 'diamond') h = Math.max(h, w * 0.62)
  return { geo, w: Math.ceil(w), h: Math.ceil(h), lines }
}

// ---------------------------------------------------------------------------
// Graph helpers

function adjacency(graph) {
  const out = new Map(graph.nodes.map(n => [n.id, []]))
  const inc = new Map(graph.nodes.map(n => [n.id, []]))
  for (const e of graph.edges) {
    if (e.from === e.to || !out.has(e.from) || !out.has(e.to)) continue
    out.get(e.from).push(e.to)
    inc.get(e.to).push(e.from)
  }
  return { out, inc }
}

/** Edges that close a cycle, found by DFS in reading order. */
export function backEdges(graph) {
  const { out } = adjacency(graph)
  const state = new Map()
  const back = new Set()
  const visit = (id) => {
    state.set(id, 1)
    for (const next of out.get(id) || []) {
      if (state.get(next) === 1) back.add(`${id}->${next}`)
      else if (!state.has(next)) visit(next)
    }
    state.set(id, 2)
  }
  for (const n of graph.nodes) if (!state.has(n.id)) visit(n.id)
  return back
}

/** Pick a layout from the graph's shape when the model did not name one. */
export function inferKind(graph) {
  const n = graph.nodes.length
  const edges = graph.edges.filter(e => e.from !== e.to)
  if (edges.length === 0) return n <= 6 ? 'flow' : 'hub'
  const { out, inc } = adjacency(graph)
  // A single ring: every node has one way in and one way out.
  // A ring drawn as a ring, unless the author asked for a row (LR/RL), which
  // reads as a flow with a loop back underneath.
  const row = graph.direction === 'LR' || graph.direction === 'RL'
  if (!row && n >= 3 && edges.length === n && graph.nodes.every(x => out.get(x.id).length === 1 && inc.get(x.id).length === 1)) return 'cycle'
  // A star: one node touches every edge.
  const degree = new Map(graph.nodes.map(x => [x.id, out.get(x.id).length + inc.get(x.id).length]))
  const top = Math.max(...degree.values())
  if (n >= 4 && top === edges.length && top === n - 1) return 'hub'
  // A tree: one root, every other node has one parent, and something branches.
  const roots = graph.nodes.filter(x => inc.get(x.id).length === 0)
  const branches = graph.nodes.some(x => out.get(x.id).length > 1)
  if (roots.length === 1 && graph.nodes.every(x => inc.get(x.id).length <= 1) && branches) return 'tree'
  return 'flow'
}

// ---------------------------------------------------------------------------
// Layered (flow, tree)

function rankNodes(graph, back) {
  const forward = graph.edges.filter(e => e.from !== e.to && !back.has(`${e.from}->${e.to}`))
  const rank = new Map(graph.nodes.map(n => [n.id, 0]))
  // Longest path; the graph is small, so relax until stable.
  for (let i = 0; i < graph.nodes.length; i += 1) {
    let changed = false
    for (const e of forward) {
      if (rank.get(e.to) < rank.get(e.from) + 1) {
        rank.set(e.to, rank.get(e.from) + 1)
        changed = true
      }
    }
    if (!changed) break
  }
  const ranks = []
  for (const n of graph.nodes) {
    const r = rank.get(n.id)
    ;(ranks[r] ||= []).push(n.id)
  }
  return { ranks: ranks.filter(Boolean), forward }
}

function orderRanks(ranks, forward) {
  const preds = new Map()
  const succs = new Map()
  for (const e of forward) {
    ;(preds.get(e.to) || preds.set(e.to, []).get(e.to)).push(e.from)
    ;(succs.get(e.from) || succs.set(e.from, []).get(e.from)).push(e.to)
  }
  const pos = new Map()
  const index = () => ranks.forEach(r => r.forEach((id, i) => pos.set(id, i)))
  index()
  const sweep = (list, neighbours) => {
    const keyed = list.map((id, i) => {
      const ns = neighbours.get(id) || []
      return { id, key: ns.length ? ns.reduce((s, x) => s + pos.get(x), 0) / ns.length : i }
    })
    keyed.sort((a, b) => a.key - b.key)
    return keyed.map(k => k.id)
  }
  for (let iter = 0; iter < 3; iter += 1) {
    for (let r = 1; r < ranks.length; r += 1) {
      ranks[r] = sweep(ranks[r], preds)
      index()
    }
    for (let r = ranks.length - 2; r >= 0; r -= 1) {
      ranks[r] = sweep(ranks[r], succs)
      index()
    }
  }
  return { preds, succs }
}

/** Place a rank's nodes along the cross axis near their desired centres. */
function placeRank(ids, sizeOf, desired, gap) {
  const placed = []
  let cursor = -Infinity
  for (const id of ids) {
    const s = sizeOf(id)
    const want = desired.get(id) - s / 2
    const at = Math.max(want, cursor)
    placed.push({ id, at })
    cursor = at + s + gap
  }
  // Shift the run so it sits on its targets on average.
  const drift = placed.reduce((sum, p) => sum + (p.at + sizeOf(p.id) / 2 - desired.get(p.id)), 0) / Math.max(1, placed.length)
  const out = new Map()
  for (const p of placed) out.set(p.id, p.at - drift + sizeOf(p.id) / 2)
  return out
}

function layered(graph, { dir, font, width, unit, uniform, edgeLabelW, back, loopRouting = 'elbow', force = false }) {
  const horizontal = dir === 'LR' || dir === 'RL'
  const { ranks, forward } = rankNodes(graph, back)
  const { preds, succs } = orderRanks(ranks, forward)
  const byId = new Map(graph.nodes.map(n => [n.id, n]))

  const minW = font.fontSize * 6
  const crossGap = unit * (horizontal ? 1 : 1.1)
  const loops = graph.edges.some(e => back.has(`${e.from}->${e.to}`))
  const fit = (maxW, mainGap) => {
    const sizes = new Map(graph.nodes.map(n => [n.id, sizeNode(n, font, { maxW, minW, padY: font.fontSize * 0.95 })]))
    if (uniform) {
      // A row of equal boxes reads as a set: same width, same height.
      const groupOf = horizontal ? () => 'all' : (id) => ranks.findIndex(r => r.includes(id))
      const groups = new Map()
      for (const [id, s] of sizes) {
        const g = groupOf(id)
        const cur = groups.get(g) || { w: 0, h: 0 }
        groups.set(g, { w: Math.max(cur.w, s.w), h: Math.max(cur.h, s.h) })
      }
      for (const [id, s] of sizes) {
        if (s.geo !== 'rectangle' && s.geo !== 'pill') continue
        const g = groups.get(groupOf(id))
        sizes.set(id, { ...s, w: g.w, h: horizontal ? g.h : Math.max(s.h, g.h) })
      }
    }
    const mainOf = (id) => (horizontal ? sizes.get(id).w : sizes.get(id).h)
    const crossOf = (id) => (horizontal ? sizes.get(id).h : sizes.get(id).w)
    // Main axis: ranks one after another.
    const rankMain = []
    let m = 0
    for (const r of ranks) {
      const thick = Math.max(...r.map(mainOf))
      rankMain.push({ start: m, thick })
      m += thick + mainGap
    }
    const mainExtent = m - mainGap
    // Cross axis: down pass from parents, then centre parents over children.
    const centre = new Map()
    ranks.forEach((r, ri) => {
      const desired = new Map(r.map((id, i) => {
        const ps = (preds.get(id) || []).filter(p => centre.has(p))
        return [id, ps.length && ri > 0 ? ps.reduce((s, p) => s + centre.get(p), 0) / ps.length : i * (crossOf(id) + crossGap)]
      }))
      for (const [id, c] of placeRank(r, crossOf, desired, crossGap)) centre.set(id, c)
    })
    for (let ri = ranks.length - 2; ri >= 0; ri -= 1) {
      const r = ranks[ri]
      const desired = new Map(r.map(id => {
        const ss = succs.get(id) || []
        return [id, ss.length ? ss.reduce((s, x) => s + centre.get(x), 0) / ss.length : centre.get(id)]
      }))
      for (const [id, c] of placeRank(r, crossOf, desired, crossGap)) centre.set(id, c)
    }
    let lo = Infinity
    let hi = -Infinity
    for (const [id, c] of centre) {
      lo = Math.min(lo, c - crossOf(id) / 2)
      hi = Math.max(hi, c + crossOf(id) / 2)
    }
    return { sizes, rankMain, centre, lo, crossExtent: hi - lo, mainExtent }
  }

  const labelRoom = Math.max(0, ...forward.filter(e => e.label).map(e => edgeLabelW(e.label)))
  // Arrows need visible length between boxes, so boxes narrow (labels wrap)
  // before the gaps shrink.
  const idealGap = Math.max(unit * 3.2, labelRoom + unit * 1.4)
  const minGap = Math.max(unit * 2.4, labelRoom + unit)
  const minBox = font.fontSize * 6
  let maxW = font.fontSize * 16
  let gap = idealGap
  let g = fit(maxW, gap)
  const fits = () => (horizontal ? g.mainExtent : g.crossExtent) <= width
  for (let i = 0; i < 10 && !fits(); i += 1) {
    if (maxW > minBox) maxW = Math.max(minBox, maxW * 0.85)
    else if (gap > minGap) gap = Math.max(minGap, gap * 0.8)
    else break
    g = fit(maxW, gap)
  }
  if (!fits() && !force) return null

  const mainSize = horizontal ? g.mainExtent : g.crossExtent
  const offsetX = Math.max(0, (width - mainSize) / 2)
  // Loops run outside the row: alternate below and above so nested loops
  // do not cross, and reserve the depth each route will take.
  const backList = graph.edges.filter(e => back.has(`${e.from}->${e.to}`))
  const loopSideOf = new Map()
  const band = { after: 0, before: 0 }
  backList.forEach((e, i) => {
    const side = i % 2 === 0 ? 'after' : 'before'
    loopSideOf.set(`${e.from}->${e.to}`, side)
    const ra = ranks.findIndex(r => r.includes(e.from))
    const rb = ranks.findIndex(r => r.includes(e.to))
    const span = Math.abs(g.rankMain[ra].start - g.rankMain[rb].start)
    const depth = loopRouting === 'curved' ? 32 + 0.75 * Math.max(48, span * 0.38) : 40
    const labelH = e.label ? font.fontSize * 1.8 : 0
    band[side] = Math.max(band[side], depth + labelH / 2 + unit * 0.5)
  })
  const loopBand = band.after + band.before
  const nodes = graph.nodes.map(n => {
    const s = g.sizes.get(n.id)
    const ri = ranks.findIndex(r => r.includes(n.id))
    const rm = g.rankMain[ri]
    const mainStart = rm.start + (rm.thick - (horizontal ? s.w : s.h)) / 2
    const crossStart = g.centre.get(n.id) - (horizontal ? s.h : s.w) / 2 - g.lo
    let x = horizontal ? mainStart : crossStart
    let y = horizontal ? crossStart + band.before : mainStart
    if (dir === 'RL') x = g.mainExtent - x - s.w
    if (dir === 'BT') y = g.mainExtent - y - s.h
    return { ...byId.get(n.id), x: x + offsetX, y, w: s.w, h: s.h, geo: s.geo }
  })
  const height = horizontal ? g.crossExtent + loopBand : g.mainExtent
  const sides = { LR: ['e', 'w'], RL: ['w', 'e'], TB: ['s', 'n'], BT: ['n', 's'] }[dir]
  const loopSides = horizontal ? { after: 's', before: 'n' } : { after: 'e', before: 'w' }
  const edges = graph.edges.filter(e => e.from !== e.to).map(e => {
    const key = `${e.from}->${e.to}`
    const isBack = back.has(key)
    const loopSide = loopSides[loopSideOf.get(key) || 'after']
    return { ...e, back: isBack, fromSide: isBack ? loopSide : sides[0], toSide: isBack ? loopSide : sides[1] }
  })
  return { nodes, edges, extras: [], w: width, h: Math.ceil(height), dir }
}

// ---------------------------------------------------------------------------
// Radial (cycle, hub)

function ringOrder(graph) {
  const { out } = adjacency(graph)
  const seen = new Set()
  const order = []
  let id = graph.nodes[0].id
  while (id && !seen.has(id)) {
    seen.add(id)
    order.push(id)
    id = (out.get(id) || []).find(x => !seen.has(x))
  }
  for (const n of graph.nodes) if (!seen.has(n.id)) order.push(n.id)
  return order
}

function radial(graph, { kind, font, width, unit }) {
  const byId = new Map(graph.nodes.map(n => [n.id, n]))
  const { out, inc } = adjacency(graph)
  let hub = null
  if (kind === 'hub') {
    hub = graph.nodes.reduce((best, n) => {
      const d = out.get(n.id).length + inc.get(n.id).length
      return !best || d > best.d ? { id: n.id, d } : best
    }, null).id
  }
  const ring = (kind === 'cycle' ? ringOrder(graph) : graph.nodes.map(n => n.id)).filter(id => id !== hub)
  const count = ring.length
  const maxW = Math.max(font.fontSize * 6, Math.min(font.fontSize * 12, width / Math.max(2.4, Math.ceil(count / 2) + 0.8)))
  const sizes = new Map(graph.nodes.map(n => [n.id, sizeNode(n, font, { maxW, minW: font.fontSize * 5, padY: font.fontSize * 0.7 })]))
  // Equal ring boxes read as peers.
  const ringW = Math.max(...ring.map(id => sizes.get(id).w))
  const ringH = Math.max(...ring.map(id => sizes.get(id).h))
  for (const id of ring) if (sizes.get(id).geo === 'rectangle' || sizes.get(id).geo === 'pill') sizes.set(id, { ...sizes.get(id), w: ringW, h: ringH })
  const rx = Math.max(ringW * 0.8, (width - ringW) / 2)
  const hubSize = hub ? sizes.get(hub) : { w: 0, h: 0 }
  // Tall enough that neighbours do not touch, flat enough to suit a page.
  const minRy = count <= 2 ? ringH : (ringH + unit) / (2 * Math.sin(Math.PI / count))
  let ry = Math.max(minRy, hub ? hubSize.h / 2 + ringH + unit * 1.5 : ringH * 1.3, Math.min(rx * 0.62, rx))
  // Open the ring until no box crowds the hub: a connector needs room to read.
  if (hub) {
    const clear = Math.max(unit * 2.5, font.fontSize * 2)
    const crowded = () => ring.some((id, i) => {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, count)
      const s = sizes.get(id)
      const dx = Math.abs(rx * Math.cos(a)) - (s.w + hubSize.w) / 2
      const dy = Math.abs(ry * Math.sin(a)) - (s.h + hubSize.h) / 2
      return Math.max(dx, dy) < clear
    })
    for (let i = 0; i < 24 && crowded(); i += 1) ry *= 1.08
  }
  const cx = width / 2
  const cy = ry + ringH / 2
  const nodes = []
  ring.forEach((id, i) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, count)
    const s = sizes.get(id)
    nodes.push({ ...byId.get(id), x: cx + rx * Math.cos(a) - s.w / 2, y: cy + ry * Math.sin(a) - s.h / 2, w: s.w, h: s.h, geo: s.geo })
  })
  if (hub) nodes.push({ ...byId.get(hub), x: cx - hubSize.w / 2, y: cy - hubSize.h / 2, w: hubSize.w, h: hubSize.h, geo: hubSize.geo })
  // Around a ring, leave along the direction of travel and arrive from
  // behind, so each connector reads as part of one loop.
  const angleOf = new Map(ring.map((id, i) => [id, -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, count)]))
  const sideOf = (dx, dy) => (Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'e' : 'w') : (dy > 0 ? 's' : 'n'))
  const next = (id) => ring[(ring.indexOf(id) + 1) % count]
  // Spokes leave the hub from the side facing their box; spokes that share a
  // side fan out along it instead of starting from one point.
  const spoke = new Map()
  if (hub) {
    const bySide = new Map()
    ring.forEach((id, i) => {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, count)
      const dx = rx * Math.cos(a)
      const dy = ry * Math.sin(a)
      const s = sizes.get(id)
      const hubSide = sideOf(dx / hubSize.w, dy / hubSize.h)
      const nodeSide = sideOf(-dx / s.w, -dy / s.h)
      const along = hubSide === 'n' || hubSide === 's' ? dx : dy
      if (!bySide.has(hubSide)) bySide.set(hubSide, [])
      bySide.get(hubSide).push({ id, along, nodeSide })
    })
    for (const [side, list] of bySide) {
      list.sort((p, q) => p.along - q.along)
      list.forEach((item, k) => {
        const t = list.length === 1 ? 0.5 : 0.5 + 0.36 * ((k / (list.length - 1)) - 0.5)
        spoke.set(item.id, { hubAnchor: { side, t: Math.round(t * 1000) / 1000 }, nodeSide: item.nodeSide })
      })
    }
  }
  const edges = graph.edges.filter(e => e.from !== e.to).map(e => {
    if (hub && (e.from === hub || e.to === hub)) {
      const other = e.from === hub ? e.to : e.from
      const sp = spoke.get(other)
      if (sp) {
        const hubEnd = { side: sp.hubAnchor.side, t: sp.hubAnchor.t }
        return e.from === hub
          ? { ...e, back: false, fromSide: hubEnd.side, fromT: hubEnd.t, toSide: sp.nodeSide }
          : { ...e, back: false, fromSide: sp.nodeSide, toSide: hubEnd.side, toT: hubEnd.t }
      }
    }
    if (kind !== 'cycle' || next(e.from) !== e.to) return { ...e, back: false, fromSide: null, toSide: null }
    const a = angleOf.get(e.from)
    const b = angleOf.get(e.to)
    return { ...e, back: false, fromSide: sideOf(-Math.sin(a) * rx, Math.cos(a) * ry), toSide: sideOf(Math.sin(b) * rx, -Math.cos(b) * ry) }
  })
  return { nodes, edges, extras: [], w: width, h: Math.ceil(ry * 2 + ringH), hub }
}

// ---------------------------------------------------------------------------
// Ordered (pyramid, steps, layers, timeline): order carries the meaning.

function ordered(graph, { kind, font, width, unit }) {
  const list = [...graph.nodes].sort((a, b) => a.order - b.order)
  const n = list.length
  const lh = font.fontSize * (font.lineHeight || 1.25)
  const nodes = []
  const extras = []
  let height = 0
  if (kind === 'pyramid') {
    // Sized from the type, so the page's fit loop can shrink it with the text.
    const base = Math.min(width, Math.max(width * 0.72, font.fontSize * 26))
    // The apex tier is taller: a triangle only has room for words near its base.
    const weights = list.map((_, i) => (i === 0 ? 1.7 : 1))
    const total = weights.reduce((a, b) => a + b, 0)
    const linesMax = Math.max(...list.map(x => labelLines(x.label, font, (base / n) * 0.66)))
    // A little over half as tall as its base: wide tiers leave room for words.
    const unitH = Math.max(unit * 2.6, linesMax * lh + font.fontSize * 1.4, (base * 0.56) / total)
    const H = unitH * total
    const left = (width - base) / 2
    let top = 0
    list.forEach((node, i) => {
      const h = unitH * weights[i]
      const wTop = (base * top) / H
      const wBottom = (base * (top + h)) / H
      nodes.push({ ...node, x: left + (base - wBottom) / 2, y: top, w: wBottom, h, geo: i === 0 ? 'triangle' : 'trapezoid', taper: i === 0 ? 0 : wTop / wBottom })
      top += h
    })
    height = H
  } else if (kind === 'steps') {
    const colW = width / n
    const lines = Math.max(...list.map(x => labelLines(x.label, font, colW * 0.8)))
    const baseH = Math.max(unit * 3, lines * lh + font.fontSize * 1.6) + (list.some(x => x.icon) ? iconRoom(font) : 0)
    const rise = baseH * 0.75
    height = baseH + rise * (n - 1)
    list.forEach((node, i) => {
      const h = baseH + rise * i
      nodes.push({ ...node, x: i * colW, y: height - h, w: colW, h, geo: 'rectangle' })
    })
  } else if (kind === 'layers') {
    const w = width * 0.86
    const lines = Math.max(...list.map(x => labelLines(x.label, font, w * 0.8)))
    const layerH = Math.max(unit * 2.4, lines * lh + font.fontSize * 1.4) + (list.some(x => x.icon) ? iconRoom(font) : 0)
    const gap = unit * 0.5
    list.forEach((node, i) => {
      nodes.push({ ...node, x: (width - w) / 2, y: i * (layerH + gap), w, h: layerH, geo: 'rectangle' })
    })
    height = n * layerH + (n - 1) * gap
  } else {
    // timeline: a rule with a dot per moment and its label underneath.
    const slot = width / n
    const dot = Math.max(8, Math.round(font.fontSize * 0.7))
    const lines = Math.max(...list.map(x => labelLines(x.label, font, slot * 0.86)))
    const labelH = lines * lh + font.fontSize * 0.6
    const axisY = dot
    extras.push({ kind: 'axis', x: 0, y: axisY, w: width })
    list.forEach((node, i) => {
      const cx = slot * (i + 0.5)
      extras.push({ kind: 'dot', x: cx - dot / 2, y: axisY - dot / 2, w: dot, h: dot })
      nodes.push({ ...node, x: cx - slot * 0.46, y: axisY + dot + unit * 0.6, w: slot * 0.92, h: labelH, geo: 'rectangle', bare: true })
    })
    height = axisY + dot + unit * 0.6 + labelH
  }
  return { nodes, edges: [], extras, w: width, h: Math.ceil(height) }
}

// ---------------------------------------------------------------------------
// Comparison: side-by-side columns, a header box over the items it holds.

/**
 * Columns come from subgraphs (the title heads the column) or, without them,
 * from the graph's roots and the nodes they point at. Arrows between two
 * headers stay; a header's arrows to its own items are said by the stacking.
 */
function comparisonColumns(graph) {
  const byId = new Map(graph.nodes.map(n => [n.id, n]))
  const groups = (graph.groups || []).filter(g => g.members.some(id => byId.has(id)))
  if (groups.length >= 2) {
    return groups.map(g => {
      // An edge may name the subgraph itself; that node is the column's header.
      const named = byId.get(g.id)
      const header = named ? { ...named, label: g.title || named.label } : { id: `__col_${g.id}`, label: g.title || g.id, shape: 'box', order: -1, synthetic: true }
      return { header, items: g.members.filter(id => id !== g.id).map(id => byId.get(id)).filter(Boolean) }
    })
  }
  const { out, inc } = adjacency(graph)
  const roots = graph.nodes.filter(n => inc.get(n.id).length === 0)
  const heads = roots.length >= 2 ? roots : graph.nodes.filter(n => out.get(n.id).length > 0 && out.get(n.id).some(id => !out.get(id)?.length))
  const taken = new Set(heads.map(n => n.id))
  return heads.map(head => {
    const items = []
    const walk = (id) => {
      for (const next of out.get(id) || []) {
        if (taken.has(next)) continue
        taken.add(next)
        items.push(byId.get(next))
        walk(next)
      }
    }
    walk(head.id)
    return { header: head, items }
  })
}

function comparison(graph, { font, width, unit }) {
  const cols = comparisonColumns(graph)
  if (cols.length < 2) return null
  const n = cols.length
  const headerIds = new Set(cols.map(c => c.header.id))
  const linked = graph.edges.some(e => headerIds.has(e.from) && headerIds.has(e.to) && e.from !== e.to)
  // Room between columns for an arrow when headers link, a rule when not.
  const gap = linked ? Math.max(unit * 3.2, font.fontSize * 3.4) : Math.max(unit * 2, font.fontSize * 2)
  const colW = (width - gap * (n - 1)) / n
  const padY = font.fontSize * 0.75
  const headFont = { ...font }
  const headers = cols.map(c => sizeNode({ ...c.header, shape: 'box' }, headFont, { maxW: colW, minW: colW, padY: padY * 1.2 }))
  const headerH = Math.max(...headers.map(s => s.h))
  const itemGap = unit * 0.7
  const nodes = []
  const extras = []
  // Item rows line up across columns, like a printed comparison table.
  const rows = Math.max(...cols.map(c => c.items.length))
  const rowH = Array.from({ length: rows }, (_, r) => Math.max(0, ...cols.map(c => (c.items[r]
    ? sizeNode({ ...c.items[r], shape: 'box' }, font, { maxW: colW * 0.9, minW: colW * 0.9, padY }).h
    : 0))))
  let height = headerH
  cols.forEach((col, i) => {
    const x = i * (colW + gap)
    nodes.push({ ...col.header, x, y: 0, w: colW, h: headerH, geo: 'rectangle', focus: true })
    let y = headerH + unit * 1.1
    col.items.forEach((item, r) => {
      nodes.push({ ...item, x: x + colW * 0.05, y, w: colW * 0.9, h: rowH[r], geo: 'rectangle' })
      y += rowH[r] + itemGap
    })
    if (col.items.length) height = Math.max(height, y - itemGap)
  })
  if (!linked) {
    for (let i = 1; i < n; i += 1) extras.push({ kind: 'rule', x: i * (colW + gap) - gap / 2, y: 0, w: 1, h: height })
  }
  const edges = graph.edges
    .filter(e => headerIds.has(e.from) && headerIds.has(e.to) && e.from !== e.to)
    .map(e => {
      const a = cols.findIndex(c => c.header.id === e.from)
      const b = cols.findIndex(c => c.header.id === e.to)
      return { ...e, back: false, fromSide: a < b ? 'e' : 'w', toSide: a < b ? 'w' : 'e' }
    })
  return { nodes, edges, extras, w: width, h: Math.ceil(height) }
}

// ---------------------------------------------------------------------------
// Spectrum: a band shading from one pole to the other, ideas placed along it.

const SPECTRUM_BANDS = 12

function spectrum(graph, { font, width, unit }) {
  const list = [...graph.nodes].sort((a, b) => a.order - b.order)
  const n = list.length
  const lh = font.fontSize * (font.lineHeight || 1.25)
  const bandH = Math.max(unit * 1.2, font.fontSize * 1.1)
  const extras = []
  const step = width / SPECTRUM_BANDS
  for (let i = 0; i < SPECTRUM_BANDS; i += 1) {
    extras.push({ kind: 'band', x: i * step, y: 0, w: step + (i < SPECTRUM_BANDS - 1 ? 0.5 : 0), h: bandH, t: i / (SPECTRUM_BANDS - 1), first: i === 0, last: i === SPECTRUM_BANDS - 1 })
  }
  // Each idea sits at its place on the band: poles at the ends.
  const slot = n > 1 ? width / n : width
  const labelW = Math.min(slot * 0.96, font.fontSize * 12)
  const lines = Math.max(...list.map(x => labelLines(x.label, font, labelW * 0.92)))
  const tick = Math.max(6, Math.round(unit * 0.8))
  const labelY = bandH + tick + unit * 0.4
  const labelH = lines * lh + font.fontSize * 0.4
  const nodes = list.map((node, i) => {
    const at = n > 1 ? (i / (n - 1)) * width : width / 2
    const x = Math.max(0, Math.min(width - labelW, at - labelW / 2))
    extras.push({ kind: 'tick', x: at - 0.75, y: bandH, w: 1.5, h: tick })
    return { ...node, x, y: labelY, w: labelW, h: labelH, geo: 'rectangle', bare: true, focus: node.focus || (n > 2 && (i === 0 || i === n - 1)) }
  })
  return { nodes, edges: [], extras, w: width, h: Math.ceil(labelY + labelH) }
}

// ---------------------------------------------------------------------------
// Tension: two ideas balanced on a beam, what holds them on the fulcrum.

function tension(graph, { font, width, unit }) {
  const list = [...graph.nodes].sort((a, b) => a.order - b.order)
  const warnings = list.length > 3 ? ['A tension diagram balances two ideas and an optional middle; drew the first three nodes.'] : []
  const [left, right, middle] = list
  const beamW = Math.min(width, Math.max(width * 0.82, font.fontSize * 24))
  const bx = (width - beamW) / 2
  const endW = Math.min(beamW * 0.42, Math.max(font.fontSize * 8, beamW * 0.34))
  const sizes = [left, right].filter(Boolean).map(x => sizeNode({ ...x, shape: 'box' }, font, { maxW: endW, minW: endW, padY: font.fontSize * 0.95 }))
  const endH = Math.max(...sizes.map(s => s.h))
  const beamH = Math.max(3, Math.round(unit * 0.45))
  const beamY = endH + unit * 0.3
  const fulcrumH = Math.max(unit * 3, font.fontSize * 3)
  const fulcrumW = fulcrumH * 1.15
  const extras = [
    { kind: 'beam', x: bx, y: beamY, w: beamW, h: beamH },
    { kind: 'fulcrum', x: width / 2 - fulcrumW / 2, y: beamY + beamH, w: fulcrumW, h: fulcrumH },
  ]
  const nodes = []
  if (left) nodes.push({ ...left, x: bx, y: 0, w: endW, h: endH, geo: 'rectangle' })
  if (right) nodes.push({ ...right, x: bx + beamW - endW, y: 0, w: endW, h: endH, geo: 'rectangle' })
  let height = beamY + beamH + fulcrumH
  if (middle) {
    const w = Math.min(width, font.fontSize * 16)
    const lh = font.fontSize * (font.lineHeight || 1.25)
    const h = labelLines(middle.label, font, w * 0.9) * lh + font.fontSize * 0.4
    nodes.push({ ...middle, x: width / 2 - w / 2, y: height + unit * 0.5, w, h, geo: 'rectangle', bare: true })
    height += unit * 0.5 + h
  }
  return { nodes, edges: [], extras, w: width, h: Math.ceil(height), warnings }
}

/**
 * Lay out a graph.
 *
 * @param {object} graph   from parseMermaid
 * @param {object} opts
 * @param {string} [opts.kind]  one of DIAGRAM_LAYOUTS (or an alias); inferred when absent
 * @param {object} opts.font    label type token (fontFamily, fontSize, lineHeight, textTransform)
 * @param {number} opts.width   available width in px
 * @param {number} opts.unit    style spacing unit in px
 * @param {(label: string) => number} [opts.edgeLabelW] width of an edge label
 */
export function layoutDiagram(graph, { kind, font, width, unit, loopRouting = 'elbow', edgeLabelW = (t) => labelWidth(t, font) + font.fontSize }) {
  const warnings = []
  let resolved = resolveKind(kind)
  if (kind && !resolved) warnings.push(`Unknown diagram kind "${kind}"; chose one from the graph. Kinds: ${DIAGRAM_LAYOUTS.join(', ')}.`)
  resolved ||= inferKind(graph)
  if ((resolved === 'cycle' || resolved === 'hub') && graph.nodes.length < 3) resolved = 'flow'

  if (resolved === 'pyramid' || resolved === 'steps' || resolved === 'layers' || resolved === 'timeline') {
    return { ...ordered(graph, { kind: resolved, font, width, unit }), kind: resolved, warnings }
  }
  if (resolved === 'cycle' || resolved === 'hub') {
    return { ...radial(graph, { kind: resolved, font, width, unit }), kind: resolved, warnings }
  }
  if (resolved === 'spectrum') {
    return { ...spectrum(graph, { font, width, unit }), kind: resolved, warnings }
  }
  if (resolved === 'tension') {
    const out = tension(graph, { font, width, unit })
    return { ...out, kind: resolved, warnings: [...warnings, ...out.warnings] }
  }
  if (resolved === 'comparison') {
    const out = comparison(graph, { font, width, unit })
    if (out) return { ...out, kind: resolved, warnings }
    warnings.push('A comparison needs two or more columns (subgraphs, or two roots with items); drew it as a flow.')
    resolved = 'flow'
  }
  const back = backEdges(graph)
  const wanted = graph.direction || (resolved === 'tree' ? 'TB' : 'LR')
  const tries = [wanted, ...(wanted === 'LR' || wanted === 'RL' ? ['TB'] : ['LR'])]
  for (const dir of tries) {
    const out = layered(graph, { dir, font, width, unit, uniform: true, edgeLabelW, back, loopRouting })
    if (out) {
      if (dir !== wanted) warnings.push(`The ${wanted} diagram was too wide for the page; drew it ${dir} instead.`)
      return { ...out, kind: resolved, warnings }
    }
  }
  // Last resort: draw it anyway, smallest boxes, and say so.
  warnings.push('The diagram is too wide for the page even with small boxes; cut nodes or split it across pages.')
  const forced = layered(graph, { dir: 'TB', font, width, unit, uniform: true, edgeLabelW, back, loopRouting, force: true })
  return { ...forced, kind: resolved, warnings }
}
