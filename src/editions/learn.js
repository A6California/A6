import { MAX_EDITION_HISTORY, normalizeSpecimen } from '../vault/editions.js'
import { extractHtmlHeadings } from './specimen.js'

/**
 * Passive learning from user edits (A6-648 Principle 4).
 *
 * Before each scheduled run, compare the last delivered edition as it sits on
 * disk now against what Em originally stamped:
 *
 * - All shapes deleted → `dismissed` (never learn an empty specimen).
 * - Look/geometry/structure unchanged → `kept`.
 * - Look, geometry, or structural edits (resize, recolor, shadow, font,
 *   relative layout, deleted shape, added/deleted/renamed document headings)
 *   → auto-learn into a new specimen version, pushing the prior specimen to
 *   `history` so "undo that" reverts in one step.
 * - Everyday body prose edits (notes jotted inside paragraphs, checked boxes)
 *   are intentionally ignored so Tuesday's scratch notes never leak into
 *   Wednesday's exemplar.
 */

const SIZE_TOLERANCE_PX = 8
const POS_TOLERANCE_PX = 16
const LOOK_PROPS = [
  'background', 'fill', 'color', 'shadow', 'variant',
  'fontFamily', 'fontSize', 'fontWeight', 'textAlign',
  'stroke', 'strokeWidth', 'borderRadius', 'colorTint',
]

function shapeSize(shape) {
  return {
    w: Math.round(Number(shape?.w ?? shape?.props?.w ?? 0)),
    h: Math.round(Number(shape?.h ?? shape?.props?.h ?? 0)),
  }
}

function sameHeadings(before = [], after = []) {
  if (before.length !== after.length) return false
  return before.every((text, i) => text === after[i])
}

function describeLookChange(key, value) {
  if (key === 'shadow') return value === false ? 'turned shadow off' : 'turned shadow on'
  if (key === 'background' || key === 'fill' || key === 'color') return `changed colour to ${value}`
  return `changed ${key} to ${value}`
}

function diffShapeLookProps(delivered, live, nextProps) {
  const changes = []
  for (const key of LOOK_PROPS) {
    const now = live.props?.[key]
    if (now === undefined || now === delivered.props?.[key]) continue
    nextProps[key] = now
    changes.push(describeLookChange(key, now))
  }
  return changes
}

function diffDocumentHeadings(delivered, live, specimenShape, nextProps) {
  if (specimenShape.type !== 'document') return { changes: [], example: specimenShape.example }
  const liveHeadings = extractHtmlHeadings(live.props?.content).map((item) => item.text)
  const deliveredHeadings = Array.isArray(delivered.headings) ? delivered.headings : []
  if (!deliveredHeadings.length || sameHeadings(deliveredHeadings, liveHeadings)) {
    return { changes: [], example: specimenShape.example }
  }
  nextProps.content = rebuildHeadingSkeleton(liveHeadings, nextProps.content)
  return {
    changes: [describeHeadingChange(deliveredHeadings, liveHeadings)],
    example: { ...(specimenShape.example || {}), headings: liveHeadings },
  }
}

function diffSingleShape(delivered, live, specimenShape) {
  const nextProps = { ...specimenShape.props }
  const liveSize = shapeSize(live)
  const resized = Math.abs(liveSize.w - delivered.w) >= SIZE_TOLERANCE_PX
    || Math.abs(liveSize.h - delivered.h) >= SIZE_TOLERANCE_PX
  const w = resized ? Math.max(40, liveSize.w || specimenShape.w) : specimenShape.w
  const h = resized ? Math.max(40, liveSize.h || specimenShape.h) : specimenShape.h
  const sizeChanges = resized ? [`resized to ${w}×${h}`] : []
  const lookChanges = diffShapeLookProps(delivered, live, nextProps)
  const headingDiff = diffDocumentHeadings(delivered, live, specimenShape, nextProps)

  return {
    changes: [...sizeChanges, ...lookChanges, ...headingDiff.changes],
    shape: {
      ...specimenShape,
      w,
      h,
      props: nextProps,
      ...(headingDiff.example ? { example: headingDiff.example } : {}),
    },
  }
}

function describeHeadingChange(before, after) {
  if (after.length < before.length) {
    const removed = before.filter((h) => !after.includes(h))
    return removed.length ? `removed section "${removed[0]}"` : 'removed a section'
  }
  if (after.length > before.length) {
    const added = after.filter((h) => !before.includes(h))
    return added.length ? `added section "${added[0]}"` : 'added a section'
  }
  return 'updated section headings'
}

function rebuildHeadingSkeleton(headings, fallbackHtml) {
  if (!headings.length) return fallbackHtml || ''
  return headings.map((heading) => `<h2>${heading}</h2><p>...</p>`).join('')
}

function checkRelativeLayoutChange(surviving, specimenBySlot) {
  if (surviving.length < 2) return null
  const minLiveX = Math.min(...surviving.map(({ live }) => Number(live.x) || 0))
  const minLiveY = Math.min(...surviving.map(({ live }) => Number(live.y) || 0))
  const moved = surviving.some(({ delivered, live }) => {
    const spec = specimenBySlot.get(delivered.slotId)
    if (!spec) return false
    const liveDx = Math.round((Number(live.x) || 0) - minLiveX)
    const liveDy = Math.round((Number(live.y) || 0) - minLiveY)
    return Math.abs(liveDx - spec.dx) >= POS_TOLERANCE_PX || Math.abs(liveDy - spec.dy) >= POS_TOLERANCE_PX
  })
  if (!moved) return null
  return { minLiveX, minLiveY }
}

