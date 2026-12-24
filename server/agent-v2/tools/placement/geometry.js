export const DEFAULT_GAP = {
  note: 20,
  card: 24,
  document: 48,
  image: 48,
  frame: 32,
  text: 20,
  primitive: 24,
}

/** Page-space working view when the live camera is zoomed in tighter than this. */
export const DEFAULT_PLACEMENT_VIEW = { w: 1400, h: 900 }

export function normalizeRect(rect, fallback = null) {
  if (!rect) return fallback
  const x = Number(rect.x)
  const y = Number(rect.y)
  const w = Number(rect.w ?? rect.width)
  const h = Number(rect.h ?? rect.height)
  if (![x, y, w, h].every(Number.isFinite)) return fallback
  return { x, y, w, h, width: w, height: h }
}

export function rectCenter(rect) {
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 }
}

export function rectsIntersect(a, b, padding = 0) {
  return !(
    a.x + a.w + padding <= b.x ||
    b.x + b.w + padding <= a.x ||
    a.y + a.h + padding <= b.y ||
    b.y + b.h + padding <= a.y
  )
}

export function intersectionArea(a, b, padding = 0) {
  const ax1 = a.x - padding
  const ay1 = a.y - padding
  const ax2 = a.x + a.w + padding
  const ay2 = a.y + a.h + padding
  const bx1 = b.x
  const by1 = b.y
  const bx2 = b.x + b.w
  const by2 = b.y + b.h
  const w = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1))
  const h = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1))
  return w * h
}

export function rectInside(region, rect, padding = 0) {
  const r = normalizeRect(region)
  if (!r) return true
  return rect.x >= r.x + padding
    && rect.y >= r.y + padding
    && rect.x + rect.w <= r.x + r.w - padding
    && rect.y + rect.h <= r.y + r.h - padding
}

/**
 * Soft composition alignment — prefer packing regions that share an edge with
 * nearby content so free-space placement still feels intentional.
 *
 * - left/right of an anchor → prefer top-align (primary), vertical center (soft)
 * - above/below an anchor → prefer left-align (primary), horizontal center (soft)
 */
export function alignmentPenalty(rect, alignBounds = null, preferredSide = null) {
  const align = normalizeRect(alignBounds)
  if (!align || !rect) return 0
  const side = String(preferredSide || '').toLowerCase()
  if (side === 'right' || side === 'left') {
    const topDelta = Math.abs(rect.y - align.y)
    const centerDelta = Math.abs((rect.y + rect.h / 2) - (align.y + align.h / 2))
    return topDelta * 2.5 + centerDelta * 0.35
  }
  if (side === 'above' || side === 'top' || side === 'below' || side === 'bottom') {
    const leftDelta = Math.abs(rect.x - align.x)
    const centerDelta = Math.abs((rect.x + rect.w / 2) - (align.x + align.w / 2))
    return leftDelta * 2.5 + centerDelta * 0.35
  }
  return Math.abs(rect.y - align.y) * 1.5 + Math.abs(rect.x - align.x) * 0.5
}

/** True when a rect centre sits on the opposite side of the anchor from the named side. */
function isOnWrongSide(side, center, anchor) {
  if (side === 'right') return center.x < anchor.x
  if (side === 'left') return center.x > anchor.x
  if (side === 'below' || side === 'bottom') return center.y < anchor.y
  if (side === 'above' || side === 'top') return center.y > anchor.y
  return false
}

/** Penalty for a rect centre that lands on the wrong side of the anchor; 0 without an anchor or a side. */
function wrongSidePenalty(center, anchor, preferredSide) {
  if (!anchor || !preferredSide) return 0
  const side = String(preferredSide).toLowerCase()
  // Strong enough that a farther free region on the requested side beats a
  // nearer free region on the opposite side (dense-board UXR).
  const wrongSide = 8_000
  return isOnWrongSide(side, center, anchor) ? wrongSide : 0
}

export function scoreRect(rect, {
  region = null,
  occupied = [],
  anchor = null,
  gap = 20,
  preferredSide = null,
  alignBounds = null,
} = {}) {
  const visiblePenalty = rectInside(region, rect, 0) ? 0 : 1_000_000
  const overlapPenalty = occupied.reduce((sum, other) => sum + intersectionArea(rect, other, gap), 0) * 200
  const center = rectCenter(rect)
  const anchorPenalty = anchor ? Math.hypot(center.x - anchor.x, center.y - anchor.y) : 0
  const sidePenalty = wrongSidePenalty(center, anchor, preferredSide)
  const alignPenalty = alignmentPenalty(rect, alignBounds || null, preferredSide)
  return visiblePenalty + overlapPenalty + anchorPenalty + sidePenalty + alignPenalty
}

