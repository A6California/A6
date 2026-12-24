import { randomUUID } from 'node:crypto'
import { normalizeSpecimen } from '../vault/editions.js'

/**
 * Lossless specimen capture, cloning, and canvas stamp ops for Editions.
 *
 * The canvas is the specification: capturing an example copies every shape's
 * geometry, visual props, parent/child hierarchy, and internal connector
 * bindings verbatim (normalized to `(0, 0)`). Stamping an edition starts by
 * cloning the specimen first and only patching dynamic slots (`rewrite`,
 * `date`, `image`), so look and layout cannot drift.
 */

const HOST_TYPES = new Set(['frame', 'group'])
const DATE_ONLY_RE = /^(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s*)?(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}(?:,?\s+\d{4})?|\d{4}-\d{2}-\d{2}|\{\{date\}\})$/i

const PROP_ALLOWLIST = Object.freeze({
  document: ['title', 'content', 'background', 'shadow'],
  'text-document': ['title', 'content', 'background', 'shadow'],
  note: ['content', 'htmlContent', 'color', 'variant', 'shadow', 'fontSize', 'fontFamily', 'textAlign', 'verticalAlign'],
  text: ['content', 'htmlContent', 'color', 'fontSize', 'fontFamily', 'fontWeight', 'fontStyle', 'lineHeight', 'textAlign', 'letterSpacing', 'textTransform', 'fixedHeight'],
  frame: ['label', 'name', 'colorTint', 'background', 'stroke', 'strokeWidth', 'borderRadius', 'layout'],
  group: ['label', 'name'],
  image: ['src', 'alt', 'fit', 'matteFrame', 'hairlineBorder'],
  primitive: ['geo', 'fill', 'stroke', 'strokeWidth', 'borderRadius', 'opacity', 'dash', 'label', 'labelFontSize', 'labelFontFamily', 'labelFontWeight', 'labelColor', 'icon', 'taper', 'labelIcon', 'sketch'],
  arrow: ['startX', 'startY', 'endX', 'endY', 'color', 'strokeWidth', 'dash', 'arrowheadStart', 'arrowheadEnd', 'routing', 'elbowAxis', 'bend', 'label', 'labelFontSize', 'labelFontFamily', 'labelColor', 'labelBackground', 'sketch'],
  computed: ['renderer', 'source'],
})

const COLOR_NAMES = [
  ['#fbf1ee', 'blush'],
  ['#f8ecec', 'blush'],
  ['#fce7f3', 'blush'],
  ['#fdf2f8', 'blush'],
  ['#fbf8f4', 'warm paper'],
  ['#fafaf5', 'warm paper'],
  ['#f5f3f1', 'linen'],
  ['#f6f2ea', 'warm sand'],
  ['#eef4ef', 'sage'],
  ['#fef9c3', 'butter'],
  ['#ffffff', 'white'],
]

function normalizeShapeType(type) {
  if (type === 'text-document') return 'document'
  return String(type || 'note')
}

