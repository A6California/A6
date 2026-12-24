/**
 * A6 Canvas Engine — Pen & Highlighter stroke pipeline helpers.
 *
 * Pure geometry, sampling, velocity-pressure simulation, commit compaction,
 * tap-dot outlines, and direct Canvas 2D rendering. Kept free of React/DOM
 * layout reads so live drawing stays 60–120fps without blobs, dropped tails,
 * or GC spikes.
 */

// ── Non-reactive active drawing flag (zero Zustand re-renders) ────────────────

let activeDrawing = false

/** True while the user is mid-stroke with pen/highlighter. */
export function isDrawingStroke() {
  return activeDrawing
}

/** Mark whether a live pen/highlighter stroke is in progress. */
export function setDrawingStroke(active) {
  activeDrawing = Boolean(active)
}

// ── Numeric helpers ───────────────────────────────────────────────────────────

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v
}

export function round2(v) {
  return Math.round(v * 100) / 100 || 0
}

function round3(v) {
  return Math.round(v * 1000) / 1000 || 0
}

// ── Zoom-aware sampling & time-based velocity pressure ────────────────────────

/**
 * Minimum distance (in page px) between accepted raw samples.
 * Scales inversely with zoom so fine details at 200–400% capture crisp curves
 * while zoomed-out drawing filters sub-pixel pointer jitter.
 */
export function minDrawSampleDist(zoom = 1) {
  const z = Math.max(Number(zoom) || 1, 0.05)
  return clamp(0.75 / z, 0.12, 2.5)
}

/** True when (x, y) is far enough from `last` to record a new sample. */
export function shouldAcceptDrawPoint(last, x, y, minDist) {
  if (!last) return true
  const dx = x - last.x
  const dy = y - last.y
  return dx * dx + dy * dy >= minDist * minDist
}

/**
 * Unwrap high-frequency pointer samples coalesced into a single pointermove.
 * Recovers smooth curves across 120–240Hz input and brief main-thread hitches.
 */
export function extractCoalescedEvents(e) {
  const native = e?.nativeEvent ?? e
  if (typeof native?.getCoalescedEvents === 'function') {
    const list = native.getCoalescedEvents()
    if (list && list.length > 0) return list
  }
  return [e]
}

/**
 * Time-based, zoom-invariant velocity pressure for mouse/trackpad pen strokes.
 *
 * Unlike perfect-freehand's sample-distance simulatePressure (which bloats to
 * 1.55× size on slow small details, zoomed-in drawing, or 120–240Hz input),
 * pressure caps at 0.50 (exact 1.0× chosen pen size) when moving slowly and
 * gently tapers down to 0.28 on fast sweeps.
 */
export function computeVelocityPressure(prevPressure, screenDist, dtMs) {
  const dt = clamp(dtMs > 0 ? dtMs : 16, 1, 80)
  const speed = screenDist / dt // screen px per ms
  const speedNorm = Math.min(1, speed / 2.4)
  const target = 0.50 - speedNorm * 0.22
  const prev = typeof prevPressure === 'number' ? prevPressure : 0.50
  return prev + (target - prev) * 0.35
}

/** Smooth hardware stylus pressure to reject single-sample 0/1 spikes. */
export function resolveStylusPressure(rawPressure, prevPressure) {
  const fallback = typeof prevPressure === 'number' ? prevPressure : 0.5
  if (!(typeof rawPressure === 'number' && rawPressure > 0)) return fallback
  const clamped = clamp(rawPressure, 0.05, 1)
  return fallback + (clamped - fallback) * 0.65
}

function clientToPageCached(clientX, clientY, rect, camera) {
  const relX = rect ? clientX - rect.left : clientX
  const relY = rect ? clientY - rect.top : clientY
  return {
    x: relX / camera.z - camera.x,
    y: relY / camera.z - camera.y,
  }
}

function nextSamplePressure(d, sample, screenDist, dtMs) {
  if (d.tool === 'highlight') return 0.5
  if (d.usesRealPressure) return resolveStylusPressure(sample.pressure, d.lastPressure)
  return computeVelocityPressure(d.lastPressure, screenDist, dtMs)
}

function resolveBatchStepDt(d, samples, fallbackEvent) {
  const endTs = samples[samples.length - 1]?.timeStamp || fallbackEvent?.timeStamp || 0
  const rawDt = d.lastTimeStamp > 0 && endTs > d.lastTimeStamp ? endTs - d.lastTimeStamp : 16
  return { endTs, stepDt: rawDt / samples.length }
}

/**
 * Ingest all coalesced pointer samples for one pointermove into `d`.
 * Uses cached `d.viewportRect` to avoid forcing synchronous layout per move.
 * Returns the number of points appended.
 */
