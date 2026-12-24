/**
 * compileLayoutTemplate — deterministic template → canvas create-ops.
 *
 * The model picks a template and maps content to semantic slots. This compiler
 * owns CSS-like grid math, surfaces, motifs, fit policies, and native artifact
 * emission.
 */

import { randomUUID } from 'crypto'
import {
  FIT_POLICIES,
  MOTIFS,
  PALETTE,
  SURFACES,
  TYPOGRAPHY,
} from './editorialTokens.js'
import { fitTextContent } from './contentFit.js'

function normalizeBox(value, fallback = 0) {
  if (typeof value === 'number') return { top: value, right: value, bottom: value, left: value }
  if (!value || typeof value !== 'object') return normalizeBox(fallback)
  const x = value.x ?? value.inline ?? fallback
  const y = value.y ?? value.block ?? fallback
  return {
    top: value.top ?? y,
    right: value.right ?? x,
    bottom: value.bottom ?? y,
    left: value.left ?? x,
  }
}

function resolveGridSpec(input) {
  const template = input?.frame ? input : { frame: input }
  const frame = template.frame || {}
  const legacyColumns = Number.isFinite(frame.columns) ? Array.from({ length: frame.columns }, () => '1fr') : ['1fr']
  const legacyRows = Number.isFinite(frame.rows) ? Array.from({ length: frame.rows }, () => '1fr') : ['1fr']
  const padding = normalizeBox(frame.padding ?? frame.margin ?? 0)
  const gap = template.grid?.gap ?? frame.gutter ?? 0
  const columns = template.grid?.columns || legacyColumns
  const rows = template.grid?.rows || legacyRows
  return { frame, padding, gap, columns, rows }
}

function resolveTracks(tracks, available) {
  const normalized = tracks.map(track => {
    if (typeof track === 'number') return { type: 'fixed', value: track }
    const text = String(track || '').trim()
    if (text.endsWith('fr')) {
      const n = Number(text.slice(0, -2))
      return { type: 'fr', value: Number.isFinite(n) && n > 0 ? n : 1 }
    }
    const px = Number(text.replace(/px$/, ''))
    return Number.isFinite(px) ? { type: 'fixed', value: px } : { type: 'fr', value: 1 }
  })
  const fixed = normalized.filter(t => t.type === 'fixed').reduce((sum, t) => sum + t.value, 0)
  const fr = normalized.filter(t => t.type === 'fr').reduce((sum, t) => sum + t.value, 0)
  const remaining = Math.max(0, available - fixed)
  return normalized.map(track => track.type === 'fixed' ? track.value : remaining * (track.value / (fr || 1)))
}

export function cellMetrics(frameOrTemplate) {
  const { frame, padding, gap, columns, rows } = resolveGridSpec(frameOrTemplate)
  const contentW = frame.w - padding.left - padding.right - (columns.length - 1) * gap
  const contentH = frame.h - padding.top - padding.bottom - (rows.length - 1) * gap
  const columnWidths = resolveTracks(columns, contentW)
  const rowHeights = resolveTracks(rows, contentH)
  return {
    cellW: columnWidths[0] || 0,
    cellH: rowHeights[0] || 0,
    columnWidths,
    rowHeights,
    gap,
    padding,
  }
}

function sum(values) {
  return values.reduce((total, value) => total + value, 0)
}

/** Pixel rect for a slot's grid cell span, relative to the page origin. */
export function slotRect(frameOrTemplate, slot, origin = { x: 0, y: 0 }) {
  const { _frame, padding } = resolveGridSpec(frameOrTemplate)
  const { columnWidths, rowHeights, gap } = cellMetrics(frameOrTemplate)
  const [startCol, endCol] = slot.col
  const [startRow, endRow] = slot.row
  const beforeCols = columnWidths.slice(0, startCol - 1)
  const beforeRows = rowHeights.slice(0, startRow - 1)
  const spanCols = columnWidths.slice(startCol - 1, endCol)
  const spanRows = rowHeights.slice(startRow - 1, endRow)
  return {
    x: Math.round(origin.x + padding.left + sum(beforeCols) + Math.max(0, startCol - 1) * gap),
    y: Math.round(origin.y + padding.top + sum(beforeRows) + Math.max(0, startRow - 1) * gap),
    w: Math.round(sum(spanCols) + Math.max(0, endCol - startCol) * gap),
    h: Math.round(sum(spanRows) + Math.max(0, endRow - startRow) * gap),
  }
}

