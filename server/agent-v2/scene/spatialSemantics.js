/**
 * Spatial semantics — read the whiteboard the way it was arranged.
 *
 * Users encode meaning through layout, not arrows: things placed near each
 * other are correlated (a cluster), aligned things are related/sequenced, and
 * shared color marks a cross-cutting theme. This module derives that structure
 * deterministically from geometry + style so Em can reason over it.
 *
 * Design contract (see docs/plans/2026-05-28-spatial-semantics.md):
 * - Scaffolding, not verdicts: we emit structure; the model interprets the arc.
 * - Position defines the group (clusters are proximity-only).
 * - Color is a weaker, cross-cutting signal (reported separately, may span clusters).
 *
 * Pure function. No canvas/store dependencies.
 */

// Shapes that carry layout meaning. Connectors/containers/strokes are excluded
// from clustering — they are structure *about* content, not content.
const NON_CONTENT_TYPES = new Set(['arrow', 'line', 'draw', 'frame', 'group'])

// Default/neutral colors are not intentional relationship signals.
const NEUTRAL_COLORS = new Set(['', 'black', 'grey', 'gray', 'none', 'white', 'default'])

const K_NEIGHBOR = 1.5          // T = K * median nearest-neighbor gap  → scale-invariant
const ALIGN_TOL_FRACTION = 0.25 // center alignment tolerance as fraction of median dimension
const MIN_ALIGN_RUN = 3         // a row/column needs at least this many members
const MAX_CLUSTERS = 12
const MAX_CLUSTER_MEMBERS = 40
const MAX_ALIGNMENTS = 12
const MAX_COLOR_GROUPS = 8

function box(s) {
  const x = Number(s.x) || 0
  const y = Number(s.y) || 0
  const w = Number(s.w ?? s.width) || 0
  const h = Number(s.h ?? s.height) || 0
  return { x0: x, y0: y, x1: x + w, y1: y + h, w, h, cx: x + w / 2, cy: y + h / 2 }
}

/** Edge-to-edge separation between two boxes (0 if they overlap on both axes). */
function gap(a, b) {
  const dx = Math.max(0, a.x0 - b.x1, b.x0 - a.x1)
  const dy = Math.max(0, a.y0 - b.y1, b.y0 - a.y1)
  return Math.hypot(dx, dy)
}