export function appendDrawSamples(d, e, camera) {
  const samples = extractCoalescedEvents(e)
  const minDist = minDrawSampleDist(camera.z)
  const { endTs, stepDt } = resolveBatchStepDt(d, samples, e)
  let added = 0

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i]
    const cx = s.clientX
    const cy = s.clientY
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue

    const { x, y } = clientToPageCached(cx, cy, d.viewportRect, camera)
    const last = d.points[d.points.length - 1]
    if (!shouldAcceptDrawPoint(last, x, y, minDist)) continue

    const screenDist = d.lastClientX != null
      ? Math.hypot(cx - d.lastClientX, cy - d.lastClientY)
      : 0
    const pressure = nextSamplePressure(d, s, screenDist, stepDt)

    d.points.push({ x, y, pressure })
    d.strokeTuples.push([x, y, pressure])
    d.lastPressure = pressure
    d.lastClientX = cx
    d.lastClientY = cy
    added += 1
  }

  if (endTs > 0) d.lastTimeStamp = endTs
  return added
}

/**
 * Append the pointerup position when the pointer moved slightly after the last
 * pointermove so fast flicks and small details never lose their final tail.
 */
export function appendFinalDrawPoint(d, e, camera) {
  if (!e || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return false
  const { x, y } = clientToPageCached(e.clientX, e.clientY, d.viewportRect, camera)
  const last = d.points[d.points.length - 1]
  const minTail = Math.max(0.05, minDrawSampleDist(camera.z) * 0.35)
  if (!shouldAcceptDrawPoint(last, x, y, minTail)) return false

  const screenDist = d.lastClientX != null
    ? Math.hypot(e.clientX - d.lastClientX, e.clientY - d.lastClientY)
    : 0
  const endTs = e.timeStamp || 0
  const dt = d.lastTimeStamp > 0 && endTs > d.lastTimeStamp ? endTs - d.lastTimeStamp : 16
  const pressure = nextSamplePressure(d, e, screenDist, dt)

  d.points.push({ x, y, pressure })
  d.strokeTuples.push([x, y, pressure])
  d.lastPressure = pressure
  return true
}

// ── Commit-time compaction (RDP + max segment cap + 2dp rounding) ─────────────

function pointToSegmentError(p, a, b) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  let t = 0
  let distSq
  if (lenSq === 0) {
    const px = p.x - a.x
    const py = p.y - a.y
    distSq = px * px + py * py
  } else {
    t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1)
    const projX = a.x + t * dx
    const projY = a.y + t * dy
    const px = p.x - projX
    const py = p.y - projY
    distSq = px * px + py * py
  }
  const interpP = (a.pressure ?? 0.5) + ((b.pressure ?? 0.5) - (a.pressure ?? 0.5)) * t
  const pErr = Math.abs((p.pressure ?? 0.5) - interpP)
  return { distSq, pErr }
}

function findSegmentSplit(points, start, end) {
  const a = points[start]
  const b = points[end]
  let maxDistSq = -1
  let maxPErr = -1
  let distSplitIdx = -1
  let pressureSplitIdx = -1
  for (let i = start + 1; i < end; i += 1) {
    const { distSq, pErr } = pointToSegmentError(points[i], a, b)
    if (distSq > maxDistSq) {
      maxDistSq = distSq
      distSplitIdx = i
    }
    if (pErr > maxPErr) {
      maxPErr = pErr
      pressureSplitIdx = i
    }
  }
  const segDx = b.x - a.x
  const segDy = b.y - a.y
  return { maxDistSq, maxPErr, distSplitIdx, pressureSplitIdx, segLenSq: segDx * segDx + segDy * segDy }
}

function chooseSplitIndex(info, epsSq, pressureEpsilon, maxSegSq, start, end) {
  if (info.maxDistSq > epsSq) return info.distSplitIdx
  if (info.maxPErr > pressureEpsilon) return info.pressureSplitIdx
  if (maxSegSq > 0 && info.segLenSq > maxSegSq) return (start + end) >> 1
  return -1
}

/**
 * Iterative Ramer-Douglas-Peucker simplification that preserves both tight
 * curvature and pressure variations while keeping segments <= `maxSegLen`
 * so even the smallest (8px diameter / 4px radius) pixel eraser splits straight runs.
 */
export function simplifyDrawPoints(points, { epsilon = 0.22, pressureEpsilon = 0.04, maxSegLen = 3.5 } = {}) {
  const n = points?.length ?? 0
  if (n <= 2) return points ? points.slice() : []

  const keep = new Uint8Array(n)
  keep[0] = 1
  keep[n - 1] = 1
  const epsSq = epsilon * epsilon
  const maxSegSq = maxSegLen * maxSegLen
  const stack = [[0, n - 1]]

  while (stack.length > 0) {
    const [start, end] = stack.pop()
    if (end - start <= 1) continue
    const info = findSegmentSplit(points, start, end)
    const splitIdx = chooseSplitIndex(info, epsSq, pressureEpsilon, maxSegSq, start, end)
    if (splitIdx !== -1) {
      keep[splitIdx] = 1
      stack.push([start, splitIdx], [splitIdx, end])
    }
  }

  const out = []
  for (let i = 0; i < n; i += 1) {
    if (keep[i]) out.push(points[i])
  }
  return out
}

function safeStrokeSize(size) {
  return typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : 4
}

