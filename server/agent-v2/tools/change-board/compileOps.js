/**
 * Board manipulation op compilers for change_board:
 * show, move, distribute, arrange, align, connect, and delete.
 */

import { normalizeSide } from '../placement/findLandingSpot.js'
import { expandMoveTargets, planSpatialMove } from '../placement/movePlacement.js'
import { captionsOfImage } from '../changeBoardLook.js'
import { parseLayoutItem } from '../changeBoardLayout.js'
import { movable, staysPut } from './lockedItems.js'
import {
  ALIGNS,
  COLUMN_ALIGNS,
  EM_ARROW_STROKE_WIDTH,
  PLACE_GAP,
  ROW_ALIGNS,
  SHOW_HOW,
  addToFrame,
  alignWord,
  arrowStyleOf,
  finite,
  frameNamed,
  idsOf,
  intoOf,
  normalizeConnectAnchor,
  numbersOf,
  outOfFrame,
  plannedSize,
  quoted,
} from './constants.js'

export function compileShow(s, change, n, what, said) {
  const asked = idsOf(change)
  if (!asked.length) {
    s.problem(n, what, 'show needs "ids" (or "id") of the items to show.')
    return
  }
  const how = String(change.how || (['highlight', 'select', 'fit'].includes(said) ? said : 'zoom')).toLowerCase()
  if (!SHOW_HOW.includes(how)) {
    s.problem(n, what, `how "${change.how}" is not one of ${SHOW_HOW.join(', ')}.`)
    return
  }
  const ids = s.resolveAll(asked, n, what)
  const label = typeof change.label === 'string' && change.label.trim() ? { label: change.label.trim().slice(0, 40) } : {}
  if (ids.length) s.views.push({ change: n, what, ids, how, ...label })
}

function compileMoveInto(s, change, n, what) {
  const asked = idsOf(change)
  if (!asked.length) {
    s.problem(n, what, 'move needs "ids" to put into the frame.')
    return
  }
  const into = frameNamed(s, change, n, what)
  if (!into) return
  let layoutItemPatch
  if (Object.prototype.hasOwnProperty.call(change, 'layoutItem')) {
    const parsed = parseLayoutItem(change.layoutItem)
    if (parsed.error) { s.problem(n, what, parsed.error); return }
    layoutItemPatch = parsed.clear ? null : parsed.item
  }
  const targets = s.resolveAll(asked, n, what).filter((id) => id !== into)
  const arrows = targets.filter((id) => s.typeOf(id) === 'arrow')
  if (arrows.length) {
    s.problem(n, what, `arrows follow the items they join; leave ${quoted(arrows)} out of the move.`)
    return
  }
  const index = Number.isInteger(change.index) && change.index >= 0 ? change.index : undefined
  if (!s.intoFrame.has(into)) s.intoFrame.set(into, [])
  targets.forEach((id, i) => {
    const config = { parentId: into, ...(layoutItemPatch !== undefined ? { layoutItem: layoutItemPatch } : {}) }
    const operation = { id: `change-${n}-${id}`, actionType: 'update', params: { id, config } }
    s.emit(operation, n, `move "${id}" into "${into}"`, 'move')
    // The board leaves a locked item where it is, so the frame needs no place for it.
    if (staysPut(s, id)) return
    s.reparented.add(id)
    addToFrame(s, into, { id, size: plannedSize(s.shapes[id]), operation, ...(index !== undefined ? { index: index + i } : {}) })
  })
  s.counts.move += targets.length
}

function compileMoveOut(s, change, n, what) {
  const asked = idsOf(change)
  if (!asked.length) {
    s.problem(n, what, 'move needs "ids" to take out of their frame.')
    return
  }
  const targets = s.resolveAll(asked, n, what)
  for (const id of targets) if (!staysPut(s, id)) s.reparented.add(id)
  if (targets.length) s.emit({ id: `change-${n}`, actionType: 'manipulate', params: { operation: 'style', targets, params: { parentId: null } } }, n, what)
  s.counts.move += targets.length
}

function resolveMoveAnchor(s, change, n, what) {
  const raw = change.anchor ?? change.beside
  if (raw == null || raw === '') return null
  const id = s.resolve(String(raw), n, what)
  return id || false
}

