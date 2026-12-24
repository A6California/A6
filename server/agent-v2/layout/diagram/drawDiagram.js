/**
 * drawDiagram — turn a Mermaid diagram block into native canvas shapes in a
 * style.
 *
 * Nodes become labelled primitives (box, pill, circle, diamond, triangle,
 * trapezoid) and edges become connectors bound to those nodes, so the result
 * stays a live diagram on the board: drag a box and its arrows follow,
 * double-click to retype a label. Type, colour, line weight, corners, dash,
 * routing and hand-drawn character all come from the style card.
 */

import { parseMermaid } from './parseMermaid.js'
import { ICON_KINDS, layoutDiagram, labelWidth, resolveKind } from './layoutDiagram.js'
import { cornerRadius, diagramLook, nodeFill } from './diagramLook.js'
import { trackingEm } from '../../style/styleCard.js'
import { contrastRatio } from '../../../../src/canvas-engine/utils/colorContrast.js'

/** Normalize the model's diagram block. Returns null when there is nothing to draw. */
export function normalizeDiagramBlock(raw) {
  const mermaid = typeof raw.mermaid === 'string' ? raw.mermaid.trim().slice(0, 6000)
    : typeof raw.source === 'string' ? raw.source.trim().slice(0, 6000) : ''
  if (!mermaid) return null
  const graph = parseMermaid(mermaid)
  return {
    type: 'diagram',
    mermaid,
    kind: typeof raw.kind === 'string' ? raw.kind.trim().slice(0, 24) : '',
    caption: typeof raw.caption === 'string' ? raw.caption.trim().slice(0, 160) : '',
    framed: typeof raw.framed === 'boolean' ? raw.framed : null,
    graph,
  }
}

function cased(text, token) {
  return token.textTransform === 'uppercase' ? String(text).toUpperCase() : String(text)
}

/**
 * The type role that labels diagram boxes. A card that says which role sits
 * "inside boxes" or "in diagrams" wins; otherwise the label role does.
 */
export function nodeRole(card) {
  const order = ['label', 'emphasis', 'heading', 'body']
  const named = order.find(role => /\b(box|boxes|node|nodes|diagram|diagrams|tile|tiles)\b/.test(String(card.type[role]?.character || '').toLowerCase()))
  return card.type[named || 'label']
}

/** Fonts for node and edge labels, from the card at this scale. */
function fontsFor(card, S) {
  const body = S.body.fontSize
  const role = nodeRole(card)
  // Box labels read at about body size, as in printed diagrams.
  const size = Math.round(Math.min(body * 1.05, Math.max(body * 0.85, S.caption.fontSize)))
  const node = {
    fontFamily: role.family,
    fontSize: size,
    fontWeight: Math.max(400, role.weight),
    lineHeight: 1.25,
    color: card.palette.ink,
    ...(role.case === 'upper' ? { textTransform: 'uppercase' } : {}),
    ...(trackingEm(role.tracking) > 0.03 ? { letterSpacing: 0.06 } : {}),
  }
  const edge = { ...node, fontSize: Math.max(9, Math.round(size * 0.82)), fontWeight: 400, color: card.palette.muted, fontFamily: card.type.label.family }
  delete edge.textTransform
  delete edge.letterSpacing
  return { node, edge }
}

/**
 * Plan a diagram at a width: parse result → laid-out nodes and edges, and
 * the height it needs. Called while the page measures, then again to draw.
 */
