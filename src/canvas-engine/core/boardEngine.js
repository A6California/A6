/**
 * The board engine: apply a batch of steps to a board, with no window.
 *
 *   applyBoardBatch(board, batch, env) -> { board, receipt, inverse, notes, results }
 *   revertBoardBatch(board, inverse) -> the board as it was
 *
 * A board here is plain data: { shapes, currentPageId, selectedIds,
 * activeGroupId }, the part of the store's state that says what is on the
 * board. The engine never changes the board it is given. It returns the next
 * one, the step-by-step receipt, and what it takes to put the board back.
 * `notes` is what the window's lesson log is told after a style step (the
 * props Em set, and the words the board did not take) and the new images the
 * window may want to describe. The engine keeps no log of its own.
 *
 * `env` is what only the place the engine runs in can give. `env.fitNote`
 * fits a note's box to its text: the window measures with a canvas, and
 * without one the engine estimates (noteContentFitCore.js).
 * `env.measureNodeSize` is the same for the box a mind map label needs
 * (mindmap/measureCore.js). `env.assets` is the window's map of stored
 * pictures, by asset id. `env.journal` is what a journal started here begins
 * with: the board's older notes and its box.
 *
 * Both the open-board window writer (src/services/canvas-actions/batchActions.js,
 * engineCommit.js) and the closed-board file writer
 * (src/runtime/closed-board-write.js) run batches through this engine. Human
 * operations also share its container helpers (`withItemsInside` in
 * core/store.js and mindmap/treeEdges.js; `alignedBoard` and `distributedBoard`
 * in rendering/contextMenuActions.js). `boardEngine.compare.test.js` guards
 * parity against the pre-engine window reference in
 * test/support/windowBatchBeforeEngine.js.
 *
 * ENGINE_STEPS lists the steps the engine applies. A step outside that list is
 * refused with a receipt that says so. Steps run in order: a refused step
 * leaves its own changes unapplied, a step that fails part-way keeps what it
 * already wrote, and later steps still run.
 *
 * It is board core: no React, no store, no page. Drawing a diagram, measuring
 * text and the checks on the rendered result stay in the window.
 */
import { MANIPULATIONS, MINDMAP_STEP_ACTIONS } from './boardSteps.js'
import { applyShapeDeletes, applyShapePatches, applyShapeRestores, newShapeOn, shapesBroughtToFront } from './boardRules.js'
import { normalizeNativeShape, restUpdatePatch } from './boardRead.js'
import { applyPropsUpdate, toNativeShape, withAgentArrowBox } from './boardWrite.js'
import { MINDNODE_GENERIC_CREATE_ERROR, buildShapeFromConfig, imageCreateRefusal, isRawMindnodeCreateType } from './boardCreate.js'
import { buildChildIndex, getAncestorIds, isGroup } from './groups.js'
import { carriedBy, heldByLock, isLocked, lockStops, lockedError, lockedIdRefusal, lockedLeftInside, lockedSetFree, splitLocked } from './boardLocks.js'
import { placedShapeCopy } from './shapeCopy.js'
import { asDrawn, keepingOwners } from './ownership.js'
import { missingGroupReason } from '../utils/imageSrcProblem.js'
import { applyStyleSteps } from './boardStyle.js'
import { applyUpdateStep } from './boardUpdate.js'
import { estimatedNoteFit } from '../utils/noteContentFitCore.js'
import { findJournal, isJournalStep, newJournal, propsWithMore } from '../utils/writtenShapes.js'
import { alignShapes, distributeShapes, layoutShapes } from '../layout/arrangeShapes.js'
import { getMapNodes } from '../mindmap/graphCore.js'
import { applyMindmapAction } from '../mindmap/mapActions.js'
import { mapOnBoard } from '../mindmap/mapBoard.js'

/** The steps the engine applies, by their plain name (boardSteps.stepName). */
export const ENGINE_STEPS = Object.freeze(['move', 'delete', 'bringToFront', 'align', 'distribute', 'layout', 'style', 'update', 'create', 'render', 'mindmap'])

const uniqueIds = (ids) => [...new Set((ids || []).filter(Boolean))]

/** The board with a change from the shape rules merged in. */
const boardWith = (board, change) => (change === board ? board : { ...board, ...change })

