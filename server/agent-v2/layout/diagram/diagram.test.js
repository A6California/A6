import { describe, expect, it } from 'vitest'
import { parseMermaid } from './parseMermaid.js'
import { inferKind, layoutDiagram } from './layoutDiagram.js'
import { diagramLook } from './diagramLook.js'
import { normalizeStyleCard } from '../../style/styleCard.js'
import { composePage } from '../composePage.js'
import quietEditorial from '../../style/fixtures/quiet-editorial.json' with { type: 'json' }
import pastelDoodle from '../../style/fixtures/pastel-doodle.json' with { type: 'json' }
import pocketPoster from '../../style/fixtures/pocket-poster.json' with { type: 'json' }

const FONT = { fontFamily: 'mono', fontSize: 14, lineHeight: 1.25, textTransform: 'uppercase' }

function overlaps(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

describe('parseMermaid', () => {
  it('reads direction, shapes, chains, & groups and both edge label forms', () => {
    const g = parseMermaid(`flowchart LR
      %% a comment
      a[Thought] --> b(Fear) --> c{Delay?}
      c -->|yes| d((More))
      c -- no --> e([Stop]) & f{{Hex}}
      classDef x fill:#f00
      style a fill:#0f0`)
    expect(g.ok).toBe(true)
    expect(g.direction).toBe('LR')
    expect(g.nodes.map(n => [n.id, n.label, n.shape])).toEqual([
      ['a', 'Thought', 'box'], ['b', 'Fear', 'round'], ['c', 'Delay?', 'diamond'],
      ['d', 'More', 'circle'], ['e', 'Stop', 'stadium'], ['f', 'Hex', 'hexagon'],
    ])
    expect(g.edges.map(e => `${e.from}>${e.to}:${e.label}`)).toEqual(['a>b:', 'b>c:', 'c>d:yes', 'c>e:no', 'c>f:no'])
    expect(g.warnings).toEqual([])
  })

  it('reads line kinds, heads, line breaks, focus marks and subgraphs', () => {
    const g = parseMermaid(`graph TD
      subgraph inner [Inner loop]
        a["Top<br>Advanced"]:::focus -.-> b
      end
      b --- c
      c ==> d
      class d focus`)
    expect(g.direction).toBe('TB')
    expect(g.nodes[0].label).toBe('Top\nAdvanced')
    expect(g.nodes.filter(n => n.focus).map(n => n.id)).toEqual(['a', 'd'])
    expect(g.edges.map(e => [e.line, e.head])).toEqual([['dotted', '>'], ['solid', null], ['thick', '>']])
    expect(g.groups).toEqual([{ id: 'inner', title: 'Inner loop', members: ['a', 'b'] }])
  })

  it('accepts bare words as nodes and refuses other diagram types plainly', () => {
    const g = parseMermaid('Big decision --> Today & This week')
    expect(g.nodes.map(n => n.label)).toEqual(['Big decision', 'Today', 'This week'])
    const seq = parseMermaid('sequenceDiagram\n A->>B: hi')
    expect(seq.ok).toBe(false)
    expect(seq.error).toMatch(/flowchart/)
    expect(parseMermaid('').ok).toBe(false)
  })
})

describe('layoutDiagram', () => {
  it('infers the architecture from the graph shape', () => {
    expect(inferKind(parseMermaid('a --> b --> c --> a'))).toBe('cycle')
    expect(inferKind(parseMermaid('flowchart LR\na --> b --> c --> a'))).toBe('flow')
    expect(inferKind(parseMermaid('h --- a & b & c & d'))).toBe('hub')
    expect(inferKind(parseMermaid('r --> a & b\na --> c'))).toBe('tree')
  })

  it('lays a flow in a row inside the width, with a loop edge on its own side', () => {
    const g = parseMermaid('flowchart LR\n t[Thought] --> f[Fear] --> d[Delay] --> m[More thought]\n m --> t')
    const out = layoutDiagram(g, { font: FONT, width: 640, unit: 18 })
    expect(out.kind).toBe('flow')
    for (const n of out.nodes) {
      expect(n.x).toBeGreaterThanOrEqual(0)
      expect(n.x + n.w).toBeLessThanOrEqual(640 + 0.5)
    }
    const ys = new Set(out.nodes.map(n => Math.round(n.y)))
    expect(ys.size).toBe(1)
    for (let i = 1; i < out.nodes.length; i += 1) expect(overlaps(out.nodes[i - 1], out.nodes[i])).toBe(false)
    const loop = out.edges.find(e => e.back)
    expect(loop).toMatchObject({ from: 'm', to: 't', fromSide: 's', toSide: 's' })
    expect(out.edges.filter(e => !e.back).every(e => e.fromSide === 'e' && e.toSide === 'w')).toBe(true)
    expect(out.h).toBeGreaterThan(out.nodes[0].h + 30)
  })

  it('drops a too-wide row to top-to-bottom and says so', () => {
    const g = parseMermaid('flowchart LR\n a[One long label] --> b[Two long label] --> c[Three long label] --> d[Four long label] --> e[Five long label] --> f[Six long label]')
    const out = layoutDiagram(g, { font: FONT, width: 360, unit: 18 })
    expect(out.dir).toBe('TB')
    expect(out.warnings.join(' ')).toMatch(/too wide/)
  })

  it('puts a tree root above and centred over its children', () => {
    const g = parseMermaid('flowchart TD\n big[Big decision] --> a[Today] & b[This week] & c[Next step]')
    const out = layoutDiagram(g, { kind: 'tree', font: FONT, width: 640, unit: 18 })
    const [root, ...kids] = out.nodes
    expect(kids.every(k => k.y > root.y + root.h)).toBe(true)
    const mid = (n) => n.x + n.w / 2
    expect(Math.abs(mid(root) - (mid(kids[0]) + mid(kids[2])) / 2)).toBeLessThan(2)
    expect(out.edges.every(e => e.fromSide === 's' && e.toSide === 'n')).toBe(true)
  })

  it('builds a pyramid that widens downwards and keeps order', () => {
    const g = parseMermaid('a[Top] --> b[Middle] --> c[Base]')
    const out = layoutDiagram(g, { kind: 'pyramid', font: FONT, width: 600, unit: 18 })
    expect(out.nodes.map(n => n.geo)).toEqual(['triangle', 'trapezoid', 'trapezoid'])
    expect(out.nodes[0].w).toBeLessThan(out.nodes[1].w)
    expect(out.nodes[1].w).toBeLessThan(out.nodes[2].w)
    expect(out.nodes[1].taper).toBeCloseTo(out.nodes[0].w / out.nodes[1].w, 2)
    expect(out.edges).toEqual([])
  })

  it('anchors ring connectors along the direction of travel', () => {
    const g = parseMermaid('c[Cue] --> r[Craving] --> a[Response] --> w[Reward] --> c')
    const out = layoutDiagram(g, { kind: 'cycle', font: FONT, width: 600, unit: 18 })
    expect(out.edges[0]).toMatchObject({ from: 'c', to: 'r', fromSide: 'e', toSide: 'n' })
    expect(out.edges[2]).toMatchObject({ from: 'a', to: 'w', fromSide: 'w', toSide: 's' })
  })

  it('draws steps rising and a timeline as dots on an axis', () => {
    const steps = layoutDiagram(parseMermaid('a[Comfort] --> b[Stretch] --> c[Panic]'), { kind: 'steps', font: FONT, width: 600, unit: 18 })
    expect(steps.nodes[0].h).toBeLessThan(steps.nodes[2].h)
    expect(steps.nodes.every(n => Math.round(n.y + n.h) === Math.round(steps.h))).toBe(true)
    const line = layoutDiagram(parseMermaid('a[Sketch] --> b[Test] --> c[Ship]'), { kind: 'timeline', font: FONT, width: 600, unit: 18 })
    expect(line.extras.filter(x => x.kind === 'dot')).toHaveLength(3)
    expect(line.extras.filter(x => x.kind === 'axis')).toHaveLength(1)
  })
})

describe('icons and the comparison, spectrum and tension kinds', () => {
  it('reads an icon prefix off a label', () => {
    const g = parseMermaid('flowchart LR\n a[fa:fa-rocket Launch] --> b[icon:users Team] --> c[Plain]')
    expect(g.nodes.map(n => [n.label, n.icon || null])).toEqual([['Launch', 'rocket'], ['Team', 'users'], ['Plain', null]])
  })

  it('makes room above the label for an icon', () => {
    const plain = layoutDiagram(parseMermaid('flowchart LR\n a[Launch] --> b[Team]'), { font: FONT, width: 600, unit: 10 })
    const iconed = layoutDiagram(parseMermaid('flowchart LR\n a[fa:fa-rocket Launch] --> b[Team]'), { font: FONT, width: 600, unit: 10 })
    expect(iconed.nodes[0].h).toBeGreaterThan(plain.nodes[0].h + FONT.fontSize)
  })

  it('turns subgraphs into side-by-side columns, headers on top, arrows only between headers', () => {
    const g = parseMermaid(`flowchart LR
      subgraph Before [Before]
        a[Guess] --> b[Ship]
      end
      subgraph After [After]
        c[Test] --> d[Learn]
      end
      Before --> After`)
    const out = layoutDiagram(g, { kind: 'comparison', font: FONT, width: 640, unit: 10 })
    expect(out.kind).toBe('comparison')
    const headers = out.nodes.filter(n => n.focus)
    expect(headers.map(n => n.label)).toEqual(['Before', 'After'])
    expect(headers[0].x).toBeLessThan(headers[1].x)
    for (const item of out.nodes.filter(n => !n.focus)) expect(item.y).toBeGreaterThan(headers[0].y + headers[0].h)
    expect(out.edges).toHaveLength(1)
    expect(out.edges[0]).toMatchObject({ from: 'Before', to: 'After', fromSide: 'e', toSide: 'w' })
    for (const n of out.nodes) expect(n.x + n.w).toBeLessThanOrEqual(640.5)
  })

  it('reads columns from roots when there are no subgraphs, with rules between them', () => {
    const g = parseMermaid('flowchart TD\n a[Fixed mindset] --> a1[Avoids challenge] & a2[Hides effort]\n b[Growth mindset] --> b1[Seeks challenge] & b2[Shows effort]')
    const out = layoutDiagram(g, { kind: 'versus', font: FONT, width: 640, unit: 10 })
    expect(out.kind).toBe('comparison')
    expect(out.nodes.filter(n => n.focus).map(n => n.label)).toEqual(['Fixed mindset', 'Growth mindset'])
    expect(out.extras.filter(e => e.kind === 'rule')).toHaveLength(1)
  })

  it('fans hub spokes so no two start from the same point', () => {
    const g = parseMermaid('flowchart TD\n u((User)) --- a[Copy] & b[Speed] & c[Support] & d[Price] & e[Look]')
    const out = layoutDiagram(g, { kind: 'hub', font: FONT, width: 600, unit: 10 })
    const starts = out.edges.map(e => `${e.fromSide}:${e.fromT}`)
    expect(new Set(starts).size).toBe(out.edges.length)
  })

  it('places ideas along a shaded band, poles at the ends', () => {
    const g = parseMermaid('flowchart LR\n a[Novice] --> b[Competent] --> c[Expert]')
    const out = layoutDiagram(g, { kind: 'spectrum', font: FONT, width: 600, unit: 10 })
    const bands = out.extras.filter(e => e.kind === 'band')
    expect(bands.length).toBeGreaterThan(6)
    expect(bands[0].t).toBe(0)
    expect(bands.at(-1).t).toBe(1)
    expect(out.nodes[0].x).toBe(0)
    expect(out.nodes[2].x + out.nodes[2].w).toBeCloseTo(600, 0)
    expect(out.nodes.every(n => n.bare && n.y > bands[0].h)).toBe(true)
  })

  it('balances two ideas on a beam over a fulcrum', () => {
    const g = parseMermaid('flowchart LR\n a[Speed] <--> b[Quality]\n c[Judgment]')
    const out = layoutDiagram(g, { kind: 'tradeoff', font: FONT, width: 600, unit: 10 })
    expect(out.kind).toBe('tension')
    const beam = out.extras.find(e => e.kind === 'beam')
    const fulcrum = out.extras.find(e => e.kind === 'fulcrum')
    const [a, b, c] = out.nodes
    expect(a.y + a.h).toBeLessThanOrEqual(beam.y)
    expect(b.x).toBeGreaterThan(a.x + a.w)
    expect(fulcrum.x + fulcrum.w / 2).toBeCloseTo(300, 0)
    expect(c.bare).toBe(true)
    expect(c.y).toBeGreaterThan(fulcrum.y + fulcrum.h)
    expect(out.edges).toEqual([])
  })

  it('emits a label icon on the box and shades the band from the card', () => {
    const result = composePage({
      card: pastelDoodle,
      blocks: [
        { type: 'title', text: 'Team' },
        { type: 'diagram', mermaid: 'flowchart LR\n a[fa:fa-rocket Launch] --> b[fa:fa-unknown-thing Learn]' },
        { type: 'diagram', kind: 'spectrum', mermaid: 'flowchart LR\n a[Calm] --> b[Busy]' },
      ],
    })
    expect(result.ok).toBe(true)
    const nodes = result.ops.filter(o => o.params.config.meta.role.startsWith('diagram-node'))
    expect(nodes[0].params.config.labelIcon).toBe('rocket')
    // An unknown icon is swapped for a real one from the set, and said so.
    expect(nodes[1].params.config.labelIcon).toBeTruthy()
    expect(result.warnings.join(' ')).toMatch(/not in the icon set/)
    const bands = result.ops.filter(o => o.params.config.meta.role === 'diagram-band')
    expect(new Set(bands.map(b => b.params.config.fill)).size).toBeGreaterThan(4)
  })
})

describe('diagramLook', () => {
  it('reads each card’s words into its diagram look', () => {
    const pastel = diagramLook(normalizeStyleCard(pastelDoodle))
    expect(pastel).toMatchObject({ fill: 'accents', dash: 'dashed', routing: 'curved', sketch: true, framed: false })
    const quiet = diagramLook(normalizeStyleCard(quietEditorial))
    expect(quiet).toMatchObject({ fill: 'focus', dash: 'solid', sketch: false, framed: true, corners: 'rounded' })
    const pocket = diagramLook(normalizeStyleCard(pocketPoster))
    expect(pocket).toMatchObject({ framed: false, corners: 'square' })
  })
})

describe('composePage diagram block', () => {
  it('draws nodes and connectors bound to them in one batch, in the card’s type', () => {
    const result = composePage({
      card: quietEditorial,
      blocks: [
        { type: 'title', text: 'Catch the Loop' },
        { type: 'diagram', mermaid: 'flowchart LR\n t[Thought] --> f[Fear] --> d[Delay]\n d --> t' },
        { type: 'lede', text: 'Overthinking usually is not analysis.' },
      ],
      idPrefix: 'dia',
    })
    expect(result.ok).toBe(true)
    const nodes = result.ops.filter(o => o.params.config.meta.role.startsWith('diagram-node'))
    const arrows = result.ops.filter(o => o.params.type === 'arrow')
    expect(nodes).toHaveLength(3)
    expect(arrows).toHaveLength(3)
    const ids = new Set(nodes.map(n => n.params.config.id))
    for (const a of arrows) {
      expect(ids.has(a.params.config.startBinding.shapeId)).toBe(true)
      expect(ids.has(a.params.config.endBinding.shapeId)).toBe(true)
      // Inside the page: the diagram's box moves as one unit in the page's flow.
      expect(a.params.config.parentId).toBe(nodes[0].params.config.parentId)
    }
    // Nodes come before the connectors that bind to them.
    const firstArrow = result.ops.indexOf(arrows[0])
    expect(result.ops.findIndex(o => o === nodes[2])).toBeLessThan(firstArrow)
    expect(nodes[0].params.config).toMatchObject({ label: 'THOUGHT', labelFontFamily: 'mono' })
    // The style holds diagrams in a window frame.
    expect(result.ops.some(o => o.params.config.meta.role === 'diagram-container')).toBe(true)
  })

  it('skips an unreadable diagram with a warning instead of failing the page', () => {
    const result = composePage({
      card: quietEditorial,
      blocks: [{ type: 'title', text: 'A page' }, { type: 'diagram', mermaid: 'pie title Pets\n "Dogs" : 3' }],
    })
    expect(result.ok).toBe(true)
    expect(result.warnings.join(' ')).toMatch(/Skipped a diagram/)
    expect(result.ops.some(o => o.params.type === 'arrow')).toBe(false)
  })
})