/**
 * Placement treats a tight camera as if the user had zoomed out to a
 * comfortable board view. Never shrinks an already-wide viewport.
 */
export function expandToPlacementView(rect, {
  minW = DEFAULT_PLACEMENT_VIEW.w,
  minH = DEFAULT_PLACEMENT_VIEW.h,
} = {}) {
  const region = normalizeRect(rect)
  if (!region) return null
  const w = Math.max(region.w, minW)
  const h = Math.max(region.h, minH)
  if (w === region.w && h === region.h) return region
  const cx = region.x + region.w / 2
  const cy = region.y + region.h / 2
  return {
    x: cx - w / 2,
    y: cy - h / 2,
    w,
    h,
    width: w,
    height: h,
  }
}

export function clampToViewport(rect, viewport, padding = 16) {
  const region = normalizeRect(viewport)
  if (!region) return rect
  const maxX = region.x + region.w - rect.w - padding
  const maxY = region.y + region.h - rect.h - padding
  return {
    ...rect,
    x: Math.min(Math.max(rect.x, region.x + padding), Math.max(region.x + padding, maxX)),
    y: Math.min(Math.max(rect.y, region.y + padding), Math.max(region.y + padding, maxY)),
  }
}

/**
 * Keep a "beside" rect from being clamped back onto the artifact it sits next to.
 * Prefer the unclamped beside slot (even if slightly off-viewport) over covering.
 */
export function finalizeBesideRect(rect, { occupied = [], viewport = null, gap = 20 } = {}) {
  const proposed = normalizeRect(rect)
  if (!proposed) return { rect, overlapsAvoided: false, source: 'invalid' }
  const hits = (candidate) => occupied.some((other) => {
    const blocker = normalizeRect(other)
    return blocker && rectsIntersect(candidate, blocker, gap)
  })

  const clamped = clampToViewport(proposed, viewport, 12)
  if (!hits(clamped)) return { rect: clamped, overlapsAvoided: true, source: 'clamped' }
  if (!hits(proposed)) return { rect: proposed, overlapsAvoided: true, source: 'unclamped-beside' }

  const pushed = pushOffOverlap(proposed, occupied, { gap, region: null })
  return {
    rect: pushed.rect,
    overlapsAvoided: !hits(pushed.rect),
    source: 'pushed',
  }
}

export function pushOffOverlap(rect, occupied = [], { gap = 16, region = null, maxIters = 80 } = {}) {
  let candidate = { ...rect }
  let moved = 0
  for (let i = 0; i < maxIters; i += 1) {
    const hit = occupied.find(other => rectsIntersect(candidate, other, gap))
    if (!hit) {
      return {
        rect: region ? clampToViewport(candidate, region, gap) : candidate,
        moved,
        overlapped: moved > 0,
      }
    }

    const right = hit.x + hit.w + gap
    const below = hit.y + hit.h + gap
    const dx = Math.abs(right - candidate.x)
    const dy = Math.abs(below - candidate.y)
    candidate = dx <= dy
      ? { ...candidate, x: right }
      : { ...candidate, y: below }
    moved += 1
    if (region) candidate = clampToViewport(candidate, region, gap)
  }
  return { rect: candidate, moved, overlapped: true, degraded: true }
}

export function findFreeRect(region, size, occupied = [], padding = 16, anchor = null) {
  const target = normalizeRect(region, { x: 0, y: 0, w: size.w + padding * 2, h: size.h + padding * 2 })
  const start = anchor
    ? { x: anchor.x - size.w / 2, y: anchor.y - size.h / 2, w: size.w, h: size.h }
    : { x: target.x + padding, y: target.y + padding, w: size.w, h: size.h }
  const first = clampToViewport(start, target, padding)
  if (!occupied.some(other => rectsIntersect(first, other, padding))) return first

  const stepX = size.w + padding
  const stepY = size.h + padding
  const cols = Math.max(1, Math.floor((target.w - padding * 2 + padding) / stepX))
  const rows = Math.max(1, Math.floor((target.h - padding * 2 + padding) / stepY))
  const candidates = []
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      candidates.push({
        x: target.x + padding + col * stepX,
        y: target.y + padding + row * stepY,
        w: size.w,
        h: size.h,
      })
    }
  }
  candidates.sort((a, b) => {
    const ca = rectCenter(a)
    const cb = rectCenter(b)
    const aa = anchor || rectCenter(target)
    return Math.hypot(ca.x - aa.x, ca.y - aa.y) - Math.hypot(cb.x - aa.x, cb.y - aa.y)
  })
  return candidates.find(candidate => !occupied.some(other => rectsIntersect(candidate, other, padding)))
    || pushOffOverlap(first, occupied, { gap: padding, region: target }).rect
}