function median(nums) {
  if (!nums.length) return 0
  const sorted = [...nums].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function clamp01(n) {
  return Math.max(0, Math.min(1, n))
}

function round(n) {
  return Math.round(n)
}

function normalizeColor(shape) {
  const p = shape.props || {}
  let raw = p.color || p.fill || p.fillHex || shape.meta?.color || ''
  raw = String(raw).trim().toLowerCase()
  if (NEUTRAL_COLORS.has(raw)) return null
  return raw || null
}

/**
 * @param {Array} shapes - scene shapes: { id, type, x, y, w, h, props, meta }
 * @returns {undefined | { clusters, alignments, colorGroups, readingOrder, densityGradient }}
 */
export function buildSpatialSemantics(shapes, options = {}) {
  const {
    kNeighbor = K_NEIGHBOR,
    minAlignRun = MIN_ALIGN_RUN,
  } = options

  const content = (shapes || []).filter(
    s => s && s.id && !NON_CONTENT_TYPES.has(s.type)
  )
  if (content.length < 2) return undefined

  const boxes = new Map(content.map(s => [s.id, box(s)]))
  const dims = []
  for (const b of boxes.values()) {
    if (b.w) dims.push(b.w)
    if (b.h) dims.push(b.h)
  }
  const medianDim = median(dims) || 1

  // ── Clusters: proximity-only single-linkage with an adaptive threshold ──
  const nnGaps = []
  for (const a of content) {
    let best = Infinity
    for (const b of content) {
      if (a.id === b.id) continue
      const g = gap(boxes.get(a.id), boxes.get(b.id))
      if (g < best) best = g
    }
    if (Number.isFinite(best)) nnGaps.push(best)
  }
  const medianNN = median(nnGaps)
  // Fall back to a size-relative threshold if everything overlaps (medianNN === 0).
  const threshold = (medianNN > 0 ? medianNN : medianDim * 0.5) * kNeighbor

  // Union-find over neighbor graph.
  const parent = new Map(content.map(s => [s.id, s.id]))
  const find = id => {
    let r = id
    while (parent.get(r) !== r) r = parent.get(r)
    let cur = id
    while (parent.get(cur) !== r) { const next = parent.get(cur); parent.set(cur, r); cur = next }
    return r
  }
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb) }

  for (let i = 0; i < content.length; i++) {
    for (let j = i + 1; j < content.length; j++) {
      const a = content[i], b = content[j]
      if (gap(boxes.get(a.id), boxes.get(b.id)) <= threshold) union(a.id, b.id)
    }
  }

  const groups = new Map()
  for (const s of content) {
    const root = find(s.id)
    if (!groups.has(root)) groups.set(root, [])
    groups.get(root).push(s)
  }

  const shapeToCluster = new Map()
  let rawClusters = []
  for (const members of groups.values()) {
    if (members.length < 2) continue // singletons are not clusters
    rawClusters.push(members)
  }

  // Order clusters by reading order (left→right, then top→bottom) and id for stability.
  rawClusters.sort((m1, m2) => {
    const b1 = clusterBox(m1, boxes), b2 = clusterBox(m2, boxes)
    if (b1.x0 !== b2.x0) return b1.x0 - b2.x0
    if (b1.y0 !== b2.y0) return b1.y0 - b2.y0
    return m1[0].id.localeCompare(m2[0].id)
  })
  rawClusters = rawClusters.slice(0, MAX_CLUSTERS)

  const clusters = rawClusters.map((members, idx) => {
    const cid = `cluster-${idx + 1}`
    const cb = clusterBox(members, boxes)
    // Cohesion: tight intra-cluster spacing relative to threshold → near 1.
    const intraNN = []
    for (const a of members) {
      let best = Infinity
      for (const b of members) {
        if (a.id === b.id) continue
        const g = gap(boxes.get(a.id), boxes.get(b.id))
        if (g < best) best = g
      }
      if (Number.isFinite(best)) intraNN.push(best)
    }
    const cohesion = threshold > 0 ? clamp01(1 - median(intraNN) / threshold) : 1
    const area = Math.max(1, cb.w * cb.h)

    // Dominant intentional color among members.
    const colorCounts = {}
    for (const m of members) {
      const c = normalizeColor(m)
      if (c) colorCounts[c] = (colorCounts[c] || 0) + 1
    }
    const dominantColor = Object.entries(colorCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || null

    const sortedMembers = [...members].sort((a, b) => {
      const ba = boxes.get(a.id), bb = boxes.get(b.id)
      if (ba.y0 !== bb.y0) return ba.y0 - bb.y0
      return ba.x0 - bb.x0
    })
    for (const m of sortedMembers) shapeToCluster.set(m.id, cid)

    return {
      id: cid,
      memberIds: sortedMembers.slice(0, MAX_CLUSTER_MEMBERS).map(m => m.id),
      memberCount: members.length,
      bbox: { x: round(cb.x0), y: round(cb.y0), w: round(cb.w), h: round(cb.h) },
      centroid: { x: round((cb.x0 + cb.x1) / 2), y: round((cb.y0 + cb.y1) / 2) },
      dominantColor,
      cohesion: Math.round(cohesion * 100) / 100,
      density: Math.round((members.length / area) * 1e6) / 1e6,
    }
  })

  // ── Alignments: shared-center runs (columns by cx, rows by cy) ──
  const alignTol = Math.max(8, medianDim * ALIGN_TOL_FRACTION)
  const alignments = [
    ...detectRuns(content, boxes, 'column', alignTol, minAlignRun),
    ...detectRuns(content, boxes, 'row', alignTol, minAlignRun),
  ]
    .sort((a, b) => b.memberIds.length - a.memberIds.length)
    .slice(0, MAX_ALIGNMENTS)

  // ── Color groups: intentional color, may span clusters ──
  const colorBuckets = {}
  for (const s of content) {
    const c = normalizeColor(s)
    if (!c) continue
    ;(colorBuckets[c] ||= []).push(s.id)
  }
  const colorGroups = Object.entries(colorBuckets)
    .filter(([, ids]) => ids.length >= 2)
    .map(([color, ids]) => {
      const clusterIds = new Set(ids.map(id => shapeToCluster.get(id)).filter(Boolean))
      return {
        color,
        memberIds: ids.slice(0, MAX_CLUSTER_MEMBERS),
        memberCount: ids.length,
        spansClusters: clusterIds.size >= 2,
      }
    })
    .sort((a, b) => b.memberCount - a.memberCount)
    .slice(0, MAX_COLOR_GROUPS)

  const readingOrder = clusters.map(c => c.id)
  const densityGradient = describeDensityGradient(clusters)

  const out = {}
  if (clusters.length) out.clusters = clusters
  if (alignments.length) out.alignments = alignments
  if (colorGroups.length) out.colorGroups = colorGroups
  if (readingOrder.length > 1) out.readingOrder = readingOrder
  if (densityGradient) out.densityGradient = densityGradient

  return Object.keys(out).length ? out : undefined
}

