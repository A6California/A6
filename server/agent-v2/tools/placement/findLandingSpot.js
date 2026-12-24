/**
 * Natural "where to land" solver for Em's board creations and whole-map moves.
 *
 * Instead of always dumping work on top of the viewport center or shoving it
 * off to the far right of everything, this searches natural sides around the
 * focus anchor (right, below, left, above), checks open pockets inside the
 * current view, and zooms out past immediate blockers when crowded.
 *
 * Returns { x, y, side, overlaps, inViewport, zoomedOut, confident, note? }
 * so tools know both where work landed and whether Em should check in with
 * the person.
 */
import { normalizeRect, pushOffOverlap, rectCenter, rectInside, rectsIntersect, unionRects } from './geometry.js'

const ALL_SIDES = ['right', 'below', 'left', 'above']
const SIDE_PREFERENCE = { right: 0, below: 80, left: 140, above: 220 }
const ALIGN_BONUS = 80
const IN_VIEW_BONUS = 120
const WRONG_SIDE_PENALTY = 50_000

const SIDE_ALIASES = {
  right: 'right', east: 'right', e: 'right', beside: 'right', next: 'right',
  below: 'below', bottom: 'below', under: 'below', underneath: 'below', down: 'below', south: 'below', s: 'below',
  left: 'left', west: 'left', w: 'left',
  above: 'above', top: 'above', over: 'above', up: 'above', north: 'above', n: 'above',
}

/** Map loose spatial words ("bottom", "under", "west") to right | below | left | above, or null. */
export function normalizeSide(side) {
  if (!side) return null
  return SIDE_ALIASES[String(side).toLowerCase().trim()] || null
}

/** Distance between the nearest edges of two axis-aligned rects (0 when touching/overlapping). */
function edgeDistance(a, b) {
  const dx = Math.max(0, b.x - (a.x + a.w), a.x - (b.x + b.w))
  const dy = Math.max(0, b.y - (a.y + a.h), a.y - (b.y + b.h))
  return Math.hypot(dx, dy)
}

function isFree(rect, occupied, gap) {
  return !occupied.some((other) => rectsIntersect(rect, other, gap))
}

function sideOrigins(ref, size, side, gap) {
  const w = size.w
  const h = size.h
  if (side === 'right') {
    const x = Math.round(ref.x + ref.w + gap)
    return [
      { x, y: Math.round(ref.y), aligned: true },
      { x, y: Math.round(ref.y + (ref.h - h) / 2), aligned: false },
      { x, y: Math.round(ref.y + ref.h - h), aligned: false },
    ]
  }
  if (side === 'left') {
    const x = Math.round(ref.x - w - gap)
    return [
      { x, y: Math.round(ref.y), aligned: true },
      { x, y: Math.round(ref.y + (ref.h - h) / 2), aligned: false },
      { x, y: Math.round(ref.y + ref.h - h), aligned: false },
    ]
  }
  if (side === 'below') {
    const y = Math.round(ref.y + ref.h + gap)
    return [
      { x: Math.round(ref.x), y, aligned: true },
      { x: Math.round(ref.x + (ref.w - w) / 2), y, aligned: false },
      { x: Math.round(ref.x + ref.w - w), y, aligned: false },
    ]
  }
  const y = Math.round(ref.y - h - gap)
  return [
    { x: Math.round(ref.x), y, aligned: true },
    { x: Math.round(ref.x + (ref.w - w) / 2), y, aligned: false },
    { x: Math.round(ref.x + ref.w - w), y, aligned: false },
  ]
}

/** Step a blocked candidate along its own side until it clears every blocker. */
function stepAlongSide(start, side, occupied, gap) {
  let cand = { ...start }
  for (let i = 0; i < 16; i += 1) {
    const hit = occupied.find((other) => rectsIntersect(cand, other, gap))
    if (!hit) return cand
    if (side === 'right') cand = { ...cand, x: Math.round(hit.x + hit.w + gap) }
    else if (side === 'left') cand = { ...cand, x: Math.round(hit.x - cand.w - gap) }
    else if (side === 'below') cand = { ...cand, y: Math.round(hit.y + hit.h + gap) }
    else cand = { ...cand, y: Math.round(hit.y - cand.h - gap) }
  }
  return null
}

function viewportCandidates(view, size) {
  if (!view || size.w + 120 > view.w || size.h + 120 > view.h) return []
  const pad = 60
  const leftX = Math.round(view.x + pad)
  const rightX = Math.round(view.x + view.w - size.w - pad)
  const topY = Math.round(view.y + pad)
  const bottomY = Math.round(view.y + view.h - size.h - pad)
  const midX = Math.round(view.x + (view.w - size.w) / 2)
  const midY = Math.round(view.y + (view.h - size.h) / 2)
  return [
    { x: leftX, y: topY, side: 'view', aligned: true, stepped: false },
    { x: rightX, y: topY, side: 'right', aligned: false, stepped: false },
    { x: leftX, y: bottomY, side: 'below', aligned: false, stepped: false },
    { x: rightX, y: bottomY, side: 'below', aligned: false, stepped: false },
    { x: midX, y: midY, side: 'view', aligned: false, stepped: false },
  ]
}