function emitSpatialMove(s, targets, change, n, what) {
  const anchorId = resolveMoveAnchor(s, change, n, what)
  if (anchorId === false) return
  const moving = movable(s, targets)
  // With nothing to move there is no place to find: the board says which items are locked.
  const plan = !moving.length ? { dx: 0, dy: 0 } : planSpatialMove({
    targets: moving,
    shapes: s.shapes,
    anchorId,
    side: change.side,
    viewport: s.viewport,
    deleted: s.deleted,
  })
  if (plan.error) {
    s.problem(n, what, plan.error)
    return
  }
  s.emit({ id: `change-${n}`, actionType: 'manipulate', params: { operation: 'move', targets, params: { dx: plan.dx, dy: plan.dy } } }, n, what)
  if (plan.spot?.note) s.notes.push(plan.spot.note)
  s.counts.move += targets.length
}

/** What a move of a whole mind-map took along: all of it, or all but its locked nodes. Null when every node is locked. */
function mindmapMoveNote(s, { targets, mindmapNodeCount }) {
  const locked = targets.filter((id) => s.typeOf(id) === 'mindnode' && staysPut(s, id)).length
  if (!locked) return `Moved all ${mindmapNodeCount} nodes of the mind-map together so its layout stayed intact.`
  return locked < mindmapNodeCount ? `Moved ${mindmapNodeCount - locked} of the mind-map's ${mindmapNodeCount} nodes together; the locked ones stayed.` : null
}

/** Says when a move took more than it named: a whole mind-map, or a whole group (a locked group stays). */
function noteMoveExpansion(s, expanded) {
  const mapNote = expanded.expandedMindmapCount > 0 ? mindmapMoveNote(s, expanded) : null
  if (mapNote) s.notes.push(mapNote)
  if (expanded.expandedGroupCount > 0 && expanded.targets.some((id) => s.typeOf(id) === 'group' && !staysPut(s, id))) {
    s.notes.push('Moved the whole group together (its items stay grouped). To move one item on its own, ungroup it first.')
  }
}

export function compileMove(s, change, n, what) {
  if (intoOf(change)) return compileMoveInto(s, change, n, what)
  if (outOfFrame(change)) return compileMoveOut(s, change, n, what)
  const asked = idsOf(change)
  const params = numbersOf(change, ['x', 'y', 'dx', 'dy'])
  const spatial = Boolean(normalizeSide(change.side) || change.anchor || change.beside)
  if (!asked.length || (!Object.keys(params).length && !spatial)) {
    s.problem(n, what, `move needs ${asked.length ? '' : '"ids" and '}side/anchor (e.g. side: "below", anchor: "<id>"), x,y (where the group's top-left goes), or dx,dy (numbers).`)
    return
  }
  const resolved = s.resolveAll(asked, n, what)
  if (!resolved.length) return
  const expanded = expandMoveTargets(resolved, s.shapes)
  if (expanded.error) {
    s.problem(n, what, expanded.error)
    return
  }
  noteMoveExpansion(s, expanded)
  if (spatial) return emitSpatialMove(s, expanded.targets, change, n, what)
  s.emit({ id: `change-${n}`, actionType: 'manipulate', params: { operation: 'move', targets: expanded.targets, params } }, n, what)
  s.counts.move += expanded.targets.length
}

export function compileDistribute(s, change, n, what) {
  const asked = idsOf(change)
  const axis = String(change.axis || change.direction || 'horizontal').toLowerCase()
  const along = { horizontal: 'horizontal', x: 'horizontal', row: 'horizontal', vertical: 'vertical', y: 'vertical', column: 'vertical' }[axis]
  if (!along) {
    s.problem(n, what, `axis "${change.axis}" is not horizontal or vertical.`)
    return
  }
  if (asked.length < 3) {
    s.problem(n, what, 'distribute needs 3 or more ids: it evens the gaps between them.')
    return
  }
  const targets = s.resolveAll(asked, n, what)
  if (targets.length < 3) return
  s.emit({ id: `change-${n}`, actionType: 'manipulate', params: { operation: 'distribute', targets, params: { axis: along, ...(finite(change.gap) !== undefined ? { spacing: change.gap } : {}) } } }, n, what)
  s.counts.move += targets.length
}