function insetRect(rect, paddingValue = 0) {
  const pad = normalizeBox(paddingValue)
  return {
    x: Math.round(rect.x + pad.left),
    y: Math.round(rect.y + pad.top),
    w: Math.max(1, Math.round(rect.w - pad.left - pad.right)),
    h: Math.max(1, Math.round(rect.h - pad.top - pad.bottom)),
  }
}

function isWithinGrid(template, item) {
  const { columns, rows } = resolveGridSpec(template)
  const [startCol, endCol] = item.col
  const [startRow, endRow] = item.row
  return (
    startCol >= 1 && endCol <= columns.length && startCol <= endCol &&
    startRow >= 1 && endRow <= rows.length && startRow <= endRow
  )
}

function createOp(type, config, templateId, role, slotId) {
  return {
    opId: randomUUID(),
    actionType: 'create',
    params: {
      type,
      config: {
        ...config,
        meta: { ...(config.meta || {}), source: `layout:${templateId}`, role, slotId },
      },
    },
  }
}

function primitiveConfig({ id, frameId, rect, geo = 'rectangle', fill, stroke, strokeWidth, borderRadius = 0, label, labelFontSize, opacity }) {
  return {
    id,
    parentId: frameId,
    x: rect.x,
    y: rect.y,
    w: rect.w,
    h: rect.h,
    geo,
    fill,
    stroke,
    strokeWidth,
    borderRadius,
    ...(label ? { label } : {}),
    ...(labelFontSize ? { labelFontSize } : {}),
    ...(opacity != null ? { opacity } : {}),
  }
}

function hasContent(value) {
  if (typeof value === 'string') return value.trim().length > 0
  if (value && typeof value === 'object') {
    return Boolean(value.src || value.content || value.text || value.title)
  }
  return false
}

function contentConditionMet(item, content) {
  if (item.requiresContentKey && !hasContent(content[item.requiresContentKey])) return false
  if (Array.isArray(item.requiresAnyContentKey) && item.requiresAnyContentKey.length > 0) {
    return item.requiresAnyContentKey.some(key => hasContent(content[key]))
  }
  return true
}

function cloneTemplate(template) {
  return JSON.parse(JSON.stringify(template))
}

function patchById(items, id, patch) {
  const item = items.find(entry => entry.id === id)
  if (item) Object.assign(item, patch)
}

function insightCount(content) {
  return ['insight1', 'insight2', 'insight3', 'insight4']
    .filter(key => hasContent(content[key]))
    .length
}

function applyBriefingPosterVariant(template, content) {
  const next = cloneTemplate(template)
  const count = insightCount(content)
  const variantId = count <= 2 ? 'two-insight' : count === 3 ? 'three-insight' : 'four-insight'
  next.variantId = variantId

  if (variantId === 'two-insight') {
    patchById(next.surfaces, 'insight-1-card', { col: [2, 2], row: [2, 3] })
    patchById(next.surfaces, 'insight-2-card', { col: [3, 3], row: [2, 3] })
    patchById(next.slots, 'insight-1', { col: [2, 2], row: [2, 3], typography: 'insightLarge' })
    patchById(next.slots, 'insight-2', { col: [3, 3], row: [2, 3], typography: 'insightLarge' })
  }

  if (variantId === 'three-insight') {
    patchById(next.surfaces, 'insight-1-card', { col: [2, 3], row: [2, 2] })
    patchById(next.surfaces, 'insight-2-card', { col: [2, 2], row: [3, 3] })
    patchById(next.surfaces, 'insight-3-card', { col: [3, 3], row: [3, 3] })
    patchById(next.slots, 'insight-1', { col: [2, 3], row: [2, 2] })
    patchById(next.slots, 'insight-2', { col: [2, 2], row: [3, 3] })
    patchById(next.slots, 'insight-3', { col: [3, 3], row: [3, 3] })
  }

  return next
}