function viewportSideOrigins(ref, view, size, side, gap) {
  if (!view) return []
  const w = size.w
  const h = size.h
  const midX = Math.round(view.x + (view.w - w) / 2)
  const midY = Math.round(view.y + (view.h - h) / 2)
  if (side === 'right') {
    const x = Math.round(ref.x + ref.w + gap)
    return [{ x, y: midY, aligned: false }, { x, y: Math.round(view.y + 40), aligned: false }]
  }
  if (side === 'left') {
    const x = Math.round(ref.x - w - gap)
    return [{ x, y: midY, aligned: false }, { x, y: Math.round(view.y + 40), aligned: false }]
  }
  if (side === 'below') {
    const y = Math.round(ref.y + ref.h + gap)
    return [{ x: midX, y, aligned: false }, { x: Math.round(view.x + 40), y, aligned: false }]
  }
  const y = Math.round(ref.y - h - gap)
  return [{ x: midX, y, aligned: false }, { x: Math.round(view.x + 40), y, aligned: false }]
}

function viewportPocketCandidates(view, size, occupied, gap) {
  if (!view || size.w + 24 > view.w || size.h + 24 > view.h) return []
  const out = []
  const seen = new Set()
  const visible = occupied.filter((rect) => rectsIntersect(rect, view, 0)).slice(0, 40)
  for (const rect of visible) {
    const spots = [
      { x: Math.round(rect.x + rect.w + gap), y: Math.round(rect.y) },
      { x: Math.round(rect.x - size.w - gap), y: Math.round(rect.y) },
      { x: Math.round(rect.x), y: Math.round(rect.y + rect.h + gap) },
      { x: Math.round(rect.x), y: Math.round(rect.y - size.h - gap) },
    ]
    for (const spot of spots) {
      const key = `${spot.x},${spot.y}`
      if (seen.has(key)) continue
      seen.add(key)
      const cand = { x: spot.x, y: spot.y, w: size.w, h: size.h }
      if (rectInside(view, cand, 12) && isFree(cand, occupied, gap)) {
        out.push({ ...cand, side: 'view', aligned: true, stepped: false })
      }
    }
  }
  return out
}

function collectSideCandidates(ref, size, occupied, gap, stepped, view = null) {
  const out = []
  for (const side of ALL_SIDES) {
    const origins = [...sideOrigins(ref, size, side, gap), ...viewportSideOrigins(ref, view, size, side, gap)]
    const seen = new Set()
    for (const origin of origins) {
      const key = `${origin.x},${origin.y}`
      if (seen.has(key)) continue
      seen.add(key)
      const rect = { x: origin.x, y: origin.y, w: size.w, h: size.h }
      if (isFree(rect, occupied, gap)) {
        out.push({ ...rect, side, aligned: origin.aligned, stepped })
      } else if (!stepped) {
        const cleared = stepAlongSide(rect, side, occupied, gap)
        if (cleared && isFree(cleared, occupied, gap)) {
          out.push({ ...cleared, side, aligned: origin.aligned, stepped: true })
        }
      }
    }
  }
  return out
}

function scoreCandidate(cand, { focusRef, view, preferredSide, hasAnchor = false }) {
  const dist = edgeDistance(cand, focusRef)
  const sideCost = preferredSide
    ? (cand.side === preferredSide ? 0 : WRONG_SIDE_PENALTY)
    : (SIDE_PREFERENCE[cand.side] ?? 60)
  const alignBonus = cand.aligned ? -ALIGN_BONUS : 0
  const inView = view && rectInside(view, cand, 0)
  const overlapsView = view && rectsIntersect(cand, view, 0)
  const viewBonus = inView ? -IN_VIEW_BONUS : overlapsView ? -40 : 0
  const centerRef = !hasAnchor && view ? view : focusRef
  const centerTie = Math.hypot(
    rectCenter(cand).x - rectCenter(centerRef).x,
    rectCenter(cand).y - rectCenter(centerRef).y,
  ) * 0.05
  return dist + sideCost + alignBonus + viewBonus + centerTie
}

function buildSpotNote({ preferredSide, side, zoomedOut, stepped }) {
  if (preferredSide && side !== preferredSide) {
    return `The space ${preferredSide} was occupied, so A6 landed ${side} instead — check with the person if they want it somewhere else.`
  }
  if (stepped && preferredSide) {
    return `Existing items sat right ${preferredSide}, so A6 stepped just past them to avoid overlapping anything.`
  }
  if (zoomedOut) {
    return `Immediate space around the view was crowded, so A6 zoomed out and landed ${side} in clear space — ask if they prefer another spot.`
  }
  return undefined
}