export function packGrid(region, count, itemSize, gap = 24, layout = 'grid') {
  const target = normalizeRect(region, { x: 0, y: 0, w: 1000, h: 700 })
  const n = Math.max(0, Math.floor(Number(count) || 0))
  if (!n) return []

  let columns
  if (String(layout).startsWith('columns:')) columns = Math.max(1, Math.min(n, Number(String(layout).split(':')[1]) || 1))
  else if (layout === 'row') columns = n
  else if (layout === 'column') columns = 1
  else {
    const maxColumns = Math.max(1, Math.min(n, Math.floor((target.w + gap) / (itemSize.w + gap))))
    let best = null
    for (let candidate = 1; candidate <= maxColumns; candidate += 1) {
      const rows = Math.ceil(n / candidate)
      const totalW = candidate * itemSize.w + (candidate - 1) * gap
      const totalH = rows * itemSize.h + (rows - 1) * gap
      const overflow = Math.max(0, totalW - target.w) + Math.max(0, totalH - target.h)
      const balance = Math.abs(totalW / Math.max(1, totalH) - target.w / Math.max(1, target.h))
      const score = overflow * 1000 + balance
      if (!best || score < best.score) best = { columns: candidate, score }
    }
    columns = best?.columns || 1
  }
  columns = Math.max(1, Math.min(n, columns))
  const rows = Math.ceil(n / columns)
  const totalW = columns * itemSize.w + (columns - 1) * gap
  const totalH = rows * itemSize.h + (rows - 1) * gap
  const startX = target.x + Math.max(0, (target.w - totalW) / 2)
  const startY = target.y + Math.max(0, (target.h - totalH) / 2)

  return Array.from({ length: n }, (_, i) => {
    const col = i % columns
    const row = Math.floor(i / columns)
    return {
      x: Math.round(startX + col * (itemSize.w + gap)),
      y: Math.round(startY + row * (itemSize.h + gap)),
      w: itemSize.w,
      h: itemSize.h,
    }
  })
}

export function packingSize(count, itemSize, gap = 24, layout = 'grid', region = null) {
  const target = normalizeRect(region, { x: 0, y: 0, w: 1000, h: 700 })
  const n = Math.max(1, Math.floor(Number(count) || 1))
  let columns
  if (String(layout).startsWith('columns:')) columns = Math.max(1, Math.min(n, Number(String(layout).split(':')[1]) || 1))
  else if (layout === 'row') columns = n
  else if (layout === 'column') columns = 1
  else {
    const maxColumns = Math.max(1, Math.min(n, Math.floor((target.w + gap) / (itemSize.w + gap))))
    let best = null
    for (let candidate = 1; candidate <= maxColumns; candidate += 1) {
      const rows = Math.ceil(n / candidate)
      const totalW = candidate * itemSize.w + (candidate - 1) * gap
      const totalH = rows * itemSize.h + (rows - 1) * gap
      const overflow = Math.max(0, totalW - target.w) + Math.max(0, totalH - target.h)
      const balance = Math.abs(totalW / Math.max(1, totalH) - target.w / Math.max(1, target.h))
      const score = overflow * 1000 + balance
      if (!best || score < best.score) best = { columns: candidate, score }
    }
    columns = best?.columns || 1
  }
  const rows = Math.ceil(n / columns)
  return {
    columns,
    rows,
    w: columns * itemSize.w + (columns - 1) * gap,
    h: rows * itemSize.h + (rows - 1) * gap,
  }
}