function resolveAdaptiveTemplate(template, content) {
  if (template.id === 'briefing-poster') return applyBriefingPosterVariant(template, content)
  return { ...template, variantId: template.variantId || 'default' }
}

function buildSurfaceOps({ template, content, frameId, idPrefix, origin, warnings }) {
  const ops = []
  const surfaceRects = new Map()
  for (const surface of template.surfaces || []) {
    if (!contentConditionMet(surface, content)) continue
    if (!isWithinGrid(template, surface)) {
      warnings.push(`Surface "${surface.id}" spans outside the grid; skipped.`)
      continue
    }
    const rect = slotRect(template, surface, origin)
    const style = { ...(SURFACES[surface.surface] || SURFACES.card), ...(surface.style || {}) }
    const shapeId = `${idPrefix}-surface-${surface.id}`
    surfaceRects.set(surface.id, rect)
    ops.push(createOp('primitive', primitiveConfig({
      id: shapeId,
      frameId,
      rect,
      geo: 'rectangle',
      fill: style.fill,
      stroke: style.stroke,
      strokeWidth: style.strokeWidth,
      borderRadius: style.borderRadius,
      opacity: style.opacity,
    }), template.id, 'surface', surface.id))
  }
  return { ops, surfaceRects }
}

function fitContent({ raw, rect, typography, policy, densityGoal, warnings, slotId }) {
  const result = fitTextContent({
    raw,
    rect,
    typography,
    densityGoal,
    policy: policy || FIT_POLICIES.clamp,
  })
  if (result.warning) warnings.push(`Slot "${slotId}" ${result.warning}.`)
  return result
}

function valueContent(value) {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object') return value.content ?? value.text ?? ''
  return ''
}

function recommendationForSlot(slot, fit) {
  if (!fit) return null
  const recommendations = Array.isArray(fit.recommendations) ? fit.recommendations : [fit.recommendation].filter(Boolean)
  const actionable = recommendations.filter(item => item && item !== 'keep')
  const label = fit.before?.label || fit.label
  if (!actionable.length && label === 'ideal') return null
  if (label === 'sparse' && ['kicker', 'subtitle', 'title', 'footer'].includes(slot.role)) return null

  const reason = fit.applied === 'clamp'
    ? 'overflow-clamped'
    : label

  return {
    slotId: slot.id,
    role: slot.role,
    reason,
    label,
    fitRatio: fit.before?.fitRatio ?? fit.fitRatio,
    applied: fit.applied || null,
    recommendations: actionable.length ? actionable : recommendations,
    message: `Slot "${slot.id}" is ${reason}; recommended action: ${(actionable[0] || recommendations[0] || 'keep')}.`,
  }
}

/** Config for an image slot. Returns null when there is no image source. */
function imageSlotConfig(base, value) {
  const src = typeof value === 'string' ? value : value?.src
  if (!src) return null
  return { type: 'image', config: { ...base, src, fit: value?.fit || 'cover' } }
}

/** Config for a document slot, with its text fitted to the slot. Returns null when there is no text. */
function documentSlotConfig({ slot, value, base, contentRect, typography, warnings }) {
  const title = typeof value === 'object' && value ? value.title || '' : ''
  const raw = valueContent(value)
  if (!raw) return null
  const fit = fitContent({ raw, rect: contentRect, typography, policy: slot.fitPolicy, warnings, slotId: slot.id, densityGoal: slot.densityGoal })
  return {
    type: 'document',
    config: {
      ...base,
      title,
      content: fit.content,
      background: value?.background || PALETTE.transparent,
      meta: { fit: fit.analysis },
    },
  }
}

/** Config for a note or card slot. Returns null when there is no text. */
function noteSlotConfig({ slot, value, base, typography }) {
  const text = valueContent(value)
  if (!text) return null
  const config = { ...base, text, ...typography }
  if (slot.shape === 'card') config.variant = 'card'
  if (value?.color) config.color = value.color
  return { type: slot.shape === 'card' ? 'note' : 'note', config }
}

