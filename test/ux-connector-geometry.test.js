import { beforeEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { ArrowShape } from '../src/canvas-engine/shapes/ArrowShape.jsx'
import { ConnectorSnapChrome } from '../src/canvas-engine/shapes/ConnectorSnapChrome.jsx'
import { ConnectorPreviewLayer } from '../src/canvas-engine/rendering/ConnectorPreviewLayer.jsx'
import { ARROW_HEAD_OPTS, ArrowEndpointGlyph } from '../src/canvas-engine/shapes/toolbar/ToolbarShared.jsx'
import { serializeSelectionAsSvg } from '../src/canvas-engine/export/svgSerializer.js'
import { buildTrimmedShaftPathD } from '../src/canvas-engine/utils/arrowShaftTrim.js'
import {
  buildConnectorRoute,
  getEdgePoint,
  resolveConnectorTerminals,
} from '../src/canvas-engine/utils/connectorGeometry.js'
import {
  SIDE_NORMALS,
  anchorFromCursor,
  anchorFromDirection,
  anchorFromPoint,
  buildCurvedPortPath,
  interiorAnchorFromPoint,
  pointFromAnchor,
  resolvePort,
} from '../src/canvas-engine/utils/connectorPorts.js'
import { curveHandle } from '../src/canvas-engine/utils/curveHandle.js'

const parseNums = (s) => (s.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi) || []).map(Number)

function makeArrow(id, props = {}) {
  return {
    id,
    type: 'arrow',
    x: 100,
    y: 100,
    w: 200,
    h: 1,
    props: {
      startX: 0,
      startY: 0,
      endX: 200,
      endY: 0,
      color: '#2A2928',
      strokeWidth: 4,
      arrowheadStart: 'arrow',
      arrowheadEnd: 'arrow',
      routing: 'direct',
      bend: 0,
      ...props,
    },
  }
}

function capPaths(markup) {
  return [...markup.matchAll(/<path[^>]*\bd="([^"]+)"[^>]*>/g)].map((m) => m[1])
}

function findOpenArrowCap(paths, tipX, tipY) {
  return paths.find((d) => {
    const m = d.match(/^M\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+L\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+L\s+([-\d.eE+]+)\s+([-\d.eE+]+)$/)
    if (!m) return false
    return Math.abs(Number(m[3]) - tipX) < 1e-3 && Math.abs(Number(m[4]) - tipY) < 1e-3
  })
}

function findClosedCapNear(paths, tipX, tipY) {
  return paths.find((d) => {
    if (!d.endsWith('Z')) return false
    const nums = parseNums(d)
    for (let i = 0; i < nums.length - 1; i += 2) {
      if (Math.hypot(nums[i] - tipX, nums[i + 1] - tipY) < 15) return true
    }
    return false
  })
}