/** The shapes on the current page, lowest in the stack first. */
export function pageShapes(board) {
  return Object.values(board.shapes)
    .filter((shape) => shape.pageId === board.currentPageId)
    .sort((a, b) => a.zIndex - b.zIndex)
}

/**
 * The targets and everything inside them, through nested frames and groups,
 * lowest in the stack first. A target may be on another page than the open
 * one: its own page says what is in it. A locked item inside is left out, with
 * what it holds. This is what goes when the targets are deleted, by Em
 * (applyDelete) and by the person (deleteWithContents in core/store.js).
 */
export function withItemsInside(board, targets = []) {
  const { shapes } = board
  const ids = uniqueIds(targets)
  const pageOf = (id) => shapes[id]?.pageId ?? board.currentPageId
  const index = buildChildIndex(shapes)
  for (let i = 0; i < ids.length; i += 1) {
    const inside = (index.get(ids[i]) || []).filter((child) => child.pageId === pageOf(ids[i]))
    for (const child of inside.sort((a, b) => a.zIndex - b.zIndex)) {
      if (!isLocked(child) && !ids.includes(child.id)) ids.push(child.id)
    }
  }
  return ids
}

/** One shape moved to a new x and y. A value left out stays as it is. */
function placed(board, id, { x, y }) {
  const patch = { id }
  if (x !== undefined) patch.x = x
  if (y !== undefined) patch.y = y
  return boardWith(board, applyShapePatches(board, [patch]))
}

// ── move ──────────────────────────────────────────────────────────────────────

/** A move that names a place (x, y, toX or toY) rather than only a distance. */
function moveNamesPlace(p) {
  return p.x !== undefined || p.y !== undefined || p.toX != null || p.toY != null
}

/** Several targets sent to a place move as one block: its top-left corner lands there. */
function moveAsBlock(board, targets, p) {
  const boxes = targets.map((id) => board.shapes[id]).filter(Boolean)
  if (!boxes.length) return board
  const minX = Math.min(...boxes.map((box) => box.x))
  const minY = Math.min(...boxes.map((box) => box.y))
  const dx = (p.x ?? p.toX ?? minX) - minX
  const dy = (p.y ?? p.toY ?? minY) - minY
  let next = board
  for (const id of targets) {
    const shape = next.shapes[id]
    if (shape) next = placed(next, id, { x: (shape.x || 0) + dx, y: (shape.y || 0) + dy })
  }
  return next
}

/** Where one shape moving on its own goes: to x,y, else by dx,dy, else to toX,toY. Null when the move names nothing. */
function placeForMoveAlone(shape, p) {
  if (p.x !== undefined || p.y !== undefined) return { x: p.x ?? shape.x, y: p.y ?? shape.y }
  if (p.dx !== undefined || p.dy !== undefined) return { x: (shape.x || 0) + (p.dx || 0), y: (shape.y || 0) + (p.dy || 0) }
  if (p.toX != null || p.toY != null) return { x: p.toX ?? shape.x, y: p.toY ?? shape.y }
  return null
}

function moveEachAlone(board, targets, p) {
  let next = board
  for (const id of targets) {
    const shape = next.shapes[id]
    const place = shape ? placeForMoveAlone(shape, p) : null
    if (place) next = placed(next, id, place)
  }
  return next
}

/**
 * Shift what goes along with one moved frame (carriedBy in boardLocks.js) by
 * the frame's move, from where each item is on the board `from`. A group on
 * the way is not shifted itself: its box follows its items, and moving it
 * would carry them again.
 */
function carryItemsOf(board, from, frameId, { dx, dy, index, moved }) {
  let next = board
  for (const { id } of carriedBy(board.shapes, frameId, { index, skip: moved })) {
    if (isGroup(board.shapes[id]) && index.has(id)) continue
    const was = from.shapes[id]
    next = placed(next, id, { x: (was.x || 0) + dx, y: (was.y || 0) + dy })
  }
  return next
}

/** The targets a move has to move itself: an item inside a group that is also a target goes with the group. */
function notCarriedByTarget(board, targets) {
  const groups = new Set(targets.filter((id) => isGroup(board.shapes[id])))
  return groups.size ? targets.filter((id) => !getAncestorIds(board.shapes, id).some((above) => groups.has(above))) : targets
}