/** The edge an arrange lines up, null when it names none, false after naming the problem. */
function arrangeAlign(s, change, n, what) {
  if (change.align == null || change.align === '') return null
  const lineUp = alignWord(change.align)
  const fits = change.layout === 'row' ? ROW_ALIGNS : change.layout === 'column' ? COLUMN_ALIGNS : null
  if (lineUp && fits && fits.has(lineUp)) return lineUp
  s.problem(n, what, fits
    ? `align "${change.align}" does not fit a ${change.layout}: use ${[...fits].join(', ')}.`
    : 'align on arrange is for a row or a column. For a grid, arrange it, then send an align change for the items to line up.')
  return false
}

function emitArrange(s, change, n, what, targets, lineUp) {
  const origin = numbersOf(change, ['x', 'y'])
  // A locked item stays, so the row starts at the first one that moves, and the grid is as wide as those need.
  const moving = movable(s, targets)
  if (Object.keys(origin).length) {
    s.emit({ id: `change-${n}-origin`, actionType: 'manipulate', params: { operation: 'move', targets: [moving[0] ?? targets[0]], params: origin } }, n, what)
  }
  const layout = ['grid', 'row', 'column'].includes(change.layout) ? change.layout : 'grid'
  s.emit({
    id: `change-${n}`,
    actionType: 'manipulate',
    params: {
      operation: 'layout',
      targets,
      params: {
        layout,
        columns: Math.max(1, Math.round(finite(change.columns) ?? Math.ceil(Math.sqrt(moving.length)))),
        gap: Math.max(0, finite(change.gap) ?? PLACE_GAP),
      },
    },
  }, n, what)
  // The layout lines up tops (row) or lefts (column); another edge is lined
  // up after it, from the real sizes, keeping the spacing it just made.
  if (lineUp && targets.length > 1 && lineUp !== 'top' && lineUp !== 'left') {
    s.emit({ id: `change-${n}-align`, actionType: 'manipulate', params: { operation: 'align', targets, params: { alignment: lineUp } } }, n, what)
  }
}

export function compileArrange(s, change, n, what) {
  const asked = idsOf(change)
  if (!asked.length) {
    s.problem(n, what, 'arrange needs "ids", in reading order.')
    return
  }
  if (change.layout != null && !['grid', 'row', 'column'].includes(change.layout)) {
    s.problem(n, what, `layout "${change.layout}" is not one of grid, row, column.`)
    return
  }
  const lineUp = arrangeAlign(s, change, n, what)
  if (lineUp === false) return
  const targets = s.resolveAll(asked, n, what)
  if (!targets.length) return
  emitArrange(s, change, n, what, targets, lineUp)
  for (const id of targets) s.arranged.add(id)
  s.counts.move += targets.length
}

export function compileAlign(s, change, n, what) {
  const asked = idsOf(change)
  const said = change.align ?? change.alignment ?? change.edge
  const alignment = alignWord(said)
  if (!alignment) {
    s.problem(n, what, said == null || said === '' ? `align needs "align": one of ${ALIGNS.join(', ')}.` : `align "${said}" is not one of ${ALIGNS.join(', ')}.`)
    return
  }
  if (asked.length < 2) {
    s.problem(n, what, 'align needs 2 or more ids: it lines items up with each other. To move one item, use move.')
    return
  }
  const targets = s.resolveAll(asked, n, what)
  if (targets.length < 2) return
  s.emit({ id: `change-${n}`, actionType: 'manipulate', params: { operation: 'align', targets, params: { alignment } } }, n, what)
  s.counts.move += targets.length
}

function arrowConfig(change, id, from, to, fromShape, style, { fromAnchor = null, toAnchor = null } = {}) {
  return {
    id,
    x: fromShape?.x ?? 0,
    y: fromShape?.y ?? 0,
    startBinding: { shapeId: from, ...(fromAnchor ? { anchor: fromAnchor } : {}) },
    endBinding: { shapeId: to, ...(toAnchor ? { anchor: toAnchor } : {}) },
    ...(change.label ? { label: String(change.label) } : {}),
    color: change.color || 'black',
    // 1px unless asked: the canvas draws an arrow with no width at 4px, too heavy for a diagram.
    strokeWidth: finite(change.strokeWidth) ?? EM_ARROW_STROKE_WIDTH,
    arrowheadEnd: 'arrow',
    ...style,
  }
}

