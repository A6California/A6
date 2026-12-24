/**
 * change_board — changes to a board as one list. The list is checked whole,
 * then its board steps go out as one batch: one undo step on an open board,
 * none on a closed one. Edits to part of a text run after the batch. Both Em
 * profiles (src/runtime/em-profiles.js) and outside agents (src/runtime/mcp.js)
 * are offered it.
 *
 * The model says what should change. This file and its helpers under
 * change-board/ decide how: ids for new items, where unplaced items go,
 * what a type means on the board.
 */

import { snugNoteBoxes } from './changeBoardLook.js'
import { compileGroup, compileUngroup, fitNewGroups } from './changeBoardGroups.js'
import { compileDuplicate, placeCopiedContents } from './changeBoardDuplicate.js'
import { compileCompose } from './changeBoardCompose.js'
import { HOST_TYPES, LOOK_KEYS, MAX_CHANGES, OPS, OP_ALIASES, addToFrame, documentBody, idsOf, opOf } from './change-board/constants.js'
import { schema } from './change-board/schema.js'
import { describeChange, idHint, keptArrows, readChangeArgs, refusal } from './change-board/args.js'
import { besideGridOrigin, fillFrames, freeGridOrigin, insideFrameGrid, moveOffWhatIsThere, placeHosts, placeUnplaced, sizeNewFrames, spaceHandPlaced } from './change-board/placement.js'
import { compileCreate, createPlace } from './change-board/compileCreate.js'
import { compileUpdate } from './change-board/compileUpdate.js'
import { compileAlign, compileArrange, compileConnect, compileDelete, compileDistribute, compileMove, compileShow } from './change-board/compileOps.js'
import { targetId } from './boardJournal.js'
import { compileOptions, executeCompiledChanges, styleCardsForComposes } from './change-board/execute.js'

export {
  MAX_CHANGES,
  LOOK_KEYS,
  schema,
  insideFrameGrid,
  documentBody,
  freeGridOrigin,
  besideGridOrigin,
  readChangeArgs,
  opOf,
  keptArrows,
}

/**
 * What compileChanges keeps while it reads a change list: the batch so far,
 * what the list made and deleted, and the problems found. The small helpers
 * on it read and add to that state.
 */
function compileState(changes, shapes, newId, viewport = null, imageSources = {}, board = {}) {
  const kept = keptArrows(changes, shapes)
  const s = {
    shapes,
    // compose reads the whole board state and the saved style cards (changeBoardCompose.js).
    storeState: board.storeState || null,
    styleCards: board.styleCards || {},
    contentBounds: board.contentBounds || null,
    imageSources,
    viewport,
    newId,
    kept,
    keptIds: new Set(kept.values()),
    refs: new Map(),
    createdIds: new Set(),
    createdTypes: new Map(),
    deleted: new Set(),
    deletedAt: new Map(),
    laterRefs: new Map(),
    operations: [],
    about: [],
    created: [],
    unplaced: [],
    handPlaced: [],
    // Ids an arrange in this call lays out: the placing passes leave their layout alone.
    arranged: new Set(),
    // Notes made in this call that were given a box of their own size.
    newNotes: [],
    // Items going into a frame, by frame id, in list order: { id, size, operation?, index? }.
    intoFrame: new Map(),
    createdFrames: new Map(),
    // Post-batch auto-layout per frame id (created or updated in this call).
    frameLayouts: new Map(),
    // Existing shapes whose parentId changes in this call (moved into another frame or out to board).
    reparented: new Set(),
    // What copied frames and groups hold: placed inside the copy once it has its place.
    copiedContents: [],
    // Copies of locked items: the copy is locked as well.
    lockedCopies: new Set(),
    notes: [],
    counts: { create: 0, update: 0, move: 0, connect: 0, delete: 0 },
    // Every problem, so the answer can name them all at once.
    problems: [],
    // Run after the board list: part-of-text edits, then what to show the person.
    textEdits: [],
    views: [],
  }
  for (const [index, change] of changes.entries()) {
    if (change?.ref != null && change.ref !== '') s.laterRefs.set(String(change.ref), index + 1)
  }
  // `counted`: the count this step's items went into, for a step whose id does not say (lockedItems.js).
  s.emit = (operation, n, what, counted = null) => {
    s.operations.push(operation)
    s.about.push({ change: n, what, ...(counted ? { counted } : {}) })
  }
  s.problem = (n, what, text, extra = {}) => s.problems.push({ change: n, what, problem: text, ...extra })
  s.resolve = (id) => s.refs.get(String(id)) || targetId(shapes, String(id))
  s.typeOf = (id) => shapes[id]?.type ?? s.createdTypes.get(id)
  s.isHost = (id) => HOST_TYPES.has(s.typeOf(id))
  s.known = (id) => (s.createdIds.has(id) || Boolean(shapes[id])) && !s.deleted.has(id)
  s.hint = (id) => idHint(id, s)
  s.createPlace = (change, n, what) => createPlace(s, change, n, what)
  s.addToFrame = (frameId, item) => addToFrame(s, frameId, item)
  s.resolveAll = (ids, n, what) => ids.map((id) => s.resolve(id)).filter((id) => {
    if (s.known(id)) return true
    s.problem(n, what, `"${id}" is not on the board: ${s.hint(id)}.`, { missing: id })
    return false
  })
  return s
}