function clusterBox(members, boxes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const m of members) {
    const b = boxes.get(m.id)
    x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0)
    x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1)
  }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 }
}

/** Detect aligned runs along an axis. axis='column' aligns by center-x, stacks by y. */
function detectRuns(content, boxes, axis, tol, minRun) {
  const isColumn = axis === 'column'
  const keyOf = id => (isColumn ? boxes.get(id).cx : boxes.get(id).cy)
  const orderOf = id => (isColumn ? boxes.get(id).y0 : boxes.get(id).x0)

  const sorted = [...content].sort((a, b) => keyOf(a.id) - keyOf(b.id))
  const runs = []
  let current = []
  let anchor = null
  for (const s of sorted) {
    const k = keyOf(s.id)
    if (anchor === null || Math.abs(k - anchor) <= tol) {
      current.push(s)
      anchor = anchor === null ? k : (anchor + k) / 2
    } else {
      if (current.length >= minRun) runs.push(current)
      current = [s]
      anchor = k
    }
  }
  if (current.length >= minRun) runs.push(current)

  return runs.map((members, idx) => {
    const ordered = [...members].sort((a, b) => orderOf(a.id) - orderOf(b.id))
    const positions = ordered.map(s => orderOf(s.id))
    const gaps = positions.slice(1).map((p, i) => p - positions[i])
    const meanGap = gaps.reduce((a, b) => a + b, 0) / (gaps.length || 1)
    const variance = gaps.length
      ? gaps.reduce((a, g) => a + (g - meanGap) ** 2, 0) / gaps.length
      : 0
    const regularity = meanGap > 0 ? clamp01(1 - Math.sqrt(variance) / meanGap) : 1
    return {
      id: `${axis}-${idx + 1}`,
      axis,
      memberIds: ordered.map(s => s.id),
      regularity: Math.round(regularity * 100) / 100,
    }
  })
}

function describeDensityGradient(clusters) {
  if (clusters.length < 2) return null
  const byX = [...clusters].sort((a, b) => a.centroid.x - b.centroid.x)
  const left = byX[0], right = byX[byX.length - 1]
  if (!left.density || !right.density) return null
  const ratio = left.density / right.density
  if (ratio >= 1.5) return 'denser-left'
  if (ratio <= 1 / 1.5) return 'denser-right'
  return 'even'
}
