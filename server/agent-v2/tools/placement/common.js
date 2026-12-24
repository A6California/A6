import { DEFAULT_GAP, normalizeRect } from './geometry.js'

export function getGap(type = 'note', gap = null) {
  return Number.isFinite(gap) ? gap : DEFAULT_GAP[type] ?? 24
}

export function anchorPoint(ctx) {
  const maxAgeMs = 10_000
  if (ctx.cursorPage && (ctx.cursorPage.tAgeMs == null || ctx.cursorPage.tAgeMs <= maxAgeMs)) {
    return { point: ctx.cursorPage, source: 'cursorPage' }
  }
  if (ctx.lastClickPage && (ctx.lastClickPage.tAgeMs == null || ctx.lastClickPage.tAgeMs <= maxAgeMs * 6)) {
    return { point: ctx.lastClickPage, source: 'lastClickPage' }
  }
  const focus = normalizeRect(ctx.focusRegion)
  if (focus) return { point: { x: focus.x + focus.w / 2, y: focus.y + focus.h / 2 }, source: 'focusRegion' }
  if (ctx.viewportCenter) return { point: ctx.viewportCenter, source: 'viewportCenter' }
  return { point: { x: 100, y: 100 }, source: 'fallback' }
}
