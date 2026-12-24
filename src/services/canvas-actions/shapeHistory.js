/**
 * Shape snapshot, undo history, frame-child containment, and write helpers
 * shared across Em canvas action modules.
 */
import { history } from '../../canvas-engine/core/history.js'
import { withEmWrite } from '../../canvas-engine/ai/lessonLog.js'
import { keepingOwners } from '../../canvas-engine/core/ownership.js'

export function uniqueIds(ids) {
  return [...new Set((ids || []).filter(Boolean))]
}

export function getPageShapes(editor) {
  return typeof editor?.getCurrentPageShapes === 'function'
    ? editor.getCurrentPageShapes()
    : []
}

export function cloneShape(shape) {
  if (!shape) return null
  try {
    return JSON.parse(JSON.stringify(shape))
  } catch {
    return { ...shape, props: { ...(shape.props || {}) } }
  }
}

/**
 * One shape as undo keeps it. The native editor hands over the stored shape
 * itself, so undo puts back everything, an image's crop included.
 */
export function snapshotShape(editor, id) {
  if (typeof editor.getShapeSnapshot === 'function') return editor.getShapeSnapshot(id)
  return cloneShape(editor.getShape?.(id))
}

export function snapshotShapes(editor, ids = []) {
  return ids
    .map(id => snapshotShape(editor, id))
    .filter(Boolean)
}

export function restoreShape(editor, shape) {
  if (typeof editor.restoreShapeSnapshot === 'function') {
    editor.restoreShapeSnapshot(shape)
    return
  }
  const existing = editor.getShape?.(shape.id)
  if (existing) {
    if (typeof editor.updateShapes === 'function') {
      editor.updateShapes([shape])
    } else {
      editor.updateShape?.(shape.id, shape)
    }
  } else {
    editor.createShape?.(shape)
  }
}

function snapshotsEqual(a, b) {
  if (a.length !== b.length) return false
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

export function pushSnapshotHistory({ label, editor, before, after }) {
  if (!before.length && !after.length) return false
  if (snapshotsEqual(before, after)) return false
  history.push({
    label,
    apply: () => {
      for (const shape of after) restoreShape(editor, shape)
    },
    revert: () => {
      for (const shape of before) restoreShape(editor, shape)
    },
  })
  return true
}

/** Em wrote this part without the board engine: keep up to date whose it is, as the engine does. */
function keepOwner(editor, id, before) {
  const after = editor.readBoard?.().shapes
  if (!before || !after) return
  const kept = keepingOwners(before, after, [id])
  if (kept !== after) editor.updateShape(id, { meta: kept[id].meta })
}

export function updateShape(editor, id, updates) {
  const before = editor.readBoard?.().shapes
  // Em's own write: the lesson log must not count it as the person's fix.
  withEmWrite(() => {
    if (typeof editor.updateShape === 'function') {
      editor.updateShape(id, updates)
    } else if (typeof editor.updateShapes === 'function') {
      editor.updateShapes([{ id, ...updates }])
    }
    keepOwner(editor, id, before)
  })
}

export function groupShapesByParent(shapes) {
  const byParent = new Map()
  for (const shape of shapes) {
    if (!shape?.parentId) continue
    const kids = byParent.get(shape.parentId) || []
    kids.push(shape)
    byParent.set(shape.parentId, kids)
  }
  return byParent
}

export function frameDescendantIds(editor, targets = []) {
  const ids = uniqueIds(targets)
  const shapes = getPageShapes(editor)
  if (!shapes.length) return ids

  const byParent = groupShapesByParent(shapes)
  for (let i = 0; i < ids.length; i += 1) {
    const children = byParent.get(ids[i]) || []
    for (const child of children) {
      if (!ids.includes(child.id)) ids.push(child.id)
    }
  }
  return ids
}

function isConnectorIncludedInCapture(shape, inside) {
  if (!shape || inside.has(shape.id)) return false
  if (shape.type !== 'arrow' && shape.type !== 'line') return false
  if (inside.has(shape.meta?.recipeRoot)) return true
  const start = shape.props?.startBinding?.shapeId
  const end = shape.props?.endBinding?.shapeId
  return Boolean(start && end && inside.has(start) && inside.has(end))
}

/**
 * What a capture of these shapes shows: the frames with everything inside,
 * plus the connectors bound at both ends to something inside. Arrows sit on
 * the board, not in a frame, so a capture of a page used to leave out the
 * links between its screens and a reviewer called them missing (A6-589).
 */
export function captureShapeIds(editor, targets = []) {
  const ids = frameDescendantIds(editor, targets)
  const shapes = getPageShapes(editor)
  const inside = new Set(ids)
  for (const shape of shapes) {
    if (isConnectorIncludedInCapture(shape, inside)) ids.push(shape.id)
  }
  return ids
}
