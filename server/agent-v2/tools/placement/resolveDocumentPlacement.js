/**
 * Occupancy-aware placement for research / document shapes.
 *
 * Shared by sync `search_and_create_document` and background research jobs so
 * papers land near focus/content instead of (100,100) or viewport-centered A4
 * that covers photos and notes.
 */

import {
  findFreeRect,
  normalizeRect,
  occupiedRects,
  rectCenter,
  rectsIntersect,
  unionRects,
} from './geometry.js'
import { findLandingSpot } from './findLandingSpot.js'
import { anchorPoint, getGap } from './common.js'

/**
 * Snapshot placement fields that survive a durable job round-trip.
 * Occupied rects are frozen at enqueue so synthesis can avoid covering the
 * board the user had when they asked for the report.
 */
export function snapshotDocumentPlacementContext(ctx = {}) {
  const occupied = Array.isArray(ctx.occupied)
    ? ctx.occupied
    : occupiedRects(ctx.getStoreState?.())
  return {
    viewportCenter: ctx.viewportCenter || null,
    viewport: normalizeRect(ctx.viewport) || null,
    focusRegion: normalizeRect(ctx.focusRegion) || null,
    contentBounds: normalizeRect(ctx.contentBounds) || null,
    cursorPage: ctx.cursorPage || null,
    lastClickPage: ctx.lastClickPage || null,
    occupied: occupied
      .map((rect) => normalizeRect(rect))
      .filter(Boolean)
      .map(({ x, y, w, h }) => ({ x, y, w, h })),
  }
}

/**
 * Expand around content / viewport so a tall document can sit beside or just
 * below the cluster instead of being forced into a tight focus box.
 */
export function buildDocumentSearchRegion(ctx = {}, size = { w: 560, h: 720 }, gap = 48) {
  const parts = [
    normalizeRect(ctx.viewport),
    normalizeRect(ctx.contentBounds),
    normalizeRect(ctx.focusRegion),
    ...(Array.isArray(ctx.occupied) ? ctx.occupied.map((r) => normalizeRect(r)).filter(Boolean) : []),
  ].filter(Boolean)

  if (!parts.length && ctx.viewportCenter) {
    parts.push({
      x: ctx.viewportCenter.x - 500,
      y: ctx.viewportCenter.y - 350,
      w: 1000,
      h: 700,
    })
  }

  const core = unionRects(parts) || { x: 0, y: 0, w: 1200, h: 800 }
  const padLeft = 480
  const padTop = 480
  const padRight = Math.max(2000, size.w * 2 + gap * 8)
  const padBottom = Math.max(1400, size.h * 2 + gap * 8)
  return {
    x: Math.round(core.x - padLeft),
    y: Math.round(core.y - padTop),
    w: Math.round(core.w + padLeft + padRight),
    h: Math.round(core.h + padTop + padBottom),
  }
}

function isFreeOf(rect, occupied, gap) {
  return !occupied.some((other) => rectsIntersect(rect, other, gap))
}