export function stripHtml(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h[1-6]|li|div|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function extractHtmlHeadings(html) {
  const headings = []
  const re = /<(h[1-6])[^>]*>([\s\S]*?)<\/\1>/gi
  for (const match of String(html || '').matchAll(re)) {
    const text = stripHtml(match[2]).trim()
    if (text) headings.push({ level: Number(match[1][1]), text })
  }
  return headings
}

function shapeText(shape) {
  const props = shape?.props || {}
  if (shape?.type === 'document' || shape?.type === 'text-document') {
    return stripHtml(props.content || '')
  }
  return String(props.content || props.text || stripHtml(props.htmlContent || '') || '').trim()
}

function shapeSize(shape) {
  const w = Number(shape?.w ?? shape?.props?.w ?? 200)
  const h = Number(shape?.h ?? shape?.props?.h ?? 100)
  return {
    w: Number.isFinite(w) && w > 0 ? Math.round(w) : 200,
    h: Number.isFinite(h) && h > 0 ? Math.round(h) : 100,
  }
}

function pickProps(type, rawProps = {}, shape = {}) {
  const keys = PROP_ALLOWLIST[type] || PROP_ALLOWLIST[shape.type] || []
  const picked = {}
  for (const key of keys) {
    if (rawProps[key] !== undefined) picked[key] = rawProps[key]
  }
  if (rawProps.layoutItem && typeof rawProps.layoutItem === 'object') {
    picked.layoutItem = { ...rawProps.layoutItem }
  }
  if (type === 'frame' && !picked.label && picked.name) picked.label = picked.name
  delete picked.name
  return picked
}

function inferSlotRole(type, shape, explicitRole) {
  if (explicitRole) return explicitRole
  if (type === 'frame' || type === 'group' || type === 'arrow' || type === 'primitive' || type === 'computed') {
    return 'keep'
  }
  if (type === 'image') return 'keep'
  const text = shapeText(shape)
  if (!text) return 'keep'
  if (type === 'text' && text.length <= 40 && DATE_ONLY_RE.test(text)) return 'date'
  return 'rewrite'
}

function buildChildrenIndex(shapes) {
  const byParent = new Map()
  for (const shape of shapes) {
    if (!shape.parentId) continue
    const list = byParent.get(shape.parentId) || []
    list.push(shape.id)
    byParent.set(shape.parentId, list)
  }
  return byParent
}

function expandDescendants(included, byParent) {
  const queue = [...included]
  while (queue.length) {
    const id = queue.shift()
    for (const childId of byParent.get(id) || []) {
      if (included.has(childId)) continue
      included.add(childId)
      queue.push(childId)
    }
  }
}

function includeBoundArrows(all, included) {
  for (const shape of all) {
    if (shape.type !== 'arrow' || included.has(shape.id)) continue
    const start = shape.props?.startBinding?.shapeId
    const end = shape.props?.endBinding?.shapeId
    if (start && end && included.has(start) && included.has(end)) included.add(shape.id)
  }
}

/** Collect root shapes, frame/group descendants, and connectors bound inside the cluster. */
function collectClusterShapes(shapesMap, targetIds) {
  const byId = shapesMap && typeof shapesMap === 'object' ? shapesMap : {}
  const all = Object.values(byId).filter((s) => s?.id)
  const included = new Set(targetIds.filter((id) => byId[id]))
  if (!included.size) return []
  expandDescendants(included, buildChildrenIndex(all))
  includeBoundArrows(all, included)
  return orderShapesForCapture([...included].map((id) => byId[id]).filter(Boolean))
}

/** Parents first, then content shapes, then arrows so create ops wire parentId/bindings cleanly. */
function orderShapesForCapture(shapes) {
  const rank = (shape) => {
    if (HOST_TYPES.has(shape.type)) return 0
    if (shape.type === 'arrow') return 2
    return 1
  }
  return [...shapes].sort((a, b) => {
    const diff = rank(a) - rank(b)
    if (diff !== 0) return diff
    return (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0)
  })
}

/**
 * Capture a lossless specimen from the live board's shape map and target ids.
 * Returns `{ specimen, placement, sourceShapeIds, summary }` or `{ error }`.
 */
export function captureSpecimenFromShapes(shapesMap, targetIds = [], { roles = {} } = {}) {
  const cluster = collectClusterShapes(shapesMap, targetIds)
  if (!cluster.length) {
    return { error: 'Select at least one item on the board (or pass shapeIds) to save as an Edition.' }
  }

  const nonArrows = cluster.filter((shape) => shape.type !== 'arrow')
  const originList = nonArrows.length ? nonArrows : cluster
  const minX = Math.min(...originList.map((shape) => Number(shape.x) || 0))
  const minY = Math.min(...originList.map((shape) => Number(shape.y) || 0))

  const idToSlot = new Map(cluster.map((shape, index) => [shape.id, `s${index + 1}`]))
  const captured = cluster.map((shape) => {
    const slotId = idToSlot.get(shape.id)
    const type = normalizeShapeType(shape.type)
    const { w, h } = shapeSize(shape)
    const props = pickProps(type, shape.props, shape)
    const role = inferSlotRole(type, shape, roles[shape.id] || roles[slotId])
    const bindings = captureArrowBindings(shape, idToSlot)
    const text = shapeText(shape)
    const title = type === 'document' ? String(props.title || '').trim() : ''
    const headings = type === 'document' ? extractHtmlHeadings(props.content) : []

    return {
      slotId,
      role,
      type,
      dx: Math.round((Number(shape.x) || 0) - minX),
      dy: Math.round((Number(shape.y) || 0) - minY),
      w,
      h,
      ...(shape.rotation ? { rotation: shape.rotation } : {}),
      parentSlotId: shape.parentId && idToSlot.has(shape.parentId) ? idToSlot.get(shape.parentId) : null,
      props,
      ...(bindings ? { bindings } : {}),
      example: {
        ...(title ? { title } : {}),
        ...(text ? { text: text.slice(0, 2400) } : {}),
        ...(headings.length ? { headings: headings.map((item) => item.text) } : {}),
        wordCount: text ? text.split(/\s+/).filter(Boolean).length : 0,
      },
    }
  })

  const specimen = normalizeSpecimen({ shapes: captured })
  const placement = { x: Math.round(minX), y: Math.round(minY) }
  return {
    specimen,
    placement,
    sourceShapeIds: cluster.map((shape) => shape.id),
    summary: describeSpecimen(specimen),
  }
}

function captureArrowBindings(shape, idToSlot) {
  if (shape.type !== 'arrow') return null
  const startId = shape.props?.startBinding?.shapeId
  const endId = shape.props?.endBinding?.shapeId
  const bindings = {}
  if (startId && idToSlot.has(startId)) bindings.startSlotId = idToSlot.get(startId)
  if (endId && idToSlot.has(endId)) bindings.endSlotId = idToSlot.get(endId)
  return Object.keys(bindings).length ? bindings : null
}

function friendlyColor(hex) {
  const lowered = String(hex || '').trim().toLowerCase()
  if (!lowered) return ''
  const exact = COLOR_NAMES.find(([code]) => code === lowered)
  return exact ? exact[1] : lowered
}

function shapeNoun(shape) {
  if (shape.type !== 'note') return shape.type
  if (shape.props?.variant === 'card') return 'card'
  return shape.role === 'keep' ? 'blank sticky' : 'sticky'
}

function describeSingleShape(shape) {
  const bg = shape.props?.background || shape.props?.color || shape.props?.fill
  const colorLabel = friendlyColor(bg)
  const noun = shapeNoun(shape)
  const label = colorLabel ? `${colorLabel} ${noun}` : noun
  const details = [`${shape.w}×${shape.h}`]
  if (shape.props?.shadow === false) details.push('no shadow')
  const count = (shape.example?.headings || []).length
  if (count) details.push(`${count} section${count === 1 ? '' : 's'}`)
  return `one ${label} (${details.join(', ')})`
}

/** Plain-English 1-line summary of what Em kept from the example (Principle 6). */
export function describeSpecimen(specimen) {
  const shapes = specimen?.shapes || []
  if (!shapes.length) return 'empty example'
  if (shapes.length === 1) return describeSingleShape(shapes[0])

  const counts = new Map()
  for (const shape of shapes) {
    const label = shape.type === 'note' && shape.role === 'keep' && !shape.example?.text
      ? 'blank sticky'
      : shape.type === 'note' && shape.props?.variant === 'card'
        ? 'card'
        : shape.type === 'note'
          ? 'sticky'
          : shape.type
    counts.set(label, (counts.get(label) || 0) + 1)
  }
  const bits = [...counts.entries()].map(([label, n]) => (n === 1 ? `1 ${label}` : `${n} ${pluralize(label)}`))
  return `${bits.join(', ')} (${specimen.bounds.w}×${specimen.bounds.h})`
}

function pluralize(label) {
  if (label.endsWith('y')) return `${label.slice(0, -1)}ies`
  return `${label}s`
}

/** Find a clean non-overlapping origin near `preferred`, nudging right/down in steps. */
export function findFreeOrigin(existingShapes = {}, preferred = { x: 120, y: 120 }, bounds = { w: 400, h: 400 }) {
  const rects = Object.values(existingShapes || {})
    .filter((shape) => shape && shape.type !== 'arrow' && shape.type !== 'line')
    .map((shape) => {
      const size = shapeSize(shape)
      return { x: Number(shape.x) || 0, y: Number(shape.y) || 0, w: size.w, h: size.h }
    })
  const pad = 32
  const fits = (x, y) => !rects.some((r) => (
    x < r.x + r.w + pad
    && x + bounds.w + pad > r.x
    && y < r.y + r.h + pad
    && y + bounds.h + pad > r.y
  ))

  if (fits(preferred.x, preferred.y)) return { x: preferred.x, y: preferred.y }

  const stepX = Math.max(240, bounds.w + 48)
  const stepY = Math.max(240, bounds.h + 48)
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 5; col += 1) {
      if (row === 0 && col === 0) continue
      const candidate = { x: preferred.x + col * stepX, y: preferred.y + row * stepY }
      if (fits(candidate.x, candidate.y)) return candidate
    }
  }
  return { x: preferred.x + stepX, y: preferred.y }
}