function alignmentSnapOrigins(size, alignBounds, preferredSide, target) {
  const align = normalizeRect(alignBounds)
  if (!align || !size) return []
  const side = String(preferredSide || '').toLowerCase()
  const origins = []
  const pushIfInside = (x, y) => {
    if (
      x >= target.x + 16
      && y >= target.y + 16
      && x + size.w <= target.x + target.w - 16
      && y + size.h <= target.y + target.h - 16
    ) {
      origins.push({ x: Math.round(x), y: Math.round(y) })
    }
  }

  if (side === 'right' || side === 'left') {
    // Top / center / bottom align vertically with the composition edge.
    pushIfInside(side === 'right' ? align.x + align.w + 24 : align.x - size.w - 24, align.y)
    pushIfInside(
      side === 'right' ? align.x + align.w + 24 : align.x - size.w - 24,
      align.y + align.h / 2 - size.h / 2,
    )
    pushIfInside(
      side === 'right' ? align.x + align.w + 24 : align.x - size.w - 24,
      align.y + align.h - size.h,
    )
    // Also snap only the aligned axis across the free band so we can slide past blockers.
    for (let x = target.x + 16; x <= target.x + target.w - size.w - 16; x += Math.max(24, Math.min(size.w, 96))) {
      pushIfInside(x, align.y)
      pushIfInside(x, align.y + align.h / 2 - size.h / 2)
    }
  } else if (side === 'above' || side === 'top' || side === 'below' || side === 'bottom') {
    const y = (side === 'above' || side === 'top')
      ? align.y - size.h - 24
      : align.y + align.h + 24
    pushIfInside(align.x, y)
    pushIfInside(align.x + align.w / 2 - size.w / 2, y)
    pushIfInside(align.x + align.w - size.w, y)
    for (let x = target.x + 16; x <= target.x + target.w - size.w - 16; x += Math.max(24, Math.min(size.w, 96))) {
      pushIfInside(x, y)
    }
  } else {
    pushIfInside(align.x, align.y)
  }
  return origins
}

/** The most places the free-space search tries for one layout. A board about 23,000 px across with ordinary notes stays under it. */
export const MAX_SEARCH_PLACES = 60000

/**
 * How far apart the free-space search tries places. On an ordinary board this
 * is the size of an item, at most 96 px. On a very large board the step widens
 * so the search stays within MAX_SEARCH_PLACES: without that, a board 100,000 px
 * across took over twenty seconds, and a larger one ran out of memory.
 */
function searchStep(target, size, itemSize) {
  const base = Math.max(24, Math.min(itemSize.w, itemSize.h, 96))
  const spanX = target.w - size.w - 32
  const spanY = target.h - size.h - 32
  if (!(spanX > 0) || !(spanY > 0)) return base
  const places = (Math.floor(spanX / base) + 1) * (Math.floor(spanY / base) + 1)
  if (!(places > MAX_SEARCH_PLACES)) return base
  return Math.ceil(base * Math.sqrt(places / MAX_SEARCH_PLACES))
}

export function findBestPackingRegion(region, count, itemSize, gap = 24, occupied = [], {
  anchor = null,
  layout = 'auto',
  preferredSide = null,
  alignBounds = null,
} = {}) {
  const target = normalizeRect(region, { x: 0, y: 0, w: 1000, h: 700 })
  const maxColumns = Math.max(1, Math.min(Math.floor(Number(count) || 1), Math.floor((target.w + gap) / (itemSize.w + gap))))
  const gridLayouts = Array.from({ length: maxColumns }, (_, i) => `columns:${i + 1}`)
  const layouts = layout === 'auto' || layout === 'grid'
    ? ['row', ...gridLayouts, 'column']
    : [layout]
  // Only the best candidate is kept. Keeping them all cost over a gigabyte on a
  // board 100,000 px across. The first of equal scores wins, as a stable sort gave.
  let best = null
  const consider = (rect, candidateLayout) => {
    const score = scoreRect(rect, scoreOpts)
    if (!best || score < best.score) best = { rect, layout: candidateLayout, score }
  }
  const scoreOpts = {
    region: target,
    occupied,
    anchor,
    gap,
    preferredSide,
    alignBounds: alignBounds || null,
  }
  for (const candidateLayout of layouts) {
    const size = packingSize(count, itemSize, gap, candidateLayout, target)
    if (size.w > target.w || size.h > target.h) continue
    const step = searchStep(target, size, itemSize)
    for (let y = target.y + 16; y <= target.y + target.h - size.h - 16; y += step) {
      for (let x = target.x + 16; x <= target.x + target.w - size.w - 16; x += step) {
        consider({ x, y, w: size.w, h: size.h, layout: candidateLayout }, candidateLayout)
      }
    }
    // Explicit edge-aligned snaps so composition alignment is not limited by the
    // coarse search step (fit-and-finish for side-by-side note groups).
    for (const origin of alignmentSnapOrigins(size, alignBounds, preferredSide, target)) {
      consider({ x: origin.x, y: origin.y, w: size.w, h: size.h, layout: candidateLayout }, candidateLayout)
    }
  }
  if (!best) return { region: target, layout: layout === 'auto' ? 'grid' : layout, score: null }
  return {
    region: best.rect,
    layout: best.layout,
    score: best.score,
  }
}