const COMPILERS = {
  create: compileCreate,
  compose: compileCompose,
  duplicate: (s, change, n, what) => compileDuplicate(s, change, n, what, idsOf(change)),
  update: compileUpdate,
  show: compileShow,
  move: compileMove,
  distribute: compileDistribute,
  arrange: compileArrange,
  align: compileAlign,
  connect: compileConnect,
  group: (s, change, n, what) => compileGroup(s, change, n, what, idsOf(change)),
  ungroup: (s, change, n, what) => compileUngroup(s, change, n, what, idsOf(change)),
  delete: compileDelete,
}

/** Reads one change of the list into the batch, or names its problem. */
function compileOne(s, change, n) {
  if (!change || typeof change !== 'object' || Array.isArray(change)) {
    s.problem(n, 'not a change', 'each change is an object with an "op", e.g. { "op": "update", "id": "<id>", "text": "…" }.')
    return
  }
  const said = String(change.op || change.operation || '').toLowerCase()
  const op = OP_ALIASES[said] || said
  const what = describeChange(change, op)
  for (const ref of s.refs.keys()) s.laterRefs.delete(ref)
  const compile = Object.hasOwn(COMPILERS, op) ? COMPILERS[op] : null
  if (!compile) {
    s.problem(n, what, said ? `unknown op "${said}". Use ${OPS.join(', ')}.` : `no "op". Use ${OPS.join(', ')}.`)
    return
  }
  compile(s, change, n, what, said)
}

/**
 * Turn the change list into one batch for the board. Pure: no board calls.
 * Returns { operations, created, counts, about } or { error, problems }.
 * Every problem in the list is reported at once, so one retry can fix them all.
 */
export function compileChanges(rawArgs = {}, { shapes = {}, viewport = null, imageSources = {}, newId = () => `em-${Math.random().toString(36).slice(2, 10)}`, ...board } = {}) {
  const read = readChangeArgs(rawArgs)
  if (read.error) return read
  const { changes } = read
  if (changes.length > MAX_CHANGES) return { error: `Nothing was changed: ${changes.length} changes in one call; the limit is ${MAX_CHANGES}. Split the work into calls of ${MAX_CHANGES} or fewer.`, code: 'too_many' }

  // board: what compose reads, storeState, styleCards and contentBounds.
  const s = compileState(changes, shapes, newId, viewport, imageSources, board)
  for (const [index, change] of changes.entries()) compileOne(s, change, index + 1)
  if (s.problems.length) return refusal(s.problems, changes.length)

  snugNoteBoxes(s.newNotes)
  spaceHandPlaced(s)
  moveOffWhatIsThere(s)
  sizeNewFrames(s)
  // A frame that gets new items is placed on its own: a shared layout would
  // move it from under them.
  const hosts = s.unplaced.filter((item) => s.intoFrame.has(item.operation.params.config.id))
  for (const host of hosts) s.unplaced.splice(s.unplaced.indexOf(host), 1)
  const placedRects = placeUnplaced(s, viewport)
  placeHosts(s, hosts, placedRects, viewport)
  fillFrames(s)
  placeCopiedContents(s)
  fitNewGroups(s)

  return { operations: s.operations, created: s.created, counts: s.counts, notes: [...read.notes, ...s.notes], about: s.about, textEdits: s.textEdits, views: s.views, moved: [...s.reparented].filter((id) => !s.createdIds.has(id) && !s.deleted.has(id)), ...(s.composedNames ? { names: s.composedNames } : {}) }
}

export async function handler(args, ctx) {
  const state = ctx.getStoreState?.() || { shapes: {} }
  const styleCards = await styleCardsForComposes(args, ctx)
  const compiled = compileChanges(args, compileOptions(state, ctx, styleCards))
  if (compiled.error) return { ...compiled, confirmed: false, applied: 0 }
  return executeCompiledChanges(compiled, args, ctx)
}
