/**
 * Trim arrow shaft geometry so strokes meet caps without heuristics that
 * overshoot (disconnect) or undershoot (penetrate ring holes).
 *
 * Straight segments: offset along chord (and fixed arrow pull).
 * Quadratic beziers: binary-search t for Euclidean distance to binding, then
 * split with de Casteljau (standard vector-graphics approach).
 * Polylines (elbow): trim along first/last segments only.
 */

import { capPullDistance } from './arrowCaps'

function quadPoint(x0, y0, cx, cy, x1, y1, t) {
  const mt = 1 - t
  return {
    x: mt * mt * x0 + 2 * mt * t * cx + t * t * x1,
    y: mt * mt * y0 + 2 * mt * t * cy + t * t * y1,
  }
}

function splitQuadratic(x0, y0, cx, cy, x1, y1, t) {
  const mt = 1 - t
  const q0x = mt * x0 + t * cx
  const q0y = mt * y0 + t * cy
  const q1x = mt * cx + t * x1
  const q1y = mt * cy + t * y1
  const rx = mt * q0x + t * q1x
  const ry = mt * q0y + t * q1y
  return {
    lx0: x0,
    ly0: y0,
    lcx: q0x,
    lcy: q0y,
    lx1: rx,
    ly1: ry,
    rx0: rx,
    ry0: ry,
    rcx: q1x,
    rcy: q1y,
    rx1: x1,
    ry1: y1,
  }
}