/** Config for a plain text slot, with its text fitted to the slot. Returns null when there is no text. */
function textSlotConfig({ slot, value, base, contentRect, typography, warnings }) {
  const raw = valueContent(value)
  if (!raw) return null
  const fit = fitContent({ raw, rect: contentRect, typography, policy: slot.fitPolicy, warnings, slotId: slot.id, densityGoal: slot.densityGoal })
  return { type: 'text', config: { ...base, content: fit.content, fixedHeight: true, ...typography, meta: { fit: fit.analysis } } }
}

/** Build the shape config for a single slot. Returns null when content is missing. */
function buildSlotConfig({ slot, rect, value, frameId, warnings }) {
  const contentRect = insetRect(rect, slot.padding ?? 0)
  const typography = TYPOGRAPHY[slot.typography || slot.emphasis] || TYPOGRAPHY.body
  const base = { parentId: frameId, x: contentRect.x, y: contentRect.y, w: contentRect.w, h: contentRect.h }

  if (slot.shape === 'image') return imageSlotConfig(base, value)
  if (slot.shape === 'document') return documentSlotConfig({ slot, value, base, contentRect, typography, warnings })
  if (slot.shape === 'note' || slot.shape === 'card') return noteSlotConfig({ slot, value, base, typography })
  return textSlotConfig({ slot, value, base, contentRect, typography, warnings })
}

function motifRect(anchorRect, motif) {
  if (motif.type === 'badge') {
    const token = motif.variant === 'dark' ? MOTIFS.darkNumberedBadge : MOTIFS.numberedBadge
    const size = motif.size || token.size
    const inset = motif.inset ?? 12
    return {
      x: Math.round(anchorRect.x + anchorRect.w - size - inset),
      y: Math.round(anchorRect.y + inset),
      w: size,
      h: size,
    }
  }
  if (motif.type === 'rule') {
    const token = motif.variant === 'strong' ? MOTIFS.strongFooterRule : MOTIFS.footerRule
    return {
      x: Math.round(anchorRect.x),
      y: Math.round(anchorRect.y + (motif.offsetY || 0)),
      w: Math.round(anchorRect.w),
      h: token.h,
    }
  }
  if (motif.type === 'overlayText' || motif.type === 'overlayPanel') {
    const maxWidth = motif.maxWidth || Math.round(anchorRect.w * 0.5)
    const h = motif.h || 164
    return {
      x: Math.round(anchorRect.x + anchorRect.w - maxWidth - 20),
      y: Math.round(anchorRect.y + anchorRect.h - h - 24),
      w: maxWidth,
      h,
    }
  }
  return anchorRect
}