/**
 * Run a step that moves targets, then bring what is inside the moved frames
 * along, through nested ones. An item that was itself a target keeps the place
 * its own move gave it. A moved group is left alone here: the shape rules
 * carry its items with it (carryGroupMoves in boardRules.js). They carry a
 * frame in that group and the frame's items too, so those are placed from where
 * they were before the step, not moved on from where the group took them.
 */
function movingWithItemsInside(board, targets, run) {
  const ran = run(board)
  if (ran === board) return board
  let next = ran
  const onTheirOwn = new Set(notCarriedByTarget(board, targets))
  const index = buildChildIndex(next.shapes)
  const moved = new Set(uniqueIds(targets))
  for (const id of moved) {
    const was = board.shapes[id]
    const now = next.shapes[id]
    if (!was || !now || isGroup(now) || !index.has(id)) continue
    const dx = (now.x || 0) - (was.x || 0)
    const dy = (now.y || 0) - (was.y || 0)
    if (dx || dy) next = carryItemsOf(next, onTheirOwn.has(id) ? ran : board, id, { dx, dy, index, moved })
  }
  return next
}

function applyMove(board, targets, p) {
  const movers = notCarriedByTarget(board, targets)
  const move = (from) => (moveNamesPlace(p) && targets.length > 1 ? moveAsBlock(from, movers, p) : moveEachAlone(from, movers, p))
  return {
    board: movingWithItemsInside(board, targets, move),
    result: { action: 'move', count: targets.length, manipulatedIds: targets, success: true },
  }
}

// ── align, distribute, layout ─────────────────────────────────────────────────
//
// The arrange code (layout/arrangeShapes.js) works out where each item goes.
// It asks an editor for the shapes and hands back a list of updates. Here the
// editor is a reader over the plain board, and the updates are then applied by
// the shape rules, one at a time, as the window does.

function shapeBox(shape) {
  if (!shape) return null
  const { x, y, w, h } = shape
  return { x, y, w, h, width: w, height: h, maxX: x + w, maxY: y + h, minX: x, minY: y }
}

function boardReader(board) {
  const updates = []
  return {
    updates,
    getCurrentPageShapes: () => pageShapes(board).map(normalizeNativeShape),
    getShape: (id) => (board.shapes[id] ? normalizeNativeShape(board.shapes[id]) : undefined),
    getShapePageBounds: (id) => shapeBox(board.shapes[id]),
    updateShapes: (list) => updates.push(...list),
  }
}

/** One update from the arrange code as a patch for the shape rules. Only an arrow or line carries props here: its ends, which the rules merge in. */
function arrangePatch(shape, { id, props, ...rest }) {
  const patch = { ...restUpdatePatch(rest), id }
  if (!props) return patch
  if (shape.type !== 'arrow' && shape.type !== 'line') throw new Error(`The board engine cannot arrange the props of a ${shape.type} yet.`)
  return { ...patch, props }
}

function arranged(board, arrange) {
  const reader = boardReader(board)
  arrange(reader)
  let next = board
  for (const update of reader.updates) {
    const shape = update?.id ? next.shapes[update.id] : null
    if (shape) next = boardWith(next, applyShapePatches(next, [arrangePatch(shape, update)]))
  }
  return next
}

/** The ids the arrange code moves: a locked item stays where it is, or goes with a target that holds it. */
const notLocked = (board, ids) => ids.filter((id) => !isLocked(board.shapes[id]))

/**
 * The board after `ids` are lined up. Em's align step and the person's menu
 * both call this, so what is inside a moved frame comes along either way, and
 * a locked item stays where it is either way.
 */
export function alignedBoard(board, ids, alignment) {
  if (!alignment) return board
  const free = notLocked(board, ids)
  return movingWithItemsInside(board, free, (from) => arranged(from, (reader) => alignShapes(reader, free, alignment)))
}

/** The board after `ids` are spaced out along an axis. For Em's distribute step and the person's menu, as alignedBoard. */
export function distributedBoard(board, ids, axis, spacing) {
  const free = notLocked(board, ids)
  return movingWithItemsInside(board, free, (from) => arranged(from, (reader) => distributeShapes(reader, free, axis || 'horizontal', spacing)))
}