/** Distance from B(t) to end binding decreases as t→1. Find t with d ≈ target. */
function bisectTEnd(x0, y0, cx, cy, x1, y1, ex, ey, target) {
  const distAt = (t) => {
    const p = quadPoint(x0, y0, cx, cy, x1, y1, t)
    return Math.hypot(p.x - ex, p.y - ey)
  }
  const d0 = distAt(0.00001)
  if (d0 <= target) return 0.00001
  let lo = 0.00001
  let hi = 0.99999
  for (let i = 0; i < 28; i++) {
    const mid = (lo + hi) / 2
    if (distAt(mid) > target) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/** Distance from B(t) to start binding increases from t=0. Find t with d ≈ target. */
function bisectTStart(x0, y0, cx, cy, x1, y1, sx, sy, target) {
  const distAt = (t) => {
    const p = quadPoint(x0, y0, cx, cy, x1, y1, t)
    return Math.hypot(p.x - sx, p.y - sy)
  }
  const d1 = distAt(0.99999)
  if (d1 < target) return 0.99999
  let lo = 0.00001
  let hi = 0.99999
  for (let i = 0; i < 28; i++) {
    const mid = (lo + hi) / 2
    if (distAt(mid) < target) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

function pullForCap(cap, sw, dotR) {
  const headSize = Math.max(8, sw * 4.5) * 1.2
  return capPullDistance(cap, sw, dotR, headSize)
}

/** Dot ring trim — extra slip covers round linecap + dashed stroke at curve starts. */
function dotRingTrimDist(sw, dotR) {
  const ringJoinSlip = Math.min(1, sw * 0.12 + 0.42)
  return dotR + sw - ringJoinSlip + Math.min(0.9, sw * 0.35)
}

function cubicPoint(x0, y0, c1x, c1y, c2x, c2y, x3, y3, t) {
  const mt = 1 - t
  const mt2 = mt * mt
  const t2 = t * t
  return {
    x: mt2 * mt * x0 + 3 * mt2 * t * c1x + 3 * mt * t2 * c2x + t2 * t * x3,
    y: mt2 * mt * y0 + 3 * mt2 * t * c1y + 3 * mt * t2 * c2y + t2 * t * y3,
  }
}

function splitCubic(x0, y0, c1x, c1y, c2x, c2y, x3, y3, t) {
  const lerp = (a, b) => a + (b - a) * t
  const x01 = lerp(x0, c1x)
  const y01 = lerp(y0, c1y)
  const x12 = lerp(c1x, c2x)
  const y12 = lerp(c1y, c2y)
  const x23 = lerp(c2x, x3)
  const y23 = lerp(c2y, y3)
  const x012 = lerp(x01, x12)
  const y012 = lerp(y01, y12)
  const x123 = lerp(x12, x23)
  const y123 = lerp(y12, y23)
  const x0123 = lerp(x012, x123)
  const y0123 = lerp(y012, y123)
  return {
    lx0: x0, ly0: y0, lc1x: x01, lc1y: y01, lc2x: x012, lc2y: y012, lx3: x0123, ly3: y0123,
    rx0: x0123, ry0: y0123, rc1x: x123, rc1y: y123, rc2x: x23, rc2y: y23, rx3: x3, ry3: y3,
  }
}

function bisectTEndCubic(x0, y0, c1x, c1y, c2x, c2y, x3, y3, ex, ey, target) {
  const distAt = (t) => {
    const p = cubicPoint(x0, y0, c1x, c1y, c2x, c2y, x3, y3, t)
    return Math.hypot(p.x - ex, p.y - ey)
  }
  const d0 = distAt(0.00001)
  if (d0 <= target) return 0.00001
  let lo = 0.00001
  let hi = 0.99999
  for (let i = 0; i < 28; i++) {
    const mid = (lo + hi) / 2
    if (distAt(mid) > target) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

function bisectTStartCubic(x0, y0, c1x, c1y, c2x, c2y, x3, y3, sx, sy, target) {
  const distAt = (t) => {
    const p = cubicPoint(x0, y0, c1x, c1y, c2x, c2y, x3, y3, t)
    return Math.hypot(p.x - sx, p.y - sy)
  }
  const d1 = distAt(0.99999)
  if (d1 < target) return 0.99999
  let lo = 0.00001
  let hi = 0.99999
  for (let i = 0; i < 28; i++) {
    const mid = (lo + hi) / 2
    if (distAt(mid) < target) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/** Trim a cubic-bezier port route so dashed/solid shafts stop at cap rings. */
export function buildTrimmedCubicPathD(p) {
  const {
    x0, y0, c1x, c1y, c2x, c2y, x3, y3,
    strokeWidth: sw,
    dotR,
    arrowheadStart,
    arrowheadEnd,
  } = p

  const dotTrim = dotRingTrimDist(sw, dotR)
  const arrowPull = sw * 0.62 + 0.4
  const headSize = Math.max(8, sw * 4.5) * 1.2
  const pullS = capPullDistance(arrowheadStart, sw, dotR, headSize) || 0
  const pullE = capPullDistance(arrowheadEnd, sw, dotR, headSize) || 0

  let px0 = x0
  let py0 = y0
  let pc1x = c1x
  let pc1y = c1y
  let pc2x = c2x
  let pc2y = c2y
  let px3 = x3
  let py3 = y3

  if (arrowheadEnd === 'dot') {
    const t = bisectTEndCubic(px0, py0, pc1x, pc1y, pc2x, pc2y, px3, py3, x3, y3, dotTrim)
    const sp = splitCubic(px0, py0, pc1x, pc1y, pc2x, pc2y, px3, py3, t)
    px0 = sp.lx0; py0 = sp.ly0; pc1x = sp.lc1x; pc1y = sp.lc1y; pc2x = sp.lc2x; pc2y = sp.lc2y; px3 = sp.lx3; py3 = sp.ly3
  } else if (arrowheadEnd === 'arrow') {
    const t = bisectTEndCubic(px0, py0, pc1x, pc1y, pc2x, pc2y, px3, py3, x3, y3, arrowPull)
    const sp = splitCubic(px0, py0, pc1x, pc1y, pc2x, pc2y, px3, py3, t)
    px0 = sp.lx0; py0 = sp.ly0; pc1x = sp.lc1x; pc1y = sp.lc1y; pc2x = sp.lc2x; pc2y = sp.lc2y; px3 = sp.lx3; py3 = sp.ly3
  } else if (pullE > 0) {
    const t = bisectTEndCubic(px0, py0, pc1x, pc1y, pc2x, pc2y, px3, py3, x3, y3, pullE)
    const sp = splitCubic(px0, py0, pc1x, pc1y, pc2x, pc2y, px3, py3, t)
    px0 = sp.lx0; py0 = sp.ly0; pc1x = sp.lc1x; pc1y = sp.lc1y; pc2x = sp.lc2x; pc2y = sp.lc2y; px3 = sp.lx3; py3 = sp.ly3
  }

  if (arrowheadStart === 'dot') {
    const t = bisectTStartCubic(px0, py0, pc1x, pc1y, pc2x, pc2y, px3, py3, x0, y0, dotTrim)
    const sp = splitCubic(px0, py0, pc1x, pc1y, pc2x, pc2y, px3, py3, t)
    px0 = sp.rx0; py0 = sp.ry0; pc1x = sp.rc1x; pc1y = sp.rc1y; pc2x = sp.rc2x; pc2y = sp.rc2y; px3 = sp.rx3; py3 = sp.ry3
  } else if (arrowheadStart === 'arrow') {
    const t = bisectTStartCubic(px0, py0, pc1x, pc1y, pc2x, pc2y, px3, py3, x0, y0, arrowPull)
    const sp = splitCubic(px0, py0, pc1x, pc1y, pc2x, pc2y, px3, py3, t)
    px0 = sp.rx0; py0 = sp.ry0; pc1x = sp.rc1x; pc1y = sp.rc1y; pc2x = sp.rc2x; pc2y = sp.rc2y; px3 = sp.rx3; py3 = sp.ry3
  } else if (pullS > 0) {
    const t = bisectTStartCubic(px0, py0, pc1x, pc1y, pc2x, pc2y, px3, py3, x0, y0, pullS)
    const sp = splitCubic(px0, py0, pc1x, pc1y, pc2x, pc2y, px3, py3, t)
    px0 = sp.rx0; py0 = sp.ry0; pc1x = sp.rc1x; pc1y = sp.rc1y; pc2x = sp.rc2x; pc2y = sp.rc2y; px3 = sp.rx3; py3 = sp.ry3
  }

  return `M ${px0} ${py0} C ${pc1x} ${pc1y} ${pc2x} ${pc2y} ${px3} ${py3}`
}

function trimStartLead(from, to, cap, sw, dotR) {
  const chord = Math.hypot(to.x - from.x, to.y - from.y) || 1
  const ux = (to.x - from.x) / chord
  const uy = (to.y - from.y) / chord
  const arrowPull = sw * 0.62 + 0.4
  const headSize = Math.max(8, sw * 4.5) * 1.2
  let pull = cap === 'dot' ? dotRingTrimDist(sw, dotR) : cap === 'arrow' ? arrowPull : capPullDistance(cap, sw, dotR, headSize) || 0
  pull = Math.min(pull, chord * 0.97)
  return { x: from.x + ux * pull, y: from.y + uy * pull }
}

function trimEndLead(from, to, cap, sw, dotR) {
  const chord = Math.hypot(to.x - from.x, to.y - from.y) || 1
  const ux = (to.x - from.x) / chord
  const uy = (to.y - from.y) / chord
  const arrowPull = sw * 0.62 + 0.4
  const headSize = Math.max(8, sw * 4.5) * 1.2
  let pull = cap === 'dot' ? dotRingTrimDist(sw, dotR) : cap === 'arrow' ? arrowPull : capPullDistance(cap, sw, dotR, headSize) || 0
  pull = Math.min(pull, chord * 0.97)
  return { x: to.x - ux * pull, y: to.y - uy * pull }
}

/**
 * Trim curved port routes that may include straight stub legs at bound terminals.
 * Caps sit at outer points; cubics run between stub tips when present.
 * Dot caps skip visible stub legs and trim radially along the port normal.
 */
export function buildTrimmedCurvedRoutePathD(p) {
  const {
    x1, y1, x2, y2,
    startStub, endStub,
    hasStartLead, hasEndLead,
    c1x, c1y, c2x, c2y,
    strokeWidth: sw,
    dotR,
    arrowheadStart,
    arrowheadEnd,
  } = p

  const skipStartLead = hasStartLead && arrowheadStart === 'dot'
  const skipEndLead = hasEndLead && arrowheadEnd === 'dot'
  const useStartLead = hasStartLead && !skipStartLead
  const useEndLead = hasEndLead && !skipEndLead

  const cubicStart = useStartLead
    ? startStub
    : skipStartLead
      ? trimStartLead({ x: x1, y: y1 }, startStub, 'dot', sw, dotR)
      : { x: x1, y: y1 }
  const cubicEnd = useEndLead
    ? endStub
    : skipEndLead
      ? trimEndLead(endStub, { x: x2, y: y2 }, 'dot', sw, dotR)
      : { x: x2, y: y2 }

  const cubicD = buildTrimmedCubicPathD({
    x0: cubicStart.x,
    y0: cubicStart.y,
    c1x,
    c1y,
    c2x,
    c2y,
    x3: cubicEnd.x,
    y3: cubicEnd.y,
    strokeWidth: sw,
    dotR,
    arrowheadStart: (useStartLead || skipStartLead) ? 'none' : arrowheadStart,
    arrowheadEnd: (useEndLead || skipEndLead) ? 'none' : arrowheadEnd,
  })

  if (!useStartLead && !useEndLead) return cubicD

  let d = ''
  if (useStartLead) {
    const leadFrom = trimStartLead({ x: x1, y: y1 }, startStub, arrowheadStart, sw, dotR)
    const cubicBody = cubicD.replace(/^M\s[-\d.eE+]+\s[-\d.eE+]+\s/, '')
    d = `M ${leadFrom.x} ${leadFrom.y} L ${startStub.x} ${startStub.y} ${cubicBody}`
  } else {
    d = cubicD
  }

  if (useEndLead) {
    const leadTo = trimEndLead(endStub, { x: x2, y: y2 }, arrowheadEnd, sw, dotR)
    d += ` L ${leadTo.x} ${leadTo.y}`
  }

  return d
}

/** Trim a polyline shaft (elbow routing). */
export function buildTrimmedPolylinePathD(p) {
  const {
    points,
    strokeWidth: sw,
    dotR,
    arrowheadStart,
    arrowheadEnd,
    st,
    et,
  } = p
  if (!points?.length) return ''
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`

  const pts = points.map(pt => ({ ...pt }))
  const pullS = pullForCap(arrowheadStart, sw, dotR)
  const pullE = pullForCap(arrowheadEnd, sw, dotR)

  if (pts.length >= 2 && pullS > 0) {
    const p0 = pts[0]
    const p1 = pts[1]
    const segLen = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1
    const pull = Math.min(pullS, segLen * 0.97)
    if (arrowheadStart === 'dot') {
      const ux = (p1.x - p0.x) / segLen
      const uy = (p1.y - p0.y) / segLen
      pts[0] = { x: p0.x + ux * pull, y: p0.y + uy * pull }
    } else {
      pts[0] = { x: p0.x + st.dx * pull, y: p0.y + st.dy * pull }
    }
  }

  if (pts.length >= 2 && pullE > 0) {
    const pn = pts.length - 1
    const p0 = pts[pn - 1]
    const p1 = pts[pn]
    const segLen = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1
    const pull = Math.min(pullE, segLen * 0.97)
    if (arrowheadEnd === 'dot') {
      const ux = (p1.x - p0.x) / segLen
      const uy = (p1.y - p0.y) / segLen
      pts[pn] = { x: p1.x - ux * pull, y: p1.y - uy * pull }
    } else {
      pts[pn] = { x: p1.x - et.dx * pull, y: p1.y - et.dy * pull }
    }
  }

  return `M ${pts[0].x} ${pts[0].y} ${pts.slice(1).map(pt => `L ${pt.x} ${pt.y}`).join(' ')}`
}

/** Trim elbow path with quadratic fillet at the corner. */
export function buildTrimmedElbowPathD(p) {
  const {
    x1, y1, x2, y2,
    fillet,
    strokeWidth: sw,
    dotR,
    arrowheadStart,
    arrowheadEnd,
    st,
    et,
  } = p
  if (!fillet) {
    return buildTrimmedPolylinePathD({
      points: [{ x: x1, y: y1 }, { x: x2, y: y2 }],
      strokeWidth: sw,
      dotR,
      arrowheadStart,
      arrowheadEnd,
      st,
      et,
    })
  }

  const { ax, ay, bx, by, cx, cy } = fillet
  let sx = x1
  let sy = y1
  let ex = x2
  let ey = y2
  const pullS = pullForCap(arrowheadStart, sw, dotR)
  const pullE = pullForCap(arrowheadEnd, sw, dotR)

  const lenStart = Math.hypot(ax - x1, ay - y1) || 1
  const lenEnd = Math.hypot(x2 - bx, y2 - by) || 1

  if (pullS > 0) {
    const pull = Math.min(pullS, lenStart * 0.97)
    if (arrowheadStart === 'dot') {
      const ux = (ax - x1) / lenStart
      const uy = (ay - y1) / lenStart
      sx = x1 + ux * pull
      sy = y1 + uy * pull
    } else {
      sx = x1 + st.dx * pull
      sy = y1 + st.dy * pull
    }
  }

  if (pullE > 0) {
    const pull = Math.min(pullE, lenEnd * 0.97)
    if (arrowheadEnd === 'dot') {
      const ux = (x2 - bx) / lenEnd
      const uy = (y2 - by) / lenEnd
      ex = x2 - ux * pull
      ey = y2 - uy * pull
    } else {
      ex = x2 - et.dx * pull
      ey = y2 - et.dy * pull
    }
  }

  return `M ${sx} ${sy} L ${ax} ${ay} Q ${cx} ${cy} ${bx} ${by} L ${ex} ${ey}`
}

function quadCapTrimDist(cap, ringDist, arrowPull, pullFallback) {
  if (cap === 'dot') return ringDist
  if (cap === 'arrow') return arrowPull
  return pullFallback
}

function trimQuadShaft(x1, y1, cpx, cpy, x2, y2, pullEnd, pullStart) {
  let px0 = x1
  let py0 = y1
  let pcxx = cpx
  let pcyy = cpy
  let px1 = x2
  let py1 = y2

  if (pullEnd > 0) {
    const t = bisectTEnd(px0, py0, pcxx, pcyy, px1, py1, x2, y2, pullEnd)
    const sp = splitQuadratic(px0, py0, pcxx, pcyy, px1, py1, t)
    px0 = sp.lx0; py0 = sp.ly0; pcxx = sp.lcx; pcyy = sp.lcy; px1 = sp.lx1; py1 = sp.ly1
  }

  if (pullStart > 0) {
    const t = bisectTStart(px0, py0, pcxx, pcyy, px1, py1, x1, y1, pullStart)
    const sp = splitQuadratic(px0, py0, pcxx, pcyy, px1, py1, t)
    px0 = sp.rx0; py0 = sp.ry0; pcxx = sp.rcx; pcyy = sp.rcy; px1 = sp.rx1; py1 = sp.ry1
  }

  return `M ${px0} ${py0} Q ${pcxx} ${pcyy} ${px1} ${py1}`
}

/**
 * @param {object} p
 * @param {number} p.x1 p.y1 p.x2 p.y2 — bindings (cap centers)
 * @param {number} p.cpx p.cpy — control for quadratic (ignored when straight)
 * @param {number} p.bend
 * @param {number} p.strokeWidth
 * @param {number} p.dotR — ring radius (centerline)
 * @param {string} p.arrowheadStart p.arrowheadEnd — 'none' | 'arrow' | 'dot' | 'bar' | 'triangle' | 'diamond'
 * @param {{dx:number,dy:number}} p.st p.et — unit tangents for straight arrow trim
 * @returns {string} path `d` for the shaft only
 */
export function buildTrimmedShaftPathD(p) {
  const {
    x1,
    y1,
    x2,
    y2,
    cpx,
    cpy,
    bend,
    strokeWidth: sw,
    dotR,
    arrowheadStart,
    arrowheadEnd,
    st,
    et,
  } = p

  const isCurved = Math.abs(bend) >= 0.005
  // Ideal geometry: path end at dotR + sw from center (round cap kisses outer ring at dotR + sw/2).
  // Tiny negative slip closes sub-pixel antialias gap between shaft and ring without entering the hole.
  const ringJoinSlip = Math.min(1, sw * 0.12 + 0.42)
  const ringDist = dotR + sw - ringJoinSlip
  const arrowPull = sw * 0.62 + 0.4
  const headSize = Math.max(8, sw * 4.5) * 1.2
  const pullStart = quadCapTrimDist(arrowheadStart, ringDist, arrowPull, capPullDistance(arrowheadStart, sw, dotR, headSize) || 0)
  const pullEnd = quadCapTrimDist(arrowheadEnd, ringDist, arrowPull, capPullDistance(arrowheadEnd, sw, dotR, headSize) || 0)

  if (!isCurved) {
    const chord = Math.hypot(x2 - x1, y2 - y1) || 1
    const ux = (x2 - x1) / chord
    const uy = (y2 - y1) / chord
    let ps = pullStart
    let pe = pullEnd
    const sum = ps + pe
    if (sum > chord * 0.97) {
      const s = (chord * 0.97) / sum
      ps *= s
      pe *= s
    }
    const x1t = ps > 0 ? x1 + (arrowheadStart === 'dot' ? ux * ps : st.dx * ps) : x1
    const y1t = ps > 0 ? y1 + (arrowheadStart === 'dot' ? uy * ps : st.dy * ps) : y1
    const x2t = pe > 0 ? x2 - (arrowheadEnd === 'dot' ? ux * pe : et.dx * pe) : x2
    const y2t = pe > 0 ? y2 - (arrowheadEnd === 'dot' ? uy * pe : et.dy * pe) : y2
    return `M ${x1t} ${y1t} L ${x2t} ${y2t}`
  }

  return trimQuadShaft(x1, y1, cpx, cpy, x2, y2, pullEnd, pullStart)
}