describe('UX-69: direct start arrowhead tangent and shaft trim parity', () => {
  beforeEach(() => {
    useCanvasStore.setState({ shapes: {}, selectedIds: new Set() })
  })

  it('uses outward-from-start st convention on direct straight and bent routes matching curved/elbow', () => {
    const startTerm = { bound: false, edge: { x: 0, y: 0 }, outer: { x: 0, y: 0 }, stub: { x: 0, y: 0 }, normal: { x: 1, y: 0 } }
    const endTerm = { bound: false, edge: { x: 200, y: 0 }, outer: { x: 200, y: 0 }, stub: { x: 200, y: 0 }, normal: { x: -1, y: 0 } }

    const straight = buildConnectorRoute(startTerm, endTerm, { routing: 'direct', bend: 0 })
    const curved = buildConnectorRoute(startTerm, endTerm, { routing: 'curved' })
    const elbow = buildConnectorRoute(startTerm, endTerm, { routing: 'elbow' })

    expect(straight.st.dx).toBeGreaterThan(0)
    expect(straight.et.dx).toBeGreaterThan(0)
    expect(curved.st.dx).toBeGreaterThan(0)
    expect(elbow.st.dx).toBeGreaterThan(0)

    const bent = buildConnectorRoute(startTerm, endTerm, { routing: 'direct', bend: 0.4 })
    const cdx = bent.cpx - 0
    const cdy = bent.cpy - 0
    const dot = bent.st.dx * cdx + bent.st.dy * cdy
    expect(dot).toBeGreaterThan(0)
  })

  it('trims straight direct shaft inward from start using forward st and trims bar/triangle/diamond on bent shafts', () => {
    const straight = buildTrimmedShaftPathD({
      x1: 100,
      y1: 100,
      x2: 300,
      y2: 100,
      cpx: 200,
      cpy: 100,
      bend: 0,
      strokeWidth: 4,
      dotR: 8.6,
      arrowheadStart: 'arrow',
      arrowheadEnd: 'arrow',
      st: { dx: 1, dy: 0 },
      et: { dx: 1, dy: 0 },
    })
    const [sx, , ex] = parseNums(straight)
    expect(sx).toBeGreaterThan(100)
    expect(ex).toBeLessThan(300)

    for (const cap of ['bar', 'triangle', 'diamond']) {
      const bent = buildTrimmedShaftPathD({
        x1: 100,
        y1: 100,
        x2: 300,
        y2: 100,
        cpx: 200,
        cpy: 20,
        bend: 0.4,
        strokeWidth: 4,
        dotR: 8.6,
        arrowheadStart: cap,
        arrowheadEnd: cap,
        st: { dx: 0.78, dy: -0.62 },
        et: { dx: 0.78, dy: 0.62 },
      })
      const [bx, , , , bex] = parseNums(bent)
      expect(bx, `${cap} start`).toBeGreaterThan(100)
      expect(bex, `${cap} end`).toBeLessThan(300)
    }
  })

  it('renders start arrowhead wings inward (pointing left) on canvas and SVG export for direct, curved, and elbow', () => {
    for (const routing of ['direct', 'curved', 'elbow']) {
      const shape = makeArrow(`arr-${routing}`, { routing, bend: 0 })
      const html = renderToStaticMarkup(createElement(ArrowShape, { shape, shapesMap: { [shape.id]: shape } }))
      const canvasPaths = capPaths(html)
      const startCap = findOpenArrowCap(canvasPaths, 100, 100)
      const endCap = findOpenArrowCap(canvasPaths, 300, 100)
      expect(startCap, `canvas ${routing} start cap`).toBeTruthy()
      expect(endCap, `canvas ${routing} end cap`).toBeTruthy()
      const [sAx, , sTipX, , sBx] = parseNums(startCap)
      const [eAx, , eTipX, , eBx] = parseNums(endCap)
      expect(sAx, `canvas ${routing} start wing A`).toBeGreaterThan(sTipX)
      expect(sBx, `canvas ${routing} start wing B`).toBeGreaterThan(sTipX)
      expect(eAx, `canvas ${routing} end wing A`).toBeLessThan(eTipX)
      expect(eBx, `canvas ${routing} end wing B`).toBeLessThan(eTipX)

      useCanvasStore.setState({ shapes: { [shape.id]: shape }, selectedIds: new Set([shape.id]) })
      const svg = serializeSelectionAsSvg([shape.id])
      const svgPaths = capPaths(svg)
      // SVG export shifts origin by minX - 32 = 68, minY - 32 = 68
      const svgStart = findOpenArrowCap(svgPaths, 32, 32)
      const svgEnd = findOpenArrowCap(svgPaths, 232, 32)
      expect(svgStart, `svg ${routing} start cap`).toBeTruthy()
      expect(svgEnd, `svg ${routing} end cap`).toBeTruthy()
      const [ssAx, , ssTipX, , ssBx] = parseNums(svgStart)
      const [seAx, , seTipX, , seBx] = parseNums(svgEnd)
      expect(ssAx, `svg ${routing} start wing A`).toBeGreaterThan(ssTipX)
      expect(ssBx, `svg ${routing} start wing B`).toBeGreaterThan(ssTipX)
      expect(seAx, `svg ${routing} end wing A`).toBeLessThan(seTipX)
      expect(seBx, `svg ${routing} end wing B`).toBeLessThan(seTipX)
    }

    // Also check bent direct arrow and triangle/diamond/bar start caps
    const bentShape = makeArrow('arr-bent', { routing: 'direct', bend: 0.4 })
    const bentHtml = renderToStaticMarkup(createElement(ArrowShape, { shape: bentShape, shapesMap: { [bentShape.id]: bentShape } }))
    const bentStart = findOpenArrowCap(capPaths(bentHtml), 100, 100)
    expect(bentStart).toBeTruthy()
    const [bAx, , bTipX, , bBx] = parseNums(bentStart)
    expect(bAx).toBeGreaterThan(bTipX)
    expect(bBx).toBeGreaterThan(bTipX)

    for (const cap of ['triangle', 'diamond', 'bar']) {
      const capShape = makeArrow(`arr-${cap}`, { routing: 'direct', arrowheadStart: cap, arrowheadEnd: cap })
      const capHtml = renderToStaticMarkup(createElement(ArrowShape, { shape: capShape, shapesMap: { [capShape.id]: capShape } }))
      const paths = capPaths(capHtml)
      if (cap === 'bar') {
        expect(paths.some((d) => /^M\s+100\b/.test(d))).toBe(true)
      } else {
        expect(findClosedCapNear(paths, 100, 100), `canvas ${cap} start`).toBeTruthy()
        expect(findClosedCapNear(paths, 300, 100), `canvas ${cap} end`).toBeTruthy()
      }
    }
  })
})