/**
 * A connect that draws a deleted arrow again: the arrow stays, bound to the
 * same ends, and takes what a new one would have (label, colour, line, heads, anchors).
 */
function updateKeptArrow(s, change, n, what, style, { from, to, fromAnchor = null, toAnchor = null } = {}) {
  const id = s.kept.get(n)
  const config = {
    label: change.label ? String(change.label) : '',
    color: change.color || 'black',
    ...(finite(change.strokeWidth) !== undefined ? { strokeWidth: change.strokeWidth } : {}),
    arrowheadEnd: 'arrow',
    arrowheadStart: 'none',
    ...(from ? { startBinding: { shapeId: from, ...(fromAnchor ? { anchor: fromAnchor } : {}) } } : {}),
    ...(to ? { endBinding: { shapeId: to, ...(toAnchor ? { anchor: toAnchor } : {}) } } : {}),
    ...style,
  }
  s.emit({ id: `change-${n}`, actionType: 'update', params: { id, config } }, n, what, 'update')
  s.counts.update += 1
}

export function compileConnect(s, change, n, what) {
  if (!change.from || !change.to) {
    s.problem(n, what, 'connect needs "from" and "to" (ids or refs).')
    return
  }
  const line = arrowStyleOf(change)
  if (line.error) {
    s.problem(n, what, line.error)
    return
  }
  const fromA = normalizeConnectAnchor(change.fromAnchor, 'fromAnchor')
  const toA = normalizeConnectAnchor(change.toAnchor, 'toAnchor')
  if (fromA.error || toA.error) {
    s.problem(n, what, fromA.error || toA.error)
    return
  }
  const ends = [change.from, change.to].map(String).map((id) => s.resolve(id))
  const resolved = s.resolveAll(ends, n, what)
  if (resolved.length < 2) return
  const [from, to] = ends
  if (s.kept.has(n)) {
    updateKeptArrow(s, change, n, what, line.style, { from, to, fromAnchor: fromA.anchor, toAnchor: toA.anchor })
    return
  }
  const id = s.newId()
  s.createdIds.add(id)
  s.emit({ id: `change-${n}`, actionType: 'create', params: { type: 'arrow', config: arrowConfig(change, id, from, to, s.shapes[from], line.style, { fromAnchor: fromA.anchor, toAnchor: toA.anchor }) } }, n, what)
  s.createdTypes.set(id, 'arrow')
  s.created.push({ id, type: 'arrow', from, to })
  s.counts.connect += 1
}

/** The items to delete, and the captions under any picture among them: a caption has no use without its picture. A locked picture stays, so its caption does too, and a locked caption stays. */
function withCaptions(s, ids) {
  const out = [...ids]
  for (const id of ids) {
    if (s.typeOf(id) !== 'image' || staysPut(s, id)) continue
    const taken = new Set([...out, ...s.deleted])
    for (const caption of captionsOfImage(s.shapes, id, taken).filter((each) => !staysPut(s, each))) {
      out.push(caption)
      s.notes.push(`The caption "${caption}" under the picture "${id}" was deleted with it.`)
    }
  }
  return out
}

export function compileDelete(s, change, n, what) {
  const asked = idsOf(change)
  if (!asked.length) {
    s.problem(n, what, 'delete needs "id" or "ids".')
    return
  }
  const named = s.resolveAll(asked, n, what).filter((id) => !s.keptIds.has(id))
  const targets = withCaptions(s, named)
  if (targets.length) s.emit({ id: `change-${n}`, actionType: 'manipulate', params: { operation: 'delete', targets } }, n, what)
  // A locked item stays on the board: the rest of the list still finds it, and its place is taken.
  for (const id of targets.filter((each) => !staysPut(s, each))) {
    s.deleted.add(id)
    s.deletedAt.set(id, n)
  }
  s.counts.delete += targets.length
}