function partitionDeliveredShapes(lastShapes, shapesMap) {
  const surviving = []
  const deletedSlots = []
  for (const delivered of lastShapes) {
    const live = shapesMap[delivered.shapeId]
    if (live) surviving.push({ delivered, live })
    else deletedSlots.push(delivered)
  }
  return { surviving, deletedSlots }
}

function collectSurvivingUpdates(surviving, specimenBySlot, layoutShift) {
  const survivingIds = new Set(surviving.map(({ delivered }) => delivered.slotId))
  const changes = []
  const shapes = []
  for (const { delivered, live } of surviving) {
    const spec = specimenBySlot.get(delivered.slotId)
    if (!spec) continue
    const diff = diffSingleShape(delivered, live, spec)
    changes.push(...diff.changes)
    const positioned = layoutShift
      ? { ...diff.shape, dx: Math.round((Number(live.x) || 0) - layoutShift.minLiveX), dy: Math.round((Number(live.y) || 0) - layoutShift.minLiveY) }
      : diff.shape
    const parentAlive = positioned.parentSlotId && survivingIds.has(positioned.parentSlotId)
    shapes.push({ ...positioned, parentSlotId: parentAlive ? positioned.parentSlotId : null })
  }
  return { changes, shapes }
}

function formatLearnedSummary(allChanges) {
  const uniqueChanges = [...new Set(allChanges)]
  const suffix = uniqueChanges.length > 4 ? `, +${uniqueChanges.length - 4} more` : ''
  return {
    uniqueChanges,
    summaryLine: `Kept your edits (${uniqueChanges.slice(0, 4).join(', ')}${suffix}).`,
  }
}

/**
 * Diff the last delivered run against the board's current shapes on disk.
 * Returns `{ outcome: 'none' | 'kept' | 'dismissed' | 'edited', changes, nextSpecimen?, summaryLine? }`.
 */
export function diffDeliveredEdition(edition, boardShapes = {}) {
  const last = edition?.lastDelivered
  if (!last?.shapes?.length || last.learnedApplied) return { outcome: 'none', changes: [] }

  const shapesMap = boardShapes && typeof boardShapes === 'object' ? boardShapes : {}
  const { surviving, deletedSlots } = partitionDeliveredShapes(last.shapes, shapesMap)
  if (!surviving.length) return { outcome: 'dismissed', changes: ['delivered edition was removed'] }

  const specimenBySlot = new Map((edition.specimen?.shapes || []).map((shape) => [shape.slotId, shape]))
  const dropChanges = deletedSlots
    .filter((deleted) => specimenBySlot.has(deleted.slotId))
    .map((deleted) => `dropped ${deleted.type}`)
  const layoutShift = checkRelativeLayoutChange(surviving, specimenBySlot)
  const updated = collectSurvivingUpdates(surviving, specimenBySlot, layoutShift)
  const allChanges = [...dropChanges, ...(layoutShift ? ['updated layout positions'] : []), ...updated.changes]

  if (!allChanges.length) return { outcome: 'kept', changes: [] }

  const nextSpecimen = normalizeSpecimen({
    shapes: updated.shapes,
    thumbnailAsset: edition.specimen?.thumbnailAsset,
  })
  const { uniqueChanges, summaryLine } = formatLearnedSummary(allChanges)
  return { outcome: 'edited', changes: uniqueChanges, nextSpecimen, summaryLine }
}

/** Promote a learned or manually updated specimen, keeping previous version for 1-step undo. */
export function applyLearnedSpecimen(edition, nextSpecimen, note, now = new Date()) {
  const prevEntry = {
    version: edition.version,
    at: now.toISOString(),
    note: String(note || 'Updated specimen').slice(0, 240),
    specimen: edition.specimen,
  }
  const history = [...(edition.history || []), prevEntry].slice(-MAX_EDITION_HISTORY)
  return {
    ...edition,
    version: edition.version + 1,
    specimen: normalizeSpecimen(nextSpecimen),
    history,
    lastLearnedNote: String(note || '').slice(0, 240),
    updatedAt: now.toISOString(),
  }
}

/** Undo the most recent specimen change (Principle 4 / Wrong lesson guardrail). */
export function revertEditionSpecimen(edition, now = new Date()) {
  const history = Array.isArray(edition?.history) ? [...edition.history] : []
  if (!history.length) return { ok: false, error: 'Nothing to undo — this Edition has no earlier version.' }
  const previous = history.pop()
  return {
    ok: true,
    revertedFrom: edition.version,
    restoredVersion: previous.version,
    note: previous.note,
    edition: {
      ...edition,
      version: edition.version + 1,
      specimen: normalizeSpecimen(previous.specimen),
      history,
      lastLearnedNote: `Reverted: ${previous.note}`,
      updatedAt: now.toISOString(),
    },
  }
}