function buildMotifOps({ template, content, frameId, idPrefix, surfaceRects }) {
  const ops = []
  for (const motif of template.motifs || []) {
    if (!contentConditionMet(motif, content)) continue
    const anchorRect = surfaceRects.get(motif.anchor)
    if (!anchorRect) continue
    const rect = motifRect(anchorRect, motif)
    if (motif.type === 'badge') {
      const token = motif.variant === 'dark' ? MOTIFS.darkNumberedBadge : MOTIFS.numberedBadge
      ops.push(createOp('primitive', primitiveConfig({
        id: `${idPrefix}-motif-${motif.id}`,
        frameId,
        rect,
        geo: 'ellipse',
        fill: motif.fill || token.fill,
        stroke: motif.stroke || token.stroke,
        strokeWidth: motif.strokeWidth || 0,
        label: motif.text,
        labelFontSize: motif.labelFontSize || token.labelFontSize,
      }), template.id, 'motif', motif.id))
      continue
    }
    if (motif.type === 'rule') {
      const token = motif.variant === 'strong' ? MOTIFS.strongFooterRule : MOTIFS.footerRule
      ops.push(createOp('primitive', primitiveConfig({
        id: `${idPrefix}-motif-${motif.id}`,
        frameId,
        rect,
        geo: 'rectangle',
        fill: motif.fill || token.fill,
        stroke: 'none',
        strokeWidth: 0,
      }), template.id, 'motif', motif.id))
      continue
    }
    if (motif.type === 'overlayPanel') {
      const raw = valueContent(content[motif.contentKey])
      if (!raw && motif.optional) continue
      if (!raw) continue
      ops.push(createOp('primitive', primitiveConfig({
        id: `${idPrefix}-motif-${motif.id}`,
        frameId,
        rect,
        geo: 'rectangle',
        fill: motif.fill || PALETTE.charcoal,
        stroke: 'none',
        strokeWidth: 0,
        borderRadius: motif.borderRadius || 0,
        opacity: motif.opacity ?? 0.74,
      }), template.id, 'motif', motif.id))
      continue
    }
    if (motif.type === 'overlayText') {
      const raw = valueContent(content[motif.contentKey])
      if (!raw && motif.optional) continue
      if (!raw) continue
      ops.push(createOp('text', {
        id: `${idPrefix}-motif-${motif.id}`,
        parentId: frameId,
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        content: raw,
        ...TYPOGRAPHY.overlay,
      }, template.id, 'motif', motif.id))
    }
  }
  return ops
}

/**
 * Compile a template + content into create-ops.
 *
 * @returns {{ frameId: string, ops: Array, slots: Array, warnings: string[] }}
 */
export function compileLayoutTemplate({
  template,
  content = {},
  origin = { x: 120, y: 120 },
  title,
  idPrefix = `layout-${Date.now().toString(36)}`,
}) {
  if (!template?.frame || !Array.isArray(template.slots)) {
    throw new Error('compileLayoutTemplate: invalid template (missing frame or slots)')
  }

  const resolvedTemplate = resolveAdaptiveTemplate(template, content)
  const { frame, id: templateId, variantId } = resolvedTemplate
  const frameId = `${idPrefix}-frame`
  const warnings = []
  const recommendations = []
  const placedSlots = []

  const frameSurface = SURFACES.frame
  const ops = [
    createOp('frame', {
      id: frameId,
      x: origin.x,
      y: origin.y,
      w: frame.w,
      h: frame.h,
      label: title || content.title || frame.label || 'Untitled',
      background: frame.background || frameSurface.fill,
      meta: { variantId },
    }, templateId, 'frame', 'frame'),
  ]

  const templateAtOrigin = { ...resolvedTemplate, frame: { ...frame, x: origin.x, y: origin.y } }
  const { ops: surfaceOps, surfaceRects } = buildSurfaceOps({
    template: templateAtOrigin,
    content,
    frameId,
    idPrefix,
    origin,
    warnings,
  })
  ops.push(...surfaceOps)

  for (const slot of resolvedTemplate.slots) {
    if (!isWithinGrid(resolvedTemplate, slot)) {
      const { columns, rows } = resolveGridSpec(resolvedTemplate)
      warnings.push(`Slot "${slot.id}" spans outside the ${columns.length}×${rows.length} grid; skipped.`)
      continue
    }

    const value = content[slot.contentKey]
    const rect = slotRect(resolvedTemplate, slot, origin)
    const built = buildSlotConfig({ slot, rect, value, frameId, warnings })

    if (!built) {
      if (!slot.optional) {
        warnings.push(`Required slot "${slot.id}" (${slot.role}) had no content for key "${slot.contentKey}".`)
      }
      continue
    }

    const shapeId = `${idPrefix}-${slot.id}`
    ops.push(createOp(built.type, { id: shapeId, ...built.config }, templateId, slot.role, slot.id))
    const recommendation = recommendationForSlot(slot, built.config.meta?.fit)
    if (recommendation) recommendations.push(recommendation)
    placedSlots.push({ id: slot.id, role: slot.role, shapeId, rect })
  }

  ops.push(...buildMotifOps({ template: resolvedTemplate, content, frameId, idPrefix, surfaceRects }))

  return { frameId, ops, slots: placedSlots, warnings, recommendations, variantId }
}