function applyAlign(board, targets, p) {
  return {
    board: alignedBoard(board, targets, p.alignment),
    result: { action: 'align', count: targets.length, manipulatedIds: targets, success: true },
  }
}

function applyDistribute(board, targets, p) {
  return {
    board: distributedBoard(board, targets, p.axis, p.spacing),
    result: { action: 'distribute', count: targets.length, manipulatedIds: targets, success: true },
  }
}

function applyLayout(board, targets, p) {
  const options = { layout: p.layout ?? 'grid', columns: p.columns ?? 3, gap: p.gap ?? 40 }
  const run = (from) => arranged(from, (reader) => layoutShapes(reader, targets, options))
  return {
    board: movingWithItemsInside(board, targets, run),
    result: { action: 'layout', count: targets.length, manipulatedIds: targets, success: true },
  }
}

// ── style ─────────────────────────────────────────────────────────────────────
//
// The style steps (boardStyle.js) read a shape, write a patch, then read the
// shape again to see what the board took. Here they read and write a board
// that is replaced after each patch, and the two things the window tells its
// lesson log are collected as notes.

/** One style patch as the change the shape rules apply, as the window's adapter makes it. */
function stylePatch(existing, id, { props, ...rest }) {
  const patch = restUpdatePatch(rest)
  if (props) applyPropsUpdate(existing, props, patch)
  return { ...patch, id }
}

/** One patch written to a board, as the window's adapter writes it. A shape that is not there is left alone. */
function patched(board, id, patch) {
  const existing = board.shapes[id]
  return existing ? boardWith(board, applyShapePatches(board, [stylePatch(existing, id, patch)])) : board
}

/** A board the style and update steps read as they go: `at.board` is replaced after each write. */
function liveBoard(board) {
  const at = { board }
  const editor = {
    getShape: (id) => (at.board.shapes[id] ? normalizeNativeShape(at.board.shapes[id]) : undefined),
    getShapePageBounds: (id) => shapeBox(at.board.shapes[id]),
  }
  return { at, editor }
}

const notedIgnoredWords = (notes) => (ignored, typeOf) => notes.ignoredWords.push(...ignored.map((item) => ({ ...item, type: typeOf(item.id) })))

function applyStyle(board, targets, p, { notes }) {
  const { at, editor } = liveBoard(board)
  const effects = {
    write: (_editor, id, patch) => { at.board = patched(at.board, id, patch) },
    markEdit: (id, props) => notes.emEdits.push({ id, props }),
    recordIgnored: notedIgnoredWords(notes),
  }
  const result = applyStyleSteps(editor, targets, p, { effects })
  return { board: at.board, result }
}

// ── update ────────────────────────────────────────────────────────────────────

/** One shape updated from a config. A frame that moves brings along what is inside it, as the shape rules do for a group. */
function writeUpdate(board, params, { notes, env }) {
  const { at, editor } = liveBoard(board)
  const effects = {
    fitNote: env.fitNote,
    write: (_editor, id, updates) => { at.board = movingWithItemsInside(at.board, [id], (from) => patched(from, id, updates)) },
    recordIgnored: notedIgnoredWords(notes),
  }
  const result = applyUpdateStep(editor, params, effects)
  return { board: at.board, result }
}

function applyUpdate(board, stepParams, context) {
  const params = stepParams || {}
  const run = () => writeUpdate(board, params, context)
  return leavingLocked(board, 'update', [params.id || params.config?.id], run)
}

// ── create ────────────────────────────────────────────────────────────────────

const createRefused = (board, error) => ({ board, result: { action: 'create', success: false, error, createdIds: [] } })

/** Shape data put on the board by the shape rules: a new id where none is given, on top of the page, inside its frame or group. */
function added(board, shapeData, stack) {
  const shape = placedInStack(asDrawn(newShapeOn(board, shapeData)), stack)
  return { board: boardWith(board, applyShapeRestores(board, [shape])), id: shape.id, shape }
}

const created = (board, id) => ({ board, result: { action: 'create', success: true, createdIds: [id], id } })

/** The furthest up or down the stack a step may put a new item. Far past it a number has no next one, so nothing could go on top. */
const STACK_LIMIT = 1e9

/** A new item at the place in the stack its step names, if any. Whole numbers only: the browser ignores a z-index that is not one. */
const placedInStack = (shape, stack) => (Number.isInteger(stack?.at) && Math.abs(stack.at) <= STACK_LIMIT ? { ...shape, zIndex: stack.at } : shape)

