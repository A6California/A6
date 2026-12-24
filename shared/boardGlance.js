/**
 * Board glance — the plan for a small picture of part of the board.
 *
 * Pure and browser-safe: the runtime builds a plan from two board indexes
 * (shared/boardIndex.js) and the client builds the same plan to pre-render
 * it, so both arrive at the same fingerprint. The client draws the plan
 * (src/canvas-engine/export/glanceRenderer.js); nothing here touches pixels.
 *
 * A plan says which part of the board to crop (the targets' bounding box plus
 * a margin), at what scale (long edge at most GLANCE_MAX_EDGE px), which
 * shapes to outline as changed, where removed shapes were (faint ghosts), and
 * which shapes get a number tag. The key text maps each tag to a shape id and
 * its label, and where handwriting is when a closer look would show it larger.
 *
 * Target `area` is that closer look: one box of the board. A long narrow box
 * is planned as several pictures (planGlancePictures, shared/glanceArea.js).
 */

import { BOARD_INDEX_MAX_SHAPES } from './boardIndex.js'
import { AREA_TARGET, areaCrop, areaScale, inkLines } from './glanceArea.js'
import { cropAround, glanceScale, intersects, rectOf, union } from './glanceBox.js'
import { diffShapeIndexes } from '../server/agent-v2/jobs/watcherShapeDiff.js'

export { GLANCE_MARGIN, GLANCE_MAX_EDGE, GLANCE_MAX_SCALE, GLANCE_MIN_CROP, cropAround, glanceScale } from './glanceBox.js'
export const GLANCE_MAX_TAGS = 12
export const GLANCE_MAX_CONTEXT = 80
/** This many moved shapes (connectors aside) count as a layout change. */
export const LAYOUT_MOVE_MIN = 3
export const GLANCE_TARGETS = Object.freeze(['changes', 'selection', 'view', 'shapeIds', AREA_TARGET])
export const GLANCE_ACCENT = '#E0217A'
/** The comment pin marker (target `point`): where the user pointed. */
export const GLANCE_PIN = '#1F6FEB'
/** Crop around a comment pin, board px (a little wider than a single shape's). */
export const GLANCE_POINT_CROP = Object.freeze({ w: 720, h: 480 })

const VISUAL_TYPES = new Set(['draw', 'image'])
const CONNECTOR_TYPES = new Set(['arrow', 'line'])
export const KIND_WORDS = {
  draw: 'drawing',
  image: 'image',
  arrow: 'arrow',
  line: 'line',
  note: 'note',
  text: 'text',
  document: 'document',
  frame: 'frame',
  primitive: 'shape',
  mindnode: 'mind-map node',
  computed: 'computed card',
  portal: 'portal',
}
const LABEL_CHARS = 40