function computePointsBounds(points) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i]
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }
  return { minX, minY, maxX, maxY }
}

/**
 * Build a centered bounding box + single local point for a stationary pen tap dot.
 * Keeps the dot visually centered on the exact tapped coordinates while giving
 * selection, hit-testing, eraser bounds, and export an accurate box.
 */
export function finalizeTapDot(point, strokeSize = 4) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null
  const size = safeStrokeSize(strokeSize)
  const r = size / 2
  const boxX = round2(point.x - r)
  const boxY = round2(point.y - r)
  return {
    x: boxX,
    y: boxY,
    w: Math.max(round2(size), 1),
    h: Math.max(round2(size), 1),
    points: [{
      x: round2(point.x - boxX),
      y: round2(point.y - boxY),
      pressure: round3(Number.isFinite(point.pressure) ? point.pressure : 0.5),
    }],
  }
}

/**
 * Convert raw page-space stroke points into a compact, shape-local payload.
 * Uses a single scan for bounds (no spread stack-overflow on long strokes),
 * applies sub-pixel simplification, and rounds coordinates to 2 decimal places.
 */
export function finalizeDrawPoints(rawPoints, strokeSize = 4) {
  const n = rawPoints?.length ?? 0
  if (!n) return null
  if (n === 1) return finalizeTapDot(rawPoints[0], strokeSize)

  const { minX, minY, maxX, maxY } = computePointsBounds(rawPoints)
  const epsilon = clamp(safeStrokeSize(strokeSize) * 0.055, 0.08, 0.32)
  const simplified = simplifyDrawPoints(rawPoints, { epsilon, pressureEpsilon: 0.04, maxSegLen: 3.5 })

  const originX = round2(minX)
  const originY = round2(minY)
  const localPoints = simplified.map((p) => ({
    x: round2(p.x - originX),
    y: round2(p.y - originY),
    pressure: round3(p.pressure ?? 0.5),
  }))

  return {
    x: originX,
    y: originY,
    w: Math.max(round2(maxX - minX), 1),
    h: Math.max(round2(maxY - minY), 1),
    points: localPoints,
  }
}

// ── Tap-dot outline + Direct Canvas 2D rendering & dirty-rect tracking ────────

/**
 * Crisp centered circular polygon outline for a single-point tap dot.
 * Avoids perfect-freehand's [1, 1] synthetic offset so dots land dead-center.
 */
export function buildDotOutline(cx, cy, size = 4, pressure = 0.5, thinning = 0.45, steps = 16) {
  const safeSize = safeStrokeSize(size)
  const safePressure = Number.isFinite(pressure) ? clamp(pressure, 0.05, 1) : 0.5
  const r = Math.max(0.5, safeSize * (0.5 - thinning * (0.5 - safePressure)))
  const out = new Array(steps)
  for (let i = 0; i < steps; i += 1) {
    const a = (i / steps) * Math.PI * 2
    out[i] = [cx + Math.cos(a) * r, cy + Math.sin(a) * r]
  }
  return out
}

/**
 * Draw a perfect-freehand outline polygon directly onto a 2D canvas context
 * with quadratic midpoint curves. Zero SVG string allocation, zero Path2D parse.
 */
export function drawStrokeOutlineOnCanvas(ctx, outlinePoints) {
  const n = outlinePoints?.length ?? 0
  if (n < 2) return
  const [x0, y0] = outlinePoints[0]
  ctx.beginPath()
  ctx.moveTo(x0, y0)
  for (let i = 0; i < n; i += 1) {
    const [ax, ay] = outlinePoints[i]
    const [bx, by] = outlinePoints[(i + 1) % n]
    ctx.quadraticCurveTo(ax, ay, (ax + bx) * 0.5, (ay + by) * 0.5)
  }
  ctx.closePath()
  ctx.fill()
}

/**
 * Compute the backing-store pixel rectangle covering `outlinePoints`, clamped
 * to [0..canvasW, 0..canvasH], for minimal dirty-rect clears between frames.
 */
export function computeOutlineScreenBounds(outlinePoints, camera, dpr, canvasW, canvasH, padPx = 8) {
  const n = outlinePoints?.length ?? 0
  if (!n) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i < n; i += 1) {
    const pt = outlinePoints[i]
    if (pt[0] < minX) minX = pt[0]
    if (pt[1] < minY) minY = pt[1]
    if (pt[0] > maxX) maxX = pt[0]
    if (pt[1] > maxY) maxY = pt[1]
  }
  const scale = dpr * camera.z
  const sx1 = Math.max(0, Math.floor((minX + camera.x) * scale) - padPx)
  const sy1 = Math.max(0, Math.floor((minY + camera.y) * scale) - padPx)
  const sx2 = Math.min(canvasW, Math.ceil((maxX + camera.x) * scale) + padPx)
  const sy2 = Math.min(canvasH, Math.ceil((maxY + camera.y) * scale) + padPx)
  if (sx2 <= sx1 || sy2 <= sy1) return null
  return { x: sx1, y: sy1, w: sx2 - sx1, h: sy2 - sy1 }
}