/** A create's answer with the locked items it was drawn around (`stack.kept`), which it left alone. */
function namingKept(board, { board: next, result }, stack) {
  const kept = Array.isArray(stack?.kept) ? stack.kept : []
  const locked = kept.filter((id) => heldByLock(board.shapes, id))
  return { board: next, result: locked.length ? { ...result, locked } : result }
}

/** A create that names copyOf: the item copied whole, to the id and place given. */
function applyCopy(board, config) {
  if (config.parentId && !board.shapes[config.parentId]) return createRefused(board, missingGroupReason(config.parentId))
  const source = board.shapes[config.copyOf]
  if (!source) return createRefused(board, `"${config.copyOf}" is not on the board to copy.`)
  const made = added(board, placedShapeCopy(source, config))
  return created(made.board, made.id)
}

/** Em's words added to the journal the board already has. */
function addedToJournal(board, journal, content) {
  return leavingLocked(board, 'update', [journal.id], () => ({
    board: patched(board, journal.id, { props: propsWithMore(journal, content) }),
    result: { action: 'create', success: true, createdIds: [], updatedIds: [journal.id], journal: { id: journal.id, started: false } },
  }))
}

/**
 * A create that names the journal. A board has one, so this looks at the board
 * as it is now: the person may have opened the Notes pane since Em last looked.
 */
function applyJournal(board, { content = '' }, { older = '', box } = {}) {
  const journal = findJournal(board.shapes)
  if (journal) return addedToJournal(board, journal, content)
  const made = added(board, newJournal({ content: `${older}${content}`, box }))
  const { result } = created(made.board, made.id)
  return { board: made.board, result: { ...result, journal: { id: made.id, started: true } } }
}

function applyCreate(board, stepParams, context) {
  return isJournalStep({ actionType: 'create', params: stepParams })
    ? applyJournal(board, stepParams.config, context.env.journal)
    : applyNewItem(board, stepParams, context)
}

function applyNewItem(board, stepParams, { notes, env }) {
  const params = stepParams || {}
  const locked = lockedIdRefusal(board.shapes, (params.config || params).id)
  if (locked) return createRefused(board, locked)
  if (params.config?.copyOf) return applyCopy(board, params.config)
  const config = params.config || params
  const type = params.type || config.type || 'note'
  if (isRawMindnodeCreateType(type)) return createRefused(board, MINDNODE_GENERIC_CREATE_ERROR)
  const refusal = imageCreateRefusal({ getShape: (id) => board.shapes[id] }, type, config)
  if (refusal) return createRefused(board, refusal)
  const native = withAgentArrowBox(toNativeShape(buildShapeFromConfig(type, config, env.fitNote), env.assets), board.shapes)
  const made = added(board, native, params.stack)
  if (native.type === 'image' && native.props?.src) notes.newImageIds.push(made.id)
  return namingKept(board, created(made.board, made.id), params.stack)
}

// ── render ────────────────────────────────────────────────────────────────────

/**
 * Drawing a diagram takes a page and takes time, so it is not done here. The
 * step checks its targets are diagrams and leaves `renderLater` on its line of
 * the receipt: the ids to draw, and whether the drawing may resize the shape.
 * Whoever runs the engine draws them and takes the field off.
 */
function applyRender(board, targets, p) {
  const notDiagrams = targets.filter((id) => board.shapes[id]?.type !== 'computed')
  if (notDiagrams.length) return refused(board, 'render', `Not a diagram: ${notDiagrams.join(', ')}`)
  return {
    board,
    result: { action: 'render', success: true, manipulatedIds: [...targets], renderLater: { ids: [...targets], fit: p.fit !== false } },
  }
}

// ── delete, bringToFront ──────────────────────────────────────────────────────

function applyDelete(board, targets) {
  const ids = withItemsInside(board, targets)
  return {
    board: boardWith(board, applyShapeDeletes({ ...board, shapes: lockedSetFree(board.shapes, ids) }, ids)),
    result: { action: 'delete', count: ids.length, deletedIds: ids, success: true },
  }
}