function stepSidePastBlockers(start, side, occupied, gap) {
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

function edgeFlushCandidates(bounds, size, anchorPt, occupied, gap) {
  if (!bounds) return []
  const cx = Math.round(anchorPt.x - size.w / 2)
  const cy = Math.round(anchorPt.y - size.h / 2)
  const starts = [
    { side: 'right', x: Math.round(bounds.x + bounds.w + gap), y: cy },
    { side: 'below', x: cx, y: Math.round(bounds.y + bounds.h + gap) },
    { side: 'left', x: Math.round(bounds.x - size.w - gap), y: cy },
    { side: 'above', x: cx, y: Math.round(bounds.y - size.h - gap) },
  ]
  return starts
    .map(({ side, x, y }) => stepSidePastBlockers({ x, y, w: size.w, h: size.h }, side, occupied, gap))
    .filter((cand) => cand && isFreeOf(cand, occupied, gap))
}

/**
 * Pick the collision-free spot nearest `anchorPt` across the coarse grid search,
 * `findLandingSpot`, and flush edges around the occupied cluster so a crowded
 * board never skips an adjacent open band.
 */
function findNearestFreeDocumentRect(region, size, occupied, gap, anchorPt, ctx) {
  const fallback = findFreeRect(region, size, occupied, gap, anchorPt)
  if (!occupied.length) return fallback
  const candidates = []
  if (isFreeOf(fallback, occupied, gap)) candidates.push(fallback)
  const landing = findLandingSpot({
    size,
    occupied,
    anchor: normalizeRect(ctx.focusRegion) || null,
    viewport: normalizeRect(ctx.viewport) || null,
    gap,
  })
  const landingRect = { x: landing.x, y: landing.y, w: size.w, h: size.h }
  if (isFreeOf(landingRect, occupied, gap)) candidates.push(landingRect)
  const view = normalizeRect(ctx.viewport)
  const visible = view ? occupied.filter((r) => rectsIntersect(r, view, 0)) : []
  const allBounds = unionRects(occupied)
  const focusBounds = visible.length ? unionRects(visible) : allBounds
  candidates.push(...edgeFlushCandidates(focusBounds, size, anchorPt, occupied, gap))
  if (allBounds && allBounds !== focusBounds) {
    candidates.push(...edgeFlushCandidates(allBounds, size, anchorPt, occupied, gap))
  }
  if (!candidates.length) return fallback
  return candidates.reduce((best, cand) => {
    const c = rectCenter(cand)
    const b = rectCenter(best)
    return Math.hypot(c.x - anchorPt.x, c.y - anchorPt.y) < Math.hypot(b.x - anchorPt.x, b.y - anchorPt.y) ? cand : best
  })
}

function readOccupiedRects(ctx, options) {
  const raw = Array.isArray(options.occupied)
    ? options.occupied
    : Array.isArray(ctx.occupied)
      ? ctx.occupied
      : occupiedRects(ctx.getStoreState?.())
  return raw.map((rect) => normalizeRect(rect)).filter(Boolean)
}

function placeWithJobSlot(region, size, occupied, gap, anchorPt, ctx, jobSlot) {
  if (jobSlot <= 0) return findNearestFreeDocumentRect(region, size, occupied, gap, anchorPt, ctx)
  const base = findNearestFreeDocumentRect(region, size, occupied, gap, anchorPt, ctx)
  const workingOccupied = [...occupied]
  for (let i = 0; i < jobSlot; i += 1) {
    workingOccupied.push({ x: base.x, y: base.y + i * (size.h + gap), w: size.w, h: size.h })
  }
  const cascaded = { x: base.x, y: base.y + jobSlot * (size.h + gap), w: size.w, h: size.h }
  if (isFreeOf(cascaded, workingOccupied, gap)) return cascaded
  return findNearestFreeDocumentRect(region, size, workingOccupied, gap, anchorPt, ctx)
}

/**
 * @param {object} ctx — live tool ctx or a placementContext snapshot
 * @param {{ w: number, h: number }} size
 * @param {{
 *   x?: number,
 *   y?: number,
 *   gap?: number,
 *   occupied?: Array<{x:number,y:number,w:number,h:number}>,
 *   jobSlot?: number,
 * }} [options]
 */
export function resolveDocumentPlacement(ctx = {}, size = { w: 560, h: 720 }, options = {}) {
  const w = Math.max(120, Math.round(Number(size.w) || 560))
  const h = Math.max(120, Math.round(Number(size.h) || 720))
  const gap = getGap('document', options.gap)
  const occupied = readOccupiedRects(ctx, options)

  const view = normalizeRect(ctx.viewport)
  const effectiveCtx = view && !ctx.viewportCenter
    ? { ...ctx, viewportCenter: rectCenter(view) }
    : ctx
  const hasExplicitXY = Number.isFinite(options.x) && Number.isFinite(options.y)
  const anchor = hasExplicitXY
    ? { point: { x: options.x + w / 2, y: options.y + h / 2 }, source: 'explicit' }
    : anchorPoint(effectiveCtx)

  const region = buildDocumentSearchRegion({ ...effectiveCtx, occupied }, { w, h }, gap)
  const preferred = hasExplicitXY ? { x: Math.round(options.x), y: Math.round(options.y), w, h } : null

  if (preferred && isFreeOf(preferred, occupied, gap)) {
    return { x: preferred.x, y: preferred.y, w, h, source: 'explicit', overlapsAvoided: false }
  }

  // Concurrent jobs that snapshotted the same board: cascade later slots below
  // the first free cell with a document-sized gap instead of ±1283px row jumps.
  const jobSlot = Math.max(0, Math.min(8, Math.floor(Number(options.jobSlot) || 0)))
  const rect = placeWithJobSlot(region, { w, h }, occupied, gap, anchor.point, effectiveCtx, jobSlot)
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    w,
    h,
    source: hasExplicitXY ? 'explicit-adjusted' : anchor.source,
    overlapsAvoided: true,
  }
}

/**
 * Deterministic 0–1 slot from a job id for soft concurrency staggering on an
 * empty board without multi-thousand-pixel vertical jumps.
 */
export function researchJobPlacementSlot(jobId = '') {
  if (!jobId) return 0
  return parseInt(String(jobId).replace(/\D/g, '').slice(-4) || '0', 10) % 2
}