function emptyBoardSpot(size, view) {
  if (!view) {
    return { x: 100, y: 100, side: 'center', overlaps: false, inViewport: true, zoomedOut: false, confident: true }
  }
  return {
    x: Math.round(view.x + Math.max(40, (view.w - size.w) / 2)),
    y: Math.round(view.y + Math.max(40, (view.h - size.h) / 3)),
    side: 'center',
    overlaps: false,
    inViewport: true,
    zoomedOut: false,
    confident: true,
  }
}

function gatherCandidates(focusRef, allBounds, size, rects, view, wantedSide, gap) {
  const candidates = collectSideCandidates(focusRef, size, rects, gap, false, view)
  if (allBounds !== focusRef) {
    candidates.push(...collectSideCandidates(allBounds, size, rects, gap, true, view))
  }
  if (!wantedSide && view) {
    for (const vc of viewportCandidates(view, size)) {
      const rect = { x: vc.x, y: vc.y, w: size.w, h: size.h }
      if (isFree(rect, rects, gap)) candidates.push({ ...rect, side: vc.side, aligned: vc.aligned, stepped: false })
    }
    candidates.push(...viewportPocketCandidates(view, size, rects, gap))
  }
  return candidates
}

function pickBestCandidate(candidates, opts) {
  let best = null
  for (const cand of candidates) {
    const score = scoreCandidate(cand, opts)
    if (!best || score < best.score) best = { cand, score }
  }
  return best?.cand || null
}

function fallbackSpot(allBounds, size, rects, view, gap) {
  const start = { x: Math.round(allBounds.x + allBounds.w + gap), y: Math.round(allBounds.y), w: size.w, h: size.h }
  const rect = pushOffOverlap(start, rects, { gap }).rect
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    side: 'right',
    overlaps: !isFree(rect, rects, gap),
    inViewport: Boolean(view && rectsIntersect(rect, view, 0)),
    zoomedOut: true,
    confident: false,
    note: 'The board is tightly packed here, so A6 placed this past the outer edge — ask if they want it moved.',
  }
}

function formatChosenSpot(chosen, focusRef, view, wantedSide, gap) {
  const dist = edgeDistance(chosen, focusRef)
  const zoomedOut = chosen.stepped && dist > Math.max(gap * 4, 320)
  const wrongSide = Boolean(wantedSide && chosen.side !== wantedSide)
  const note = buildSpotNote({ preferredSide: wantedSide, side: chosen.side, zoomedOut, stepped: chosen.stepped })
  return {
    x: chosen.x,
    y: chosen.y,
    side: chosen.side,
    overlaps: false,
    inViewport: Boolean(view && rectsIntersect(chosen, view, 0)),
    zoomedOut,
    confident: !wrongSide && !zoomedOut,
    ...(note ? { note } : {}),
  }
}

function resolveFocusRef(anchor, rects, view) {
  const allBounds = unionRects(rects)
  const visible = view ? rects.filter((r) => rectsIntersect(r, view, 0)) : []
  const focusRef = normalizeRect(anchor) || (visible.length ? unionRects(visible) : allBounds)
  return { allBounds, focusRef }
}

/**
 * Find the best collision-free top-left (x, y) to land a rectangle of `size`.
 *
 * @param {object} opts
 * @param {{ w: number, h: number }} opts.size
 * @param {Array<{ x: number, y: number, w: number, h: number }>} [opts.occupied]
 * @param {{ x: number, y: number, w: number, h: number }|null} [opts.anchor]
 * @param {{ x: number, y: number, w: number, h: number }|null} [opts.viewport]
 * @param {string|null} [opts.preferredSide]  'right' | 'below' | 'left' | 'above'
 * @param {number} [opts.gap]
 */
export function findLandingSpot({
  size,
  occupied = [],
  anchor = null,
  viewport = null,
  preferredSide = null,
  gap = 48,
}) {
  const cleanSize = { w: Math.max(40, Math.round(size?.w || 240)), h: Math.max(40, Math.round(size?.h || 160)) }
  const rects = occupied.map((r) => normalizeRect(r)).filter(Boolean)
  const view = normalizeRect(viewport)
  const wantedSide = normalizeSide(preferredSide)

  if (!rects.length) return emptyBoardSpot(cleanSize, view)

  const { allBounds, focusRef } = resolveFocusRef(anchor, rects, view)
  const candidates = gatherCandidates(focusRef, allBounds, cleanSize, rects, view, wantedSide, gap)
  const chosen = pickBestCandidate(candidates, { focusRef, view, preferredSide: wantedSide, hasAnchor: Boolean(anchor) })
  if (!chosen) return fallbackSpot(allBounds, cleanSize, rects, view, gap)
  return formatChosenSpot(chosen, focusRef, view, wantedSide, gap)
}