export function planDiagram(block, { card, S, width, unit, maxHeight = Infinity }) {
  if (!block.graph?.ok) return { ok: false, error: block.graph?.error || 'Diagram has no nodes.', height: 0 }
  const look = diagramLook(card)
  const base = fontsFor(card, S)
  // A comparison turns its subgraphs into columns; other kinds outline them.
  const groups = resolveKind(block.kind) === 'comparison' ? [] : block.graph.groups || []
  const framed = block.framed ?? look.framed
  const lay = (scale) => {
    const fonts = scale === 1 ? base : {
      node: { ...base.node, fontSize: Math.round(base.node.fontSize * scale) },
      edge: { ...base.edge, fontSize: Math.round(base.edge.fontSize * Math.min(scale, 1.2)) },
    }
    // Room for subgraph outlines and their titles around the nodes.
    const inset = groups.length ? Math.round(unit * 0.8 + fonts.edge.fontSize * 1.6) : 0
    const layout = layoutDiagram(block.graph, {
      kind: block.kind,
      font: fonts.node,
      width: width - inset * 2,
      unit,
      loopRouting: routingFor('flow', { back: true }, look),
      edgeLabelW: (t) => labelWidth(t, fonts.edge) + fonts.edge.fontSize * 1.6,
    })
    return { ok: true, layout, look, fonts, framed, groups, inset, height: layout.h + inset * 2, warnings: [...(block.graph.warnings || []), ...(layout.warnings || [])] }
  }
  // A diagram reads at the size of the page's text or a little larger: grow
  // the labels while the drawing still fits the width as asked and leaves
  // the page room for its words.
  const first = lay(1)
  for (const scale of [2, 1.8, 1.6, 1.4, 1.25, 1.1]) {
    const plan = lay(scale)
    const sameShape = plan.layout.dir === first.layout.dir && plan.warnings.length === first.warnings.length
    const inside = plan.layout.nodes.every(n => n.x >= -0.5 && n.x + n.w <= width - plan.inset * 2 + 0.5)
    // Never grow type until a word has to break inside its box.
    const wordsFit = plan.layout.nodes.every(n => String(n.label).split(/\s+/).every(word => labelWidth(word, plan.fonts.node) <= n.w * 0.84))
    if (sameShape && inside && wordsFit && plan.height <= maxHeight) return plan
  }
  // Too tall even at the page's text size: step down rather than overflow.
  if (first.height > maxHeight) {
    for (const scale of [0.9, 0.8]) {
      const plan = lay(scale)
      if (plan.height <= maxHeight) return plan
    }
    return lay(0.8)
  }
  return first
}