/** Find existing shapes already stamped on this board for this edition today. */
export function findExistingEditionShapes(existingShapes = {}, editionId, runDate) {
  const matches = new Map()
  for (const shape of Object.values(existingShapes || {})) {
    const meta = shape?.meta
    if (!meta || meta.editionId !== editionId) continue
    if (runDate && meta.editionRunDate && meta.editionRunDate !== runDate) continue
    if (meta.editionSlotId) matches.set(meta.editionSlotId, shape)
  }
  return matches
}

function applyDocumentSlotValue(props, slotValue) {
  if (typeof slotValue === 'string') return { ...props, content: slotValue }
  return {
    ...props,
    ...(slotValue.title !== undefined ? { title: String(slotValue.title) } : {}),
    ...(slotValue.content !== undefined ? { content: String(slotValue.content) } : {}),
  }
}

function applyImageSlotValue(props, slotValue) {
  const src = typeof slotValue === 'string' ? slotValue : slotValue.src
  const alt = typeof slotValue === 'object' ? slotValue.alt : undefined
  return {
    ...props,
    ...(src ? { src: String(src) } : {}),
    ...(alt !== undefined ? { alt: String(alt) } : {}),
  }
}

function applyTextSlotValue(props, slotValue) {
  const next = { ...props }
  const text = typeof slotValue === 'string' ? slotValue : String(slotValue.content ?? slotValue.text ?? '')
  next.content = text
  if (typeof slotValue === 'object' && slotValue.htmlContent !== undefined) {
    next.htmlContent = String(slotValue.htmlContent)
  } else {
    delete next.htmlContent
  }
  return next
}

