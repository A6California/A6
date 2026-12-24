/**
 * Reading a board's shapes, and the shape-level part of an update.
 *
 * The store keeps shapes in A6's own form. Em, the arrange code and the batch
 * steps read them in the older form the canvas adapter has always handed out
 * (isLocked, text, start and end, 'text-document'). That translation lives
 * here so the window and the board engine read the same thing. Board core: no
 * React, no store, no page.
 */

/**
 * Normalizes a raw native-engine shape into the Tldraw-compatible shape format
 * that AIAssistantPanel / canvasActions.js expect. This is the single source of
 * truth for what Em sees about each shape.
 */
export function normalizeNativeShape(shape) {
  const props = { w: shape.w, h: shape.h, ...shape.props }
  addFieldsEmReads(shape, props)
  // Keep a document's props.content as-is; getShapeInfo() handles 'text-document' via content.

  return {
    id: shape.id,
    type: typeEmReads(shape),
    x: shape.x,
    y: shape.y,
    w: shape.w,
    h: shape.h,
    width: shape.w,
    height: shape.h,
    rotation: shape.rotation ?? 0,
    parentId: shape.parentId ?? null,
    isLocked: shape.locked ?? false,
    props,
    meta: shape.meta ?? {},
  }
}

/** Copy a shape's text, arrow ends and line points to the fields getShapeInfo() reads. */
function addFieldsEmReads(shape, props) {
  if (shape.type === 'note') addNoteText(shape, props)
  if (shape.type === 'arrow') addArrowEnds(shape, props)
  if (shape.type === 'line' && shape.props.points) addLinePoints(shape, props)
}

// Surface the text content under the field name getShapeInfo() reads
function addNoteText(shape, props) {
  const noteText =
    shape.props.content || shape.props.label || shape.props.text || ''
  if (noteText !== undefined && noteText !== '') {
    props.text = noteText
  }
}

function boundEnd(binding) {
  return { boundShapeId: binding.shapeId, ...(binding.anchor ? { anchor: binding.anchor } : {}) }
}

// Arrow: expose startBinding/endBinding as the bound-shape fields getShapeInfo() reads
function addArrowEnds(shape, props) {
  if (shape.props.startBinding) props.start = boundEnd(shape.props.startBinding)
  if (shape.props.endBinding) props.end = boundEnd(shape.props.endBinding)
}

function addLinePoints(shape, props) {
  props.points = shape.props.points
  props.spline = shape.props.spline || 'line'
  props.dash = shape.props.dash || 'solid'
  props.color = shape.props.color
}

// Native 'document' shapes must surface as 'text-document' so canvasActions.js
// helpers (findTextDocument, updateTextDocument, getShapeInfo) can find them
// regardless of whether the shape was created via the UI or via the AI agent.
function typeEmReads(shape) {
  const type = shape.meta?.originalTldrawType || shape.type
  return type === 'document' ? 'text-document' : type
}

/** The shape-level fields of an update (position, size, lock, parent, meta). */
export function restUpdatePatch(rest) {
  const patch = {}
  if (rest.x !== undefined) patch.x = rest.x
  if (rest.y !== undefined) patch.y = rest.y
  if (rest.w !== undefined) patch.w = rest.w
  if (rest.h !== undefined) patch.h = rest.h
  if (rest.opacity !== undefined) patch.opacity = rest.opacity
  if (rest.rotation !== undefined) patch.rotation = rest.rotation
  if (rest.isLocked !== undefined) patch.locked = rest.isLocked
  // Reparenting (e.g. adopting loose shapes into a staging tray frame) and meta
  // tagging must survive the update path, not just creation.
  if (rest.parentId !== undefined) patch.parentId = rest.parentId ?? null
  if (rest.meta !== undefined && rest.meta !== null) patch.meta = rest.meta
  return patch
}