function applyBringToFront(board, targets) {
  return {
    board: { ...board, shapes: shapesBroughtToFront(board, targets) },
    result: { action: 'bringToFront', count: targets.length, manipulatedIds: [...targets], success: true },
  }
}

const APPLY = Object.freeze({
  move: applyMove,
  delete: applyDelete,
  bringToFront: applyBringToFront,
  align: applyAlign,
  distribute: applyDistribute,
  layout: applyLayout,
  style: applyStyle,
  render: applyRender,
})

// ── Locked items ──────────────────────────────────────────────────────────────

/** A step's answer with the locked items it left alone named: `locked`, and any it left inside a frame or group. */
function namingLocked(before, operation, { board, result }, locked) {
  // A style step takes nothing inside a frame along, so it leaves nothing behind.
  const inside = operation === 'style' ? [] : lockedLeftInside(before.shapes, board.shapes, result)
  const all = uniqueIds([...locked, ...inside])
  if (!all.length) return { board, result }
  // The rest of the step went wrong: that is the answer, and the locked ones are named in its words.
  if (result.success === false) return { board, result: { ...result, error: `${result.error.replace(/\.$/, '')}. ${lockedError(all)}` } }
  return { board, result: { ...result, locked: all } }
}

/**
 * Run a step on its targets, without the locked ones when a lock stops it
 * (boardLocks.js). When the locks left nothing to do, the step is not done.
 */
function leavingLocked(board, operation, targets, run) {
  if (!lockStops(operation)) return run(targets)
  const { free, locked } = splitLocked(board.shapes, targets, { moves: MANIPULATIONS[operation]?.moves })
  const applied = !locked.length || free.some((id) => board.shapes[id]) ? run(free) : null
  // An align with one item left has nothing to do. A style step says itself what it did.
  if (locked.length && (!applied || (applied.board === board && operation !== 'style'))) {
    return { board, result: { action: operation, success: false, error: lockedError(locked), locked } }
  }
  return namingLocked(board, operation, applied, locked)
}

// ── One step ──────────────────────────────────────────────────────────────────

function refused(board, action, error) {
  return { board, result: { action, success: false, error } }
}

function applyManipulate(board, params, context) {
  const { operation, targets = [], params: opParams = {} } = params || {}
  if (!Object.hasOwn(MANIPULATIONS, operation)) {
    return refused(board, operation, `Unsupported batch manipulate operation "${operation}"`)
  }
  if (!Object.hasOwn(APPLY, operation)) {
    return refused(board, operation, `The board engine does not apply "${operation}" yet.`)
  }
  const run = (ids) => APPLY[operation](board, ids, opParams, context)
  return leavingLocked(board, operation, targets, run)
}

// ── mindmap ───────────────────────────────────────────────────────────────────

const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** Every string in a value, at any depth. The names of its fields do not count. */
function stringsIn(value, found = new Set()) {
  if (typeof value === 'string') found.add(value)
  else if (value && typeof value === 'object') for (const each of Object.values(value)) stringsIn(each, found)
  return found
}

/**
 * What a mind map step names: every id in its params and its answer. A step that
 * moves a whole map (move_map) names the map, so every node of it is named too.
 */
function namedByMindmapStep(params, answer, { shapes }) {
  const named = stringsIn([params, answer])
  if (params.action === 'move_map') for (const node of getMapNodes(shapes, answer.mapId)) named.add(node.id)
  return named
}

/**
 * A shape without its grid address. The address only restates x and y, and a
 * shape that had none gets one the first time it is placed: a locked node put
 * back where it was gains it, and has not changed.
 */
function withoutGridAddress({ meta, ...rest }) {
  const { gridAddress: _restatesXY, ...others } = meta || {}
  return Object.keys(others).length ? { ...rest, meta: others } : rest
}

/**
 * What a mind map action did, by id, from the boards before and after it.
 * Made and deleted: every item, with the lines and arrows the layout drew or
 * took away. Updated: only the items that changed by value and that the step
 * names (`named`, from namedByMindmapStep). An item the tidy moved that
 * nothing named is left out on purpose: what Em is told of her own moves keeps
 * to what her steps named. A locked node put back in its place did not change.
 */