/** Mix two hex colours; falls back to the first when either is not hex. */
export function mixHex(a, b, t) {
  const parse = (c) => {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(c || '').trim())
    if (!m) return null
    const hex = m[1].length === 3 ? m[1].split('').map(ch => ch + ch).join('') : m[1]
    return [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16))
  }
  const x = parse(a)
  const y = parse(b)
  if (!x || !y) return a
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`
}

/** The two poles of a spectrum band: two accents when the style has them, else paper to ink. */
function spectrumPoles(look, p) {
  const [a, b] = look.accents
  if (a && b && a !== b) return [a, b]
  return [mixHex(p.paper, p.ink, 0.08), mixHex(p.paper, p.ink, 0.72)]
}

function labelColorOn(fill, defaultColor, paper) {
  if (!fill || fill === 'none') return defaultColor
  const onDefault = contrastRatio(defaultColor, fill)
  const onPaper = contrastRatio(paper, fill)
  return onDefault < 4.5 && onPaper > onDefault ? paper : defaultColor
}

function routingFor(kind, edge, look) {
  if (edge.back) return look.routing === 'curved' ? 'curved' : 'elbow'
  if (kind === 'tree') return look.routing === 'curved' ? 'curved' : 'elbow'
  if (kind === 'cycle') return look.routing || 'curved'
  return look.routing || 'direct'
}

/**
 * Emit the diagram's shapes at (x, y). `emit(type, config, role)` receives
 * plain create configs; the page adds parent and source metadata.
 */
export function drawDiagram(plan, { x: left, y: top, card, unit, id, emit }) {
  let y = top
  const { layout, look, fonts } = plan
  y += plan.inset || 0
  const x = left + (plan.inset || 0)
  const p = card.palette
  const nodeIds = new Map()
  const abs = (n) => ({ x: x + n.x, y: y + n.y })

  // Subgraph outlines go first so they sit behind the nodes.
  for (const group of plan.groups) {
    const members = layout.nodes.filter(n => group.members.includes(n.id))
    if (!members.length) continue
    const pad = unit * 0.7
    const titleH = group.title ? fonts.edge.fontSize * 1.6 : 0
    const gx = Math.min(...members.map(n => n.x)) - pad
    const gy = Math.min(...members.map(n => n.y)) - pad - titleH
    const gw = Math.max(...members.map(n => n.x + n.w)) + pad - gx
    const gh = Math.max(...members.map(n => n.y + n.h)) + pad - gy
    emit('primitive', { id: id('diagram-group'), x: x + gx, y: y + gy, w: gw, h: gh, geo: 'rectangle', fill: 'none', stroke: p.rule, strokeWidth: 1, dash: 'dashed', borderRadius: cornerRadius(look, 40) }, 'diagram-group')
    if (group.title) emit('text', { id: id('diagram-group-title'), x: x + gx + pad * 0.6, y: y + gy + pad * 0.35, w: gw - pad * 1.2, h: titleH, content: group.title, fontFamily: fonts.edge.fontFamily, fontSize: fonts.edge.fontSize, fontWeight: 500, lineHeight: 1.2, color: p.muted, fixedHeight: true }, 'diagram-group-title')
  }

  for (const extra of layout.extras || []) {
    if (extra.kind === 'axis') {
      emit('primitive', { id: id('diagram-axis'), x: x + extra.x, y: y + extra.y - Math.max(1, look.edgeWidth) / 2, w: extra.w, h: Math.max(1, look.edgeWidth), geo: 'rectangle', fill: look.edgeColor, stroke: 'none', strokeWidth: 0, borderRadius: 0 }, 'diagram-axis')
    } else if (extra.kind === 'dot') {
      emit('primitive', { id: id('diagram-dot'), x: x + extra.x, y: y + extra.y, w: extra.w, h: extra.h, geo: 'ellipse', fill: look.edgeColor, stroke: 'none', strokeWidth: 0 }, 'diagram-marker')
    } else if (extra.kind === 'rule') {
      emit('primitive', { id: id('diagram-rule'), x: x + extra.x, y: y + extra.y, w: extra.w, h: extra.h, geo: 'rectangle', fill: p.rule, stroke: 'none', strokeWidth: 0, borderRadius: 0 }, 'diagram-rule')
    } else if (extra.kind === 'band') {
      const [from, to] = spectrumPoles(look, p)
      const r = extra.first || extra.last ? cornerRadius(look, extra.h) : 0
      emit('primitive', { id: id('diagram-band'), x: x + extra.x, y: y + extra.y, w: extra.w, h: extra.h, geo: 'rectangle', fill: mixHex(from, to, extra.t), stroke: 'none', strokeWidth: 0, borderRadius: Math.min(r, extra.w / 2) }, 'diagram-band')
    } else if (extra.kind === 'tick') {
      emit('primitive', { id: id('diagram-tick'), x: x + extra.x, y: y + extra.y, w: extra.w, h: extra.h, geo: 'rectangle', fill: look.edgeColor, stroke: 'none', strokeWidth: 0, borderRadius: 0 }, 'diagram-marker')
    } else if (extra.kind === 'beam') {
      emit('primitive', { id: id('diagram-beam'), x: x + extra.x, y: y + extra.y, w: extra.w, h: extra.h, geo: 'rectangle', fill: look.edgeColor, stroke: 'none', strokeWidth: 0, borderRadius: Math.round(extra.h / 2), ...(look.sketch ? { sketch: true } : {}) }, 'diagram-beam')
    } else if (extra.kind === 'fulcrum') {
      const fill = look.fill === 'accents' || look.fill === 'focus' ? look.accents[0] : 'none'
      emit('primitive', { id: id('diagram-fulcrum'), x: x + extra.x, y: y + extra.y, w: extra.w, h: extra.h, geo: 'triangle', fill, stroke: look.edgeColor, strokeWidth: Math.max(1, look.strokeWidth), ...(look.sketch ? { sketch: true } : {}) }, 'diagram-fulcrum')
    }
  }

  const paper = p.paper
  const surface = p.surface
  layout.nodes.forEach((node, i) => {
    const nid = id('diagram-node')
    nodeIds.set(node.id, nid)
    const at = abs(node)
    const bare = node.bare || look.boxless
    const borderless = bare || look.strokeWidth === 0
    const fill = bare ? 'none' : nodeFill(look, node, i, paper, surface)
    emit('primitive', {
      id: nid,
      x: at.x,
      y: at.y,
      w: node.w,
      h: node.h,
      geo: node.geo,
      fill,
      stroke: borderless ? 'none' : look.stroke,
      strokeWidth: borderless ? 0 : Math.max(1, look.strokeWidth),
      borderRadius: node.geo === 'rectangle' ? cornerRadius(look, node.h) : 0,
      ...(node.geo === 'trapezoid' ? { taper: Math.round(node.taper * 1000) / 1000 } : {}),
      label: cased(node.label, fonts.node),
      labelFontSize: fonts.node.fontSize,
      labelFontFamily: fonts.node.fontFamily,
      labelFontWeight: node.focus ? Math.min(800, fonts.node.fontWeight + 200) : fonts.node.fontWeight,
      labelColor: labelColorOn(fill, fonts.node.color, paper),
      ...(node.icon && !bare && ICON_KINDS.includes(layout.kind) ? { labelIcon: node.icon } : {}),
      ...(look.sketch && !bare ? { sketch: true } : {}),
      meta: { diagramNode: node.id },
    }, node.focus ? 'diagram-node-focus' : 'diagram-node')
  })

  const centre = (n) => ({ x: x + n.x + n.w / 2, y: y + n.y + n.h / 2 })
  const byId = new Map(layout.nodes.map(n => [n.id, n]))
  for (const edge of layout.edges) {
    const a = byId.get(edge.from)
    const b = byId.get(edge.to)
    if (!a || !b) continue
    const s = centre(a)
    const t = centre(b)
    const ox = Math.min(s.x, t.x)
    const oy = Math.min(s.y, t.y)
    const head = edge.head === null && !edge.both ? 'none' : look.head
    emit('arrow', {
      id: id('diagram-edge'),
      x: Math.round(ox),
      y: Math.round(oy),
      startX: Math.round(s.x - ox),
      startY: Math.round(s.y - oy),
      endX: Math.round(t.x - ox),
      endY: Math.round(t.y - oy),
      startBinding: { shapeId: nodeIds.get(edge.from), ...(edge.fromSide ? { anchor: { side: edge.fromSide, t: edge.fromT ?? 0.5 } } : {}) },
      endBinding: { shapeId: nodeIds.get(edge.to), ...(edge.toSide ? { anchor: { side: edge.toSide, t: edge.toT ?? 0.5 } } : {}) },
      color: look.edgeColor,
      strokeWidth: edge.line === 'thick' ? look.edgeWidth * 2 : look.edgeWidth,
      dash: edge.line === 'dotted' ? 'dashed' : look.dash,
      arrowheadEnd: head,
      arrowheadStart: edge.both ? look.head : 'none',
      routing: routingFor(layout.kind, edge, look),
      elbowAxis: 'auto',
      bend: 0,
      ...(edge.label ? {
        label: edge.label,
        labelFontSize: fonts.edge.fontSize,
        labelFontFamily: fonts.edge.fontFamily,
        labelColor: fonts.edge.color,
        labelBackground: p.paper,
      } : {}),
      ...(look.sketch ? { sketch: true } : {}),
    }, edge.back ? 'diagram-loop' : 'diagram-edge')
  }
  return { nodeIds }
}