function applySlotValueToProps(shape, slotValue) {
  const props = { ...shape.props }
  if (slotValue == null) return props
  if (shape.type === 'document') return applyDocumentSlotValue(props, slotValue)
  if (shape.type === 'image') return applyImageSlotValue(props, slotValue)
  return applyTextSlotValue(props, slotValue)
}

function buildUpdateOpForSlot(existing, shape, slotValue, meta) {
  const updatedProps = applySlotValueToProps(shape, slotValue)
  const params = {}
  if (shape.type === 'document') {
    if (updatedProps.title !== undefined) params.title = updatedProps.title
    if (updatedProps.content !== undefined) params.content = updatedProps.content
  } else if (shape.type === 'image') {
    if (updatedProps.src) params.src = updatedProps.src
    if (updatedProps.alt !== undefined) params.alt = updatedProps.alt
  } else {
    params.content = updatedProps.content || ''
    if (updatedProps.htmlContent) params.htmlContent = updatedProps.htmlContent
  }
  return {
    opId: randomUUID(),
    actionType: 'update',
    params: {
      id: existing.id,
      type: shape.type,
      config: { ...params, meta },
    },
  }
}

function buildCreateConfigForSlot(shape, { id, x, y, parentId, slotValue, slotToConcreteId, meta }) {
  const props = applySlotValueToProps(shape, slotValue)
  const config = {
    id,
    x,
    y,
    w: shape.w,
    h: shape.h,
    ...props,
    meta,
  }
  if (shape.rotation) config.rotation = shape.rotation
  if (parentId) config.parentId = parentId
  if (shape.type === 'note') config.lockSize = true
  if (shape.type === 'arrow' && shape.bindings) {
    const startTarget = shape.bindings.startSlotId ? slotToConcreteId.get(shape.bindings.startSlotId) : null
    const endTarget = shape.bindings.endSlotId ? slotToConcreteId.get(shape.bindings.endSlotId) : null
    if (startTarget) config.startBinding = { shapeId: startTarget }
    if (endTarget) config.endBinding = { shapeId: endTarget }
  }
  return config
}