describe('UX-74: smooth curveHandle across along = 0 and rotation-aware connector ports', () => {
  it('ramps curveHandle smoothly across along = 0 with no ~100px jump while preserving positive and deep-negative values', () => {
    expect(Math.abs(curveHandle(0.5, 300, 120) - curveHandle(-0.5, 300, 120))).toBeLessThan(2)
    expect(curveHandle(0, 300, 120)).toBe(0)
    expect(curveHandle(200, 0, 24)).toBe(100)
    expect(curveHandle(100, 200, 24)).toBe(60)
    expect(curveHandle(40, 400, 24)).toBe(30)
    expect(curveHandle(-30, 10, 48)).toBe(48)
  })

  it('keeps buildCurvedPortPath control points and leads smooth across along = 0 with unit tangents', () => {
    const xs = [2, 1, 0, -1, -2]
    const samples = xs.map((x) => buildCurvedPortPath(
      { x: 0, y: 0 },
      SIDE_NORMALS.e,
      { x, y: 300 },
      SIDE_NORMALS.w,
      { startStub: { x: 24, y: 0 }, endStub: { x: x - 24, y: 300 } },
    ))
    for (let i = 1; i < samples.length; i += 1) {
      expect(Math.abs(samples[i].cpx - samples[i - 1].cpx)).toBeLessThan(5)
      expect(Math.abs(samples[i].c2x - samples[i - 1].c2x)).toBeLessThan(5)
      const prevLeadX = samples[i - 1].startStub?.x ?? 0
      const currLeadX = samples[i].startStub?.x ?? 0
      expect(Math.abs(currLeadX - prevLeadX)).toBeLessThan(5)
    }
    const atZero = samples[2]
    expect(Math.hypot(atZero.st.dx, atZero.st.dy)).toBeCloseTo(1, 5)
    expect(Math.hypot(atZero.et.dx, atZero.et.dy)).toBeCloseTo(1, 5)
  })

  it('rotates ports, normals, direction picking, cursor snapping, interior anchors, getEdgePoint, and outlines', () => {
    const rot90 = { id: 'r90', type: 'primitive', x: 0, y: 0, w: 200, h: 100, rotation: 90, props: { geo: 'rectangle' } }

    const ePt = pointFromAnchor(rot90, { side: 'e', t: 0.5 })
    expect(ePt.x).toBeCloseTo(100, 5)
    expect(ePt.y).toBeCloseTo(150, 5)

    const nPt = pointFromAnchor(rot90, { side: 'n', t: 0.5 })
    expect(nPt.x).toBeCloseTo(150, 5)
    expect(nPt.y).toBeCloseTo(50, 5)

    const nPort = resolvePort(rot90, { side: 'n', t: 0.5 })
    expect(nPort.edge.x).toBeCloseTo(150, 5)
    expect(nPort.edge.y).toBeCloseTo(50, 5)
    expect(nPort.normal.x).toBeCloseTo(1, 5)
    expect(nPort.normal.y).toBeCloseTo(0, 5)
    expect(nPort.stub.x).toBeCloseTo(174, 5)
    expect(nPort.stub.y).toBeCloseTo(50, 5)

    expect(anchorFromDirection(rot90, { x: 500, y: 50 })).toEqual({ side: 'n', t: 0.5 })
    const { startTerm } = resolveConnectorTerminals({
      startBinding: { shapeId: 'r90' },
      endFallback: { x: 500, y: 50 },
      shapesMap: { r90: rot90 },
    })
    expect(startTerm.edge.x).toBeCloseTo(150, 5)
    expect(startTerm.edge.y).toBeCloseTo(50, 5)
    expect(startTerm.normal.x).toBeCloseTo(1, 5)
    expect(startTerm.normal.y).toBeCloseTo(0, 5)

    expect(anchorFromCursor(rot90, { x: 150, y: 50 })).toEqual({ side: 'n', t: 0.5 })
    expect(anchorFromCursor(rot90, { x: 100, y: 50 })).toBeNull()
    expect(anchorFromPoint({ x: 150, y: 50 }, rot90)).toMatchObject({ side: 'n' })

    const interior = interiorAnchorFromPoint(rot90, { x: 100, y: 100 })
    const roundTrip = pointFromAnchor(rot90, interior)
    expect(roundTrip.x).toBeCloseTo(100, 1)
    expect(roundTrip.y).toBeCloseTo(100, 1)

    const edgePt = getEdgePoint({ x: 500, y: 50 }, rot90)
    expect(edgePt.x).toBeCloseTo(150, 5)
    expect(edgePt.y).toBeCloseTo(50, 5)

    const baseDiamond = { id: 'd0', type: 'primitive', x: 0, y: 0, w: 200, h: 100, rotation: 0, props: { geo: 'diamond' } }
    const rotDiamond = { ...baseDiamond, id: 'd45', rotation: 45 }
    const p0 = pointFromAnchor(baseDiamond, { side: 'e', t: 0.25 })
    const p45 = pointFromAnchor(rotDiamond, { side: 'e', t: 0.25 })
    const rad = Math.PI / 4
    const expX = 100 + (p0.x - 100) * Math.cos(rad) - (p0.y - 50) * Math.sin(rad)
    const expY = 50 + (p0.x - 100) * Math.sin(rad) + (p0.y - 50) * Math.cos(rad)
    expect(p45.x).toBeCloseTo(expX, 5)
    expect(p45.y).toBeCloseTo(expY, 5)
  })

  it('renders rotated side segments and port circle in ConnectorSnapChrome', () => {
    const rot90 = { id: 'r90', type: 'primitive', x: 0, y: 0, w: 200, h: 100, rotation: 90, props: { geo: 'rectangle' } }
    const html = renderToStaticMarkup(createElement(ConnectorSnapChrome, {
      shape: rot90,
      anchor: { side: 'n', t: 0.5 },
      zoom: 1,
    }))
    const circle = html.match(/<circle[^>]*cx="([^"]+)"[^>]*cy="([^"]+)"/)
    expect(circle).toBeTruthy()
    expect(Number(circle[1])).toBeCloseTo(150, 4)
    expect(Number(circle[2])).toBeCloseTo(50, 4)

    const lines = [...html.matchAll(/<line[^>]*x1="([^"]+)"[^>]*y1="([^"]+)"[^>]*x2="([^"]+)"[^>]*y2="([^"]+)"/g)]
      .map((m) => ({ x1: Number(m[1]), y1: Number(m[2]), x2: Number(m[3]), y2: Number(m[4]) }))
    expect(lines).toHaveLength(4)
    const hasRotatedEastEdge = lines.some(
      (l) => Math.abs(l.x1 - 150) < 0.1 && Math.abs(l.x2 - 150) < 0.1 && Math.abs(l.y2 - l.y1) > 150,
    )
    expect(hasRotatedEastEdge).toBe(true)
  })
})