export function relativeRect(anchorBounds, side, gap, size, index = 0, count = 1, axisGap = gap) {
  const anchor = normalizeRect(anchorBounds)
  if (!anchor) return { x: 0, y: 0, w: size.w, h: size.h }
  const normalizedSide = String(side || 'right').toLowerCase()
  const rowOffset = (index - (count - 1) / 2) * (size.h + axisGap)
  const colOffset = (index - (count - 1) / 2) * (size.w + axisGap)
  if (['left', 'west', 'w'].includes(normalizedSide)) {
    return { x: anchor.x - size.w - gap, y: anchor.y + anchor.h / 2 - size.h / 2 + rowOffset, w: size.w, h: size.h }
  }
  if (['top', 'above', 'north', 'n'].includes(normalizedSide)) {
    return { x: anchor.x + anchor.w / 2 - size.w / 2 + colOffset, y: anchor.y - size.h - gap, w: size.w, h: size.h }
  }
  if (['bottom', 'below', 'south', 's'].includes(normalizedSide)) {
    return { x: anchor.x + anchor.w / 2 - size.w / 2 + colOffset, y: anchor.y + anchor.h + gap, w: size.w, h: size.h }
  }
  if (normalizedSide === 'center' || normalizedSide === 'inside') {
    return { x: anchor.x + anchor.w / 2 - size.w / 2, y: anchor.y + anchor.h / 2 - size.h / 2, w: size.w, h: size.h }
  }
  return { x: anchor.x + anchor.w + gap, y: anchor.y + anchor.h / 2 - size.h / 2 + rowOffset, w: size.w, h: size.h }
}

export function alignedRelativeRect(anchorBounds, side, alignment, gap, size, index = 0, count = 1, axisGap = gap) {
  const anchor = normalizeRect(anchorBounds)
  if (!anchor) return { x: 0, y: 0, w: size.w, h: size.h }
  const normalizedSide = String(side || 'right').toLowerCase()
  const normalizedAlignment = String(alignment || 'top').toLowerCase()
  const rowOffset = (index - (count - 1) / 2) * (size.h + axisGap)
  const colOffset = (index - (count - 1) / 2) * (size.w + axisGap)
  const verticalY = normalizedAlignment === 'bottom'
    ? anchor.y + anchor.h - size.h
    : normalizedAlignment === 'center' || normalizedAlignment === 'middle'
      ? anchor.y + anchor.h / 2 - size.h / 2
      : anchor.y
  const horizontalX = normalizedAlignment === 'right'
    ? anchor.x + anchor.w - size.w
    : normalizedAlignment === 'center' || normalizedAlignment === 'middle'
      ? anchor.x + anchor.w / 2 - size.w / 2
      : anchor.x

  if (['left', 'west', 'w'].includes(normalizedSide)) {
    return { x: anchor.x - size.w - gap, y: verticalY + rowOffset, w: size.w, h: size.h }
  }
  if (['right', 'east', 'e'].includes(normalizedSide)) {
    return { x: anchor.x + anchor.w + gap, y: verticalY + rowOffset, w: size.w, h: size.h }
  }
  if (['top', 'above', 'north', 'n'].includes(normalizedSide)) {
    return { x: horizontalX + colOffset, y: anchor.y - size.h - gap, w: size.w, h: size.h }
  }
  if (['bottom', 'below', 'south', 's'].includes(normalizedSide)) {
    return { x: horizontalX + colOffset, y: anchor.y + anchor.h + gap, w: size.w, h: size.h }
  }
  return relativeRect(anchor, side, gap, size, index, count, axisGap)
}

export function unionRects(rects = []) {
  const valid = rects.map(rect => normalizeRect(rect)).filter(Boolean)
  if (!valid.length) return null
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const rect of valid) {
    minX = Math.min(minX, rect.x)
    minY = Math.min(minY, rect.y)
    maxX = Math.max(maxX, rect.x + rect.w)
    maxY = Math.max(maxY, rect.y + rect.h)
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY, width: maxX - minX, height: maxY - minY }
}

export function occupiedRects(storeState, excludeIds = []) {
  const exclude = new Set(excludeIds)
  return Object.values(storeState?.shapes || {})
    .filter(shape => shape && !exclude.has(shape.id) && Number.isFinite(shape.x) && Number.isFinite(shape.y))
    .map(shape => ({
      id: shape.id,
      x: shape.x,
      y: shape.y,
      w: shape.w ?? shape.width ?? 0,
      h: shape.h ?? shape.height ?? 0,
    }))
    .filter(rect => rect.w > 0 && rect.h > 0)
}