function mindmapIds({ shapes: was }, { shapes: now }, named) {
  return {
    createdIds: Object.keys(now).filter((id) => !was[id]),
    updatedIds: Object.keys(now).filter((id) => named.has(id) && was[id] && !sameValue(withoutGridAddress(was[id]), withoutGridAddress(now[id]))),
    deletedIds: Object.keys(was).filter((id) => !now[id]),
  }
}

/** Why this is not a mind map action a step can take, or null. */
function mindmapRefusal(action) {
  if (MINDMAP_STEP_ACTIONS.includes(action)) return null
  if (!action) return 'A mindmap step needs an action.'
  if (action === 'read_map') return '"read_map" changes nothing, so it is not a step.'
  return `Unsupported batch mindmap action "${action}"`
}

/**
 * One mind map action (mindmap/mapActions.js). It keeps locked nodes in place
 * and names them itself, so it does not go through leavingLocked. An action
 * that fails may have written a part of its work: the board from before the
 * step is the answer then, so it changes nothing.
 */
function applyMindmap(board, params, { env }) {
  const { action, ...args } = params || {}
  const refusal = mindmapRefusal(action)
  if (refusal) return refused(board, 'mindmap', refusal)
  const at = mapOnBoard(board, env.measureNodeSize)
  const answer = applyMindmapAction(at, action, args)
  const locked = uniqueIds(answer.locked)
  const said = { action: 'mindmap', ...(locked.length ? { locked } : {}), mindmap: answer }
  if (answer.error) return { board, result: { ...said, success: false, error: answer.error } }
  return { board: at.board, result: { ...said, success: true, ...mindmapIds(board, at.board, namedByMindmapStep(params, answer, at.board)) } }
}

function applyStep(board, step, context) {
  const kind = step?.actionType
  if (kind === 'manipulate') return applyManipulate(board, step?.params, context)
  if (kind === 'update') return applyUpdate(board, step?.params, context)
  if (kind === 'create') return applyCreate(board, step?.params, context)
  if (kind === 'mindmap') return applyMindmap(board, step?.params, context)
  return refused(board, kind || 'unknown', `Unsupported batch action "${kind}"`)
}

/** The items on the board a step names to change. One that a delete left there, as it is locked, was not changed. */
function changedBy(step) {
  const { operation, targets, id, config } = step?.params || {}
  if (step?.actionType === 'manipulate') return (operation !== 'delete' && targets) || []
  return step?.actionType === 'update' ? [id || config?.id] : []
}

/** A step applied, with whose work each part it changed is kept up to date (ownership.js). */
function applyOwnedStep(board, step, context) {
  const { board: next, result } = applyStep(board, step, context)
  const shapes = keepingOwners(board.shapes, next.shapes, changedBy(step))
  return { board: shapes === next.shapes ? next : { ...next, shapes }, result }
}

// ── Receipts ──────────────────────────────────────────────────────────────────

/** The per-change words a step's receipt may carry, in their order. */
function receiptExtras(r) {
  const extras = {}
  if (r.confirmed === false) extras.confirmed = false
  if (r.looks) extras.looks = r.looks
  if (r.ignored) extras.ignored = r.ignored
  if (r.locked) extras.locked = r.locked
  if (typeof r.settled === 'boolean') extras.settled = r.settled
  if (r.containment) extras.containment = r.containment
  if (r.renderLater) extras.renderLater = r.renderLater
  if (r.mindmap) extras.mindmap = r.mindmap
  if (r.journal) extras.journal = r.journal
  return extras
}

/** One step's line in a batch receipt. */
function stepReceipt(step, r) {
  return {
    id: step?.id,
    actionType: step?.actionType,
    success: r.success !== false,
    action: r.action,
    createdIds: r.createdIds,
    updatedIds: r.updatedIds,
    manipulatedIds: r.manipulatedIds,
    deletedIds: r.deletedIds,
    error: r.error,
    ...receiptExtras(r),
  }
}

function addStepIds(out, r) {
  out.createdIds.push(...(r.createdIds || []))
  out.updatedIds.push(...(r.updatedIds || []))
  out.manipulatedIds.push(...(r.manipulatedIds || []))
  out.deletedIds.push(...(r.deletedIds || []))
}

/**
 * Add a step's error to the batch, if it has one. True when the step failed.
 * A step that applied but left something asked for off the board is not a
 * failure, and the batch still says so.
 */