describe('UX-10: CapPicker glyphs and ConnectorPreviewLayer cap fidelity', () => {
  it('renders non-empty distinct SVG glyphs for every ARROW_HEAD_OPTS cap on start and end sides', () => {
    for (const side of ['start', 'end']) {
      const seen = new Set()
      for (const { id } of ARROW_HEAD_OPTS) {
        const html = renderToStaticMarkup(createElement(ArrowEndpointGlyph, { cap: id, dash: 'solid', side }))
        const inner = html.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '')
        expect(inner.trim().length, `${side} ${id} glyph should not be blank`).toBeGreaterThan(0)
        expect(inner, `${side} ${id} should draw SVG primitive`).toMatch(/<(path|line|circle)\b/)
        seen.add(inner)
      }
      expect(seen.size, `all ${side} glyphs should be distinct`).toBe(ARROW_HEAD_OPTS.length)
    }
  })

  it('renders matching start/end cap styles in ConnectorPreviewLayer even when arrowPreview omits st', () => {
    const base = {
      pathD: 'M 100 100 L 300 100',
      x1: 100,
      y1: 100,
      x2: 300,
      y2: 100,
      et: { dx: 1, dy: 0 },
      color: '#2A2928',
      strokeWidth: 4,
    }

    const dotHtml = renderToStaticMarkup(createElement(ConnectorPreviewLayer, {
      camera: { x: 0, y: 0, z: 1 },
      arrowPreview: { ...base, arrowheadStart: 'dot', arrowheadEnd: 'dot' },
    }))
    expect((dotHtml.match(/<circle\b/g) || []).length).toBe(2)

    const triHtml = renderToStaticMarkup(createElement(ConnectorPreviewLayer, {
      camera: { x: 0, y: 0, z: 1 },
      arrowPreview: { ...base, arrowheadStart: 'triangle', arrowheadEnd: 'triangle' },
    }))
    expect((triHtml.match(/stroke="none"/g) || []).length).toBe(2)
    expect((triHtml.match(/Z"/g) || []).length).toBe(2)

    const diaHtml = renderToStaticMarkup(createElement(ConnectorPreviewLayer, {
      camera: { x: 0, y: 0, z: 1 },
      arrowPreview: { ...base, arrowheadStart: 'diamond', arrowheadEnd: 'diamond' },
    }))
    expect((diaHtml.match(/Z"/g) || []).length).toBe(2)
    expect(diaHtml).not.toContain('stroke="none"')

    const barHtml = renderToStaticMarkup(createElement(ConnectorPreviewLayer, {
      camera: { x: 0, y: 0, z: 1 },
      arrowPreview: { ...base, arrowheadStart: 'bar', arrowheadEnd: 'bar' },
    }))
    expect((barHtml.match(/<path\b/g) || []).length).toBe(4)

    const arrowStartHtml = renderToStaticMarkup(createElement(ConnectorPreviewLayer, {
      camera: { x: 0, y: 0, z: 1 },
      arrowPreview: { ...base, arrowheadStart: 'arrow', arrowheadEnd: 'arrow' },
    }))
    const startCap = findOpenArrowCap(capPaths(arrowStartHtml), 100, 100)
    const endCap = findOpenArrowCap(capPaths(arrowStartHtml), 300, 100)
    expect(startCap).toBeTruthy()
    expect(endCap).toBeTruthy()
    const [sAx, , sTipX, , sBx] = parseNums(startCap)
    expect(sAx).toBeGreaterThan(sTipX)
    expect(sBx).toBeGreaterThan(sTipX)

    const noneHtml = renderToStaticMarkup(createElement(ConnectorPreviewLayer, {
      camera: { x: 0, y: 0, z: 1 },
      arrowPreview: { ...base, arrowheadStart: 'none', arrowheadEnd: 'none' },
    }))
    expect((noneHtml.match(/<path\b/g) || []).length).toBe(2)
    expect(noneHtml).not.toContain('<circle')
  })
})