function clip(text, max = LABEL_CHARS) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`
}

/** A connector's box: its own, plus the shapes it joins. */
function footprint(id, index) {
  const shapes = index?.shapes || {}
  const record = shapes[id]
  if (!record) return null
  if (!CONNECTOR_TYPES.has(record.type)) return rectOf(record)
  return union([rectOf(record), rectOf(shapes[record.from]), rectOf(shapes[record.to])])
}

/**
 * What changed between two board indexes, sorted into visual and text work.
 *
 * Visual: drawings and images added, edited or removed; connectors added;
 * a layout change (LAYOUT_MOVE_MIN or more non-connector shapes moved).
 * Text: every other shape added, edited or removed (notes, text, documents,
 * frames, labelled shapes). Moves of one or two shapes are neither.
 */
export function glanceChanges(previous, current) {
  const empty = { added: [], edited: [], moved: [], removed: [], connected: [], visual: 0, text: 0, layout: false }
  if (!previous?.shapes || !current?.shapes) return empty
  // Watcher summaries keep twelve examples; a pixel crop needs every changed stroke.
  const diff = diffShapeIndexes(previous.shapes, current.shapes, { maxItemsPerBucket: BOARD_INDEX_MAX_SHAPES })
  const connected = diff.added.filter((item) => CONNECTOR_TYPES.has(item.type)).map((item) => item.id)
  const added = diff.added.filter((item) => !CONNECTOR_TYPES.has(item.type)).map((item) => item.id)
  const edited = diff.edited.map((item) => item.id)
  const moved = diff.moved.filter((item) => !CONNECTOR_TYPES.has(item.type)).map((item) => item.id)
  const removed = diff.removed.map((item) => item.id)
  const layout = moved.length >= LAYOUT_MOVE_MIN
  let visual = connected.length + (layout ? moved.length : 0)
  let text = 0
  for (const item of [...diff.added, ...diff.edited, ...diff.removed]) {
    if (CONNECTOR_TYPES.has(item.type)) continue
    if (VISUAL_TYPES.has(item.type)) visual += 1
    else text += 1
  }
  return { added, edited, moved, removed, connected, visual, text, layout }
}

/**
 * Auto glance at turn start: only when the changes are mostly visual —
 * at least one visual change, and no fewer visual than text changes.
 * Text-only changes never qualify.
 */
export function isMostlyVisual(changes) {
  return Boolean(changes && changes.visual > 0 && changes.visual >= changes.text)
}

/** Local canvas turns can re-send existing ink: history never carries the pixels. */
export function autoGlanceRequest(previous, current, { viewport = null, includeExistingInk = false } = {}) {
  const shapes = current?.shapes || {}
  if (includeExistingInk && (current?.selectedIds || []).some(id => shapes[id]?.type === 'draw')) {
    return { target: 'selection' }
  }
  if (isMostlyVisual(glanceChanges(previous, current))) return { target: 'changes' }
  if (previous?.shapes && !includeExistingInk) return null
  const shapeIds = Object.keys(shapes).filter(id => shapes[id].type === 'draw')
  if (!shapeIds.length) return null
  const view = includeExistingInk ? viewRect(viewport) : null
  if (view) {
    // An old off-screen stroke is not a reason to photograph an unrelated view.
    return shapeIds.some(id => intersects(rectOf(shapes[id]), view)) ? { target: 'view' } : null
  }
  return { target: 'shapeIds', shapeIds }
}

/** FNV-1a, 32-bit, hex. */
export function glanceHash(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

function kindWord(record) {
  return KIND_WORDS[record?.type] || 'shape'
}

function named(record) {
  const label = clip(record?.label)
  return label ? `"${label}"` : ''
}

function describeItem(id, record, index) {
  if (CONNECTOR_TYPES.has(record?.type)) {
    const from = index?.shapes?.[record.from]
    const to = index?.shapes?.[record.to]
    if (from || to) {
      const end = (r) => (r ? named(r) || `a ${kindWord(r)}` : 'open end')
      return `${kindWord(record)} ${end(from)} → ${end(to)}`
    }
  }
  const label = named(record)
  return label ? `${kindWord(record)} ${label}` : kindWord(record)
}

/** "1 = note "Budget" (added) — id n1" */
export function keyLine(tag) {
  return `${tag.n} = ${tag.text}${tag.status ? ` (${tag.status})` : ''} — id ${tag.id}`
}

function viewRect(viewport) {
  if (!viewport) return null
  const w = Number(viewport.width ?? viewport.w)
  const h = Number(viewport.height ?? viewport.h)
  if (!(w > 0 && h > 0)) return null
  return { x: Math.round(Number(viewport.x) || 0), y: Math.round(Number(viewport.y) || 0), w: Math.round(w), h: Math.round(h) }
}

/** The crop for a target that names a place, not shapes: the view, or one box of the board. */
function placeCrop({ target, viewport, area, part, shapes }) {
  if (target === AREA_TARGET) return areaCrop({ area, shapes, part })
  const crop = viewRect(viewport)
  return crop ? { crop, what: 'the visible part of the board' } : { reason: 'the view size is unknown' }
}

/** The picture's scale and size: an area may be drawn larger than the other targets. */
function pictureSize(target, crop) {
  return target === AREA_TARGET ? areaScale(crop) : glanceScale(crop)
}

/** Ink is one drawing, with no tag or outline per stroke, when it is dense or read up close: marks would cover the writing. */
function inkIsPlain(target, ids, shapes) {
  return target === AREA_TARGET || ids.filter((id) => shapes[id].type === 'draw').length > GLANCE_MAX_TAGS
}

/**
 * Every picture one look needs, in order: one, or the parts of a long area.
 * Takes planGlance's options.
 * @returns {{ ok: true, plans: object[] } | { ok: false, reason: string }}
 */
export function planGlancePictures(options = {}) {
  const first = planGlance(options)
  if (!first.ok) return first
  const count = options.target === AREA_TARGET
    ? areaCrop({ area: options.area, shapes: options.current?.shapes || {} }).count
    : 1
  const rest = Array.from({ length: count - 1 }, (_, i) => planGlance({ ...options, part: i + 1 }).plan)
  return { ok: true, plans: [first.plan, ...rest] }
}

/**
 * @param {object} options
 * @param {'changes'|'selection'|'view'|'shapeIds'|'area'|'point'} options.target `point` (comment pins only, not a tool target) centres on options.point and draws a pin there
 * @param {object|null} options.previous board index at the end of Em's last reply (for changes and ghosts)
 * @param {object} options.current board index now
 * @param {object|null} [options.viewport] visible board rect {x, y, width, height}
 * @param {string[]} [options.shapeIds] for target shapeIds (for point: the shape the pin sits on)
 * @param {{x: number, y: number}|null} [options.point] for target point
 * @param {{x: number, y: number, w: number, h: number}|null} [options.area] for target area: the box to look at, board coordinates
 * @param {number} [options.part] for target area: which picture of a long area (planGlancePictures asks for each)
 * @returns {{ ok: true, plan: object } | { ok: false, reason: string }}
 */
export function planGlance({ target = 'changes', previous = null, current, viewport = null, shapeIds = [], point = null, ...box } = {}) {
  const shapes = current?.shapes || {}
  if (!GLANCE_TARGETS.includes(target) && target !== 'point') return { ok: false, reason: `target is one of ${GLANCE_TARGETS.join(', ')}` }
  const changes = glanceChanges(previous, current)
  const status = new Map()
  for (const id of changes.added) status.set(id, 'added')
  for (const id of changes.connected) status.set(id, 'added')
  for (const id of changes.edited) status.set(id, 'edited')
  for (const id of changes.moved) if (!status.has(id)) status.set(id, 'moved')
  const removedAll = changes.removed
    .map((id) => ({ id, record: previous.shapes[id] }))
    .filter(({ record }) => record && Number(record.w) > 0 && Number(record.h) > 0)

  // Where moved shapes were: part of the picture, so a layout change shows before and after.
  const movedFrom = [...status].filter(([, st]) => st === 'moved')
    .map(([id]) => ({ id, record: previous?.shapes?.[id] }))
    .filter(({ record }) => record && Number(record.w) > 0 && Number(record.h) > 0)

  let focusIds = []
  let crop = null
  let what = ''
  let marker = null
  if (target === 'point') {
    const x = Number(point?.x)
    const y = Number(point?.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, reason: 'no point to look at' }
    marker = { x: Math.round(x), y: Math.round(y) }
    const asked = (Array.isArray(shapeIds) ? shapeIds : [shapeIds]).filter(Boolean).map(String)
    focusIds = asked.filter((id) => shapes[id])
    crop = cropAround({ x: marker.x, y: marker.y, w: 0, h: 0 }, { margin: 0, min: GLANCE_POINT_CROP })
    what = 'where the user pinned this comment'
  } else if (target === 'changes') {
    focusIds = [...status.keys()].filter((id) => shapes[id])
    const box = union([
      ...focusIds.map((id) => footprint(id, current)),
      ...removedAll.map(({ record }) => rectOf(record)),
      ...movedFrom.map(({ record }) => rectOf(record)),
    ])
    if (!box) return { ok: false, reason: previous?.shapes ? 'nothing changed on the board since your last reply' : 'no earlier board to compare with' }
    crop = cropAround(box)
    what = 'changes since your last reply'
  } else if (target === 'selection') {
    focusIds = (current?.selectedIds || []).filter((id) => shapes[id])
    if (!focusIds.length) return { ok: false, reason: 'nothing is selected' }
    crop = cropAround(union(focusIds.map((id) => footprint(id, current))))
    what = 'the selection'
  } else if (target === 'shapeIds') {
    const asked = (Array.isArray(shapeIds) ? shapeIds : [shapeIds]).map(String)
    focusIds = asked.filter((id) => shapes[id])
    if (!focusIds.length) return { ok: false, reason: asked.length ? 'none of those shape ids are on the board' : 'shapeIds is empty' }
    crop = cropAround(union(focusIds.map((id) => footprint(id, current))))
    what = 'the named shapes'
  } else {
    const place = placeCrop({ target, viewport, shapes, ...box })
    if (place.reason) return { ok: false, reason: place.reason }
    crop = place.crop
    what = place.what
  }

  const { scale, width, height } = pictureSize(target, crop)
  const inCrop = (id) => {
    const r = footprint(id, current)
    return r && intersects(r, crop)
  }
  const focus = new Set(focusIds)
  // Neighbours nearest the middle of what the glance is about come first (tags, cap).
  const mid = { x: crop.x + crop.w / 2, y: crop.y + crop.h / 2 }
  const away = (id) => {
    const r = footprint(id, current)
    return Math.hypot(r.x + r.w / 2 - mid.x, r.y + r.h / 2 - mid.y)
  }
  const context = Object.keys(shapes).filter((id) => !focus.has(id) && inCrop(id)).sort((a, b) => away(a) - away(b))
  // Ink strokes form one picture: the object cap must not cut letters apart.
  // The board index already bounds the total number of records.
  let nonInk = 0
  const ordered = [...focusIds, ...context].filter((id) => {
    if (shapes[id].type === 'draw') return inCrop(id)
    return ++nonInk <= GLANCE_MAX_CONTEXT
  })
  const denseInk = inkIsPlain(target, ordered, shapes)
  const drawn = new Set(ordered)
  const ghosts = removedAll.filter(({ record }) => intersects(rectOf(record), crop))
  const moves = movedFrom.filter(({ id, record }) => drawn.has(id) && intersects(rectOf(record), crop))

  // Tags: changed shapes first, then removed ghosts, then labelled or visual neighbours.
  const tags = []
  const tagFor = (id, record, st, index) => {
    if (tags.length >= GLANCE_MAX_TAGS || (denseInk && record.type === 'draw')) return
    const r = rectOf(record)
    tags.push({ n: tags.length + 1, id, status: st || '', text: describeItem(id, record, index), x: r.x, y: r.y })
  }
  const changedInView = ordered.filter((id) => status.has(id))
  for (const id of changedInView) tagFor(id, shapes[id], status.get(id), current)
  for (const { id, record } of ghosts) tagFor(id, record, 'removed', previous)
  for (const id of ordered) {
    if (status.has(id)) continue
    const record = shapes[id]
    if (CONNECTOR_TYPES.has(record.type)) continue
    if (!clip(record.label) && !VISUAL_TYPES.has(record.type)) continue
    tagFor(id, record, '', current)
  }

  const areaTag = tags.find((tag) => shapes[tag.id]?.label || previous?.shapes?.[tag.id]?.label)
  const areaRecord = areaTag ? (shapes[areaTag.id] || previous?.shapes?.[areaTag.id]) : null
  const pinned = marker && focusIds[0] ? shapes[focusIds[0]] : null
  const area = target === 'view'
    ? 'the view'
    : pinned && named(pinned)
      ? `area around ${named(pinned)}`
      : areaRecord ? `area around ${named(areaRecord)}` : 'part of the board'
  const pinNote = marker ? ' Blue pin = the exact spot the user pointed at.' : ''
  const header = `[Glance: ${what}, ${area}. ${width}×${height}px.${pinNote} Outlined = changed since your last reply; grey dashed box = removed; pink dashed box = where a moved shape was.]`
  const key = [header, ...tags.map(keyLine), ...inkLines({ shapes, crop, scale })].join('\n')

  const fingerprint = glanceHash(JSON.stringify({
    target,
    crop,
    width,
    height,
    changed: [...status].filter(([id]) => drawn.has(id)).sort(),
    ghosts: ghosts.map(({ id, record }) => [id, record.x, record.y, record.w, record.h]),
    moves: moves.map(({ id, record }) => [id, record.x, record.y]),
    shapes: ordered.map((id) => {
      const s = shapes[id]
      return [id, s.x, s.y, s.w || 0, s.h || 0, s.contentHash, s.lookHash || '']
    }),
    tags: tags.map((tag) => [tag.n, tag.id]),
    ...(marker ? { marker } : {}),
  }))

  return {
    ok: true,
    plan: {
      target,
      fingerprint,
      crop,
      scale,
      width,
      height,
      shapeIds: ordered,
      outlined: changedInView.filter((id) => !denseInk || shapes[id].type !== 'draw'),
      ghosts: ghosts.map(({ id, record }) => ({ id, ...rectOf(record) })),
      movedFrom: moves.map(({ id, record }) => ({ id, ...rectOf(record) })),
      tags,
      key,
      area,
      keyIds: tags.map((tag) => tag.id),
      ...(marker ? { marker } : {}),
    },
  }
}