function stepFailed(step, result, out) {
  const label = step?.id || step?.actionType || 'unknown'
  if (result.success === false) {
    out.errors.push(result.error || `Batch operation ${label} failed`)
    return true
  }
  if (result.confirmed === false) out.errors.push(result.error || `Batch operation ${label} was not confirmed`)
  return false
}

/** Apply one step and add what it did to the batch's lists. Returns the board after it. */
function runStep(board, step, out) {
  try {
    const { board: next, result } = applyOwnedStep(board, step, out.context)
    out.results.push(result)
    out.operationResults.push(stepReceipt(step, result))
    // A step that fails part-way keeps what it already wrote, as in the window. A mind map step keeps nothing.
    if (stepFailed(step, result, out)) return next
    addStepIds(out, result)
    return next
  } catch (error) {
    const message = error?.message || 'Batch operation failed'
    out.errors.push(message)
    out.results.push({ action: step?.actionType, success: false, error: message })
    out.operationResults.push({ id: step?.id, actionType: step?.actionType, success: false, error: message })
    return board
  }
}

function batchReceipt(batch, operations, out) {
  const applied = out.operationResults.filter((r) => r.success).length
  const confirmedCount = out.operationResults.filter((r) => r.success && r.confirmed !== false).length
  const transactionId = batch.transactionId || batch.id
  return {
    action: 'batch',
    transactionId,
    requested: operations.length,
    applied,
    confirmedCount,
    createdIds: uniqueIds(out.createdIds),
    updatedIds: uniqueIds(out.updatedIds),
    manipulatedIds: uniqueIds(out.manipulatedIds),
    deletedIds: uniqueIds(out.deletedIds),
    operationResults: out.operationResults,
    success: out.errors.length === 0 && confirmedCount === operations.length,
    errors: out.errors,
    warnings: out.warnings,
    undo: { available: applied > 0, transactionId },
  }
}

// ── The batch ─────────────────────────────────────────────────────────────────

/** What it takes to put the board back: each changed shape as it was (null where there was none), the selection and the open group. */
function inverseOf(before, after) {
  const ids = uniqueIds([...Object.keys(before.shapes), ...Object.keys(after.shapes)])
    .filter((id) => before.shapes[id] !== after.shapes[id])
  return {
    shapes: Object.fromEntries(ids.map((id) => [id, before.shapes[id] ?? null])),
    selectedIds: [...before.selectedIds],
    activeGroupId: before.activeGroupId ?? null,
  }
}

/**
 * Apply every step of a batch, in order. A step that is refused leaves the
 * board as it was, a step that fails part-way keeps what it already wrote (a
 * mind map step keeps nothing), and the steps after it still run, as in the
 * window.
 *
 * The receipt has the window's fields, apart from the two the caller adds:
 * durationMs and layoutIntegrity. A render step's line still carries
 * `renderLater`, which the window takes off once it has drawn. `results` holds
 * what each step answered in full, in order, for a caller that applies one
 * step and answers with it.
 *
 * The steps are the list's own `operations`. A list tucked inside it under
 * `batch` is never read: what a caller checked, counted and asked approval for
 * is what is applied.
 */
export function applyBoardBatch(board, batch, env = {}) {
  const source = batch || {}
  const operations = Array.isArray(source.operations) ? source.operations : []
  const out = { errors: [], warnings: [], createdIds: [], updatedIds: [], manipulatedIds: [], deletedIds: [], operationResults: [], results: [], notes: { emEdits: [], ignoredWords: [], newImageIds: [] } }
  out.context = { notes: out.notes, env: { fitNote: estimatedNoteFit.applyNoteContentFit, assets: {}, ...env } }
  let next = board
  for (const step of operations) next = runStep(next, step, out)
  return { board: next, receipt: batchReceipt(source, operations, out), inverse: inverseOf(board, next), notes: out.notes, results: out.results }
}

/** Put the board back as it was before a batch: every shape the batch made, changed or removed, the selection and the open group. */
export function revertBoardBatch(board, inverse) {
  const shapes = { ...board.shapes }
  for (const [id, shape] of Object.entries(inverse?.shapes || {})) {
    if (shape) shapes[id] = shape
    else delete shapes[id]
  }
  return { ...board, shapes, selectedIds: new Set(inverse?.selectedIds || []), activeGroupId: inverse?.activeGroupId ?? null }
}