function editionSlotMeta(edition, slotId, runDate, baseMeta = {}) {
  return {
    ...baseMeta,
    source: `edition:${edition.id}`,
    editionId: edition.id,
    editionSlotId: slotId,
    editionRunDate: runDate,
    editionVersion: edition.version,
  }
}

function stampInPlaceOps(edition, shapes, existingBySlot, slotValues, runDate) {
  const ops = []
  const deliveredShapes = []
  for (const shape of shapes) {
    const existing = existingBySlot.get(shape.slotId)
    if (!existing) continue
    const meta = editionSlotMeta(edition, shape.slotId, runDate, existing.meta || {})
    const hasUpdate = shape.role !== 'keep' && Object.prototype.hasOwnProperty.call(slotValues, shape.slotId)
    const nextValue = hasUpdate ? slotValues[shape.slotId] : undefined
    if (hasUpdate) ops.push(buildUpdateOpForSlot(existing, shape, nextValue, meta))
    deliveredShapes.push(recordDeliveredShape(existing.id, shape, existing.x, existing.y, applySlotValueToProps(shape, nextValue)))
  }
  return { ops, deliveredShapes, updatedInPlace: true }
}

function preferredOriginForRun(edition) {
  const raw = edition?.placement || { x: 120, y: 120 }
  if (edition?.destination?.kind === 'daily') {
    const offscreen = raw.x < 0 || raw.y < 0 || raw.x > 960 || raw.y > 720
    if (offscreen) return { x: 120, y: 120 }
  }
  return raw
}

function stampFreshOps(edition, shapes, { slotValues, existingShapes, runDate, placement }) {
  const origin = placement || findFreeOrigin(existingShapes, preferredOriginForRun(edition), edition.specimen.bounds)
  const slotToConcreteId = new Map(shapes.map((shape) => [shape.slotId, `${shape.type}-${randomUUID().slice(0, 8)}`]))
  const ops = []
  const deliveredShapes = []

  for (const shape of shapes) {
    const id = slotToConcreteId.get(shape.slotId)
    const x = origin.x + shape.dx
    const y = origin.y + shape.dy
    const parentId = shape.parentSlotId ? slotToConcreteId.get(shape.parentSlotId) || null : null
    const slotValue = shape.role === 'keep' ? undefined : slotValues[shape.slotId]
    const meta = editionSlotMeta(edition, shape.slotId, runDate)
    const config = buildCreateConfigForSlot(shape, { id, x, y, parentId, slotValue, slotToConcreteId, meta })
    ops.push({ opId: randomUUID(), actionType: 'create', params: { type: shape.type, config } })
    deliveredShapes.push(recordDeliveredShape(id, shape, x, y, applySlotValueToProps(shape, slotValue)))
  }

  return { ops, deliveredShapes, updatedInPlace: false, origin }
}

/**
 * Build clone-first canvas ops for an Edition run.
 *
 * - Same-day re-run with existing shapes on the board: updates ONLY dynamic slots
 *   in place, preserving any manual move, resize, or recolor the person made.
 * - Fresh run: clones every specimen shape verbatim at a free spot near
 *   `edition.placement`, wiring `parentId` and internal arrow bindings cleanly.
 */
export function buildEditionStampOps(edition, {
  slotValues = {},
  existingShapes = {},
  runDate = '',
  placement = null,
  updateInPlace = true,
} = {}) {
  const shapes = edition?.specimen?.shapes || []
  if (!shapes.length) return { ops: [], deliveredShapes: [], updatedInPlace: false }

  const existingBySlot = updateInPlace
    ? findExistingEditionShapes(existingShapes, edition.id, runDate)
    : new Map()

  if (existingBySlot.size > 0) {
    return stampInPlaceOps(edition, shapes, existingBySlot, slotValues, runDate)
  }
  return stampFreshOps(edition, shapes, { slotValues, existingShapes, runDate, placement })
}

function recordDeliveredShape(shapeId, shape, x, y, props) {
  const headings = shape.type === 'document'
    ? extractHtmlHeadings(props.content).map((item) => item.text)
    : []
  return {
    shapeId,
    slotId: shape.slotId,
    role: shape.role,
    type: shape.type,
    x: Math.round(Number(x) || 0),
    y: Math.round(Number(y) || 0),
    w: shape.w,
    h: shape.h,
    props: { ...props },
    ...(headings.length ? { headings } : {}),
  }
}
