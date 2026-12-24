import { buildSceneGraph } from './sceneContract.js'
import { outlineFields } from '../tools/observeCanvas.js'
import { flowOrder, layoutOf, layoutPatches } from '../../../src/canvas-engine/layout/flowLayout.js'
import { isLocked } from '../../../src/canvas-engine/core/boardLocks.js'
import { lintDesign } from '../../../shared/designLint.js'
import { fromA6Shapes } from '../../../shared/designLintAdapters.js'
import { lintSvgGeometry } from '../../../shared/svgGeometryLint.js'
import { findSumProblems } from './boardAmounts.js'
import { isHiddenShape } from '../../../src/canvas-engine/utils/writtenShapes.js'
import { CUT_OFF_KINDS, itemsWithTextCutOff } from '../../../src/canvas-engine/utils/textCutOff.js'

/**
 * A6-586: an edit's receipt carries what the board now holds, so the agent
 * does not spend its next call looking (`observe_canvas`, `see_board`, a
 * glance) just to find where things landed. One builder for both callers:
 * an outside agent over MCP (src/runtime/mcp.js) and Em's own turn
 * (src/runtime/muse.js, through createEditResultTracker below).
 *
 * Built from the board before the call and the board after it, never from the
 * request. An open board is read from its window. For a closed board it is
 * the items the runtime saved (src/runtime/closed-board-change.js), and only
 * the solver below places them. Positions are the ones after the live
 * layouts re-solve: an open board's window waits a frame or two for its layout
 * controller (src/canvas-engine/layout/layoutController.js), then the same
 * solver runs here on the read-back, so a window that had not redrawn yet
 * (a hidden tab) still reports where its layout will put things.
 *
 * Words are observe_canvas's outline words (id, name, type, role, fill,
 * layout, text): one vocabulary for a part.
 *
 * Problems: the design lint (shared/designLint.js) on the same read-back.
 * Only problems this edit made, among the parts it touched: two items that
 * cover each other, an item sticking out of its frame (the frame hides it),
 * text its box cannot show. Em fixes them in her next step, because she knows
 * what was meant; nothing judges the turn for her afterwards.
 *
 * An SVG graphic whose source the edit wrote also gets the SVG geometry lint
 * (shared/svgGeometryLint.js): points that almost meet, a corner a hair off an
 * edge, a line running through an outline shape. Each is named with its
 * numbers, because the picture of the edit is too small to show them.
 */

/**
 * Tools that change the board: every way Em or an outside agent can. Their
 * receipts get `result`, and in Em's turn a later glance reads the board
 * again (src/runtime/em-turn-tools.js landChange). One list, so a tool that
 * changes the board cannot miss the check after it (Em trim, step 5).
 */
export const EDIT_TOOLS = Object.freeze([
  'create_shape',
  'update_shape',
  'delete_shapes',
  'connect_shapes',
  'place',
  'execute_canvas_program',
  'mind_map',
  'edit_shape_content',
  'transform_content',
  'canvas_bash_apply',
  'change_board',
  'create_canvas_image',
  'search_and_create_document',
])

export const RESULT_LIMITS = Object.freeze({ items: 40, boxes: 12, children: 40, deleted: 40, childText: 40, problems: 8, notes: 4 })

/** Design lint rules that are facts about a layout, not taste. */
export const PROBLEM_RULES = Object.freeze(['overlap', 'outside', 'textFit'])

/** The most geometry findings one SVG graphic adds to an edit's problems. */
const SVG_PROBLEMS_PER_ITEM = 10

const LAYOUT_PASSES = 6
const GEOMETRY = new Set(['x', 'y', 'w', 'h'])
const SINGLE_KEYS = ['id', 'updated', 'shapeId', 'rootId']
const LIST_KEYS = ['ids', 'createdIds', 'updatedIds', 'manipulatedIds', 'targets', 'shapeIds']
const MAP_KEYS = ['names', 'ids']

/**
 * The board as its layouts leave it: the layout controller's passes, run on a
 * copy. `solved` counts the boxes the solver had to move (0: the window had
 * already laid them out).
 */
export function settleShapes(shapes = {}, maxPasses = LAYOUT_PASSES) {
  const out = {}
  for (const [id, shape] of Object.entries(shapes || {})) out[id] = { ...shape }
  let solved = 0
  for (let pass = 0; pass < maxPasses; pass += 1) {
    const list = Object.values(out)
    if (!list.some(s => s.type === 'frame' && s.props?.layout)) break
    const patches = layoutPatches(list)
    if (!patches.length) break
    for (const { id, ...box } of patches) if (out[id]) Object.assign(out[id], box)
    solved += patches.length
  }
  return { shapes: out, solved }
}

/** Ids the receipt names as the parts it changed, in its order. */
export function receiptIds(receipt) {
  const ids = []
  const add = (value) => { if (typeof value === 'string' && value) ids.push(value) }
  if (!receipt || typeof receipt !== 'object') return ids
  for (const key of SINGLE_KEYS) add(receipt[key])
  for (const key of LIST_KEYS) if (Array.isArray(receipt[key])) receipt[key].forEach(add)
  for (const key of MAP_KEYS) {
    const map = receipt[key]
    if (map && typeof map === 'object' && !Array.isArray(map)) Object.values(map).forEach(add)
  }
  if (Array.isArray(receipt.changes)) for (const change of receipt.changes) add(change?.target)
  return ids
}

// Copies of the box the window also sends (width/height, props.w/h) and
// meta.gridAddress, which follows the position (store.updateShapes).
const SIZE_COPIES = new Set(['width', 'height'])
const PROP_SIZE_COPIES = ['w', 'h', 'width', 'height']

function withoutPlace(shape) {
  const out = {}
  for (const [key, value] of Object.entries(shape || {})) {
    if (GEOMETRY.has(key) || SIZE_COPIES.has(key)) continue
    out[key] = value
  }
  if (out.props && typeof out.props === 'object') {
    out.props = { ...out.props }
    for (const key of PROP_SIZE_COPIES) delete out.props[key]
  }
  if (out.meta && typeof out.meta === 'object') {
    const { gridAddress: _grid, ...meta } = out.meta
    out.meta = meta
  }
  return out
}

const sortedJson = value => JSON.stringify(value, (key, v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]]))
  : v))

/** Which of x, y, w, h changed, plus "content" when anything else did. */
function changedKeys(a, b) {
  const changed = [...GEOMETRY].filter(key => Math.abs((Number(a[key]) || 0) - (Number(b[key]) || 0)) > 0.5)
  if (sortedJson(withoutPlace(a)) !== sortedJson(withoutPlace(b))) changed.push('content')
  return changed
}

const isLayoutBox = shape => Boolean(layoutOf(shape))

/** Children of a box in the order a person reads them: flow order in a layout, else top to bottom. */
function orderedChildren(list, box) {
  const flow = flowOrder(list, box.id)
  const inFlow = flow || []
  const rest = list
    .filter(s => s.parentId === box.id && !inFlow.includes(s))
    .sort((a, b) => (a.y - b.y) || (a.x - b.x))
  return [...inFlow, ...rest]
}

const box = shape => ({
  x: Math.round(Number(shape.x) || 0),
  y: Math.round(Number(shape.y) || 0),
  w: Math.round(Number(shape.w) || 0),
  h: Math.round(Number(shape.h) || 0),
})

const more = (total, shown) => (total > shown ? `+${total - shown} more` : null)

const NAME_CHARS = 30

/** A part as Em can name and target it: its id, its kind and its first words. */
export function partName(shape, id) {
  if (!shape) return id
  const props = shape.props || {}
  const raw = shape.meta?.name || props.name || props.label || props.title || props.content || props.text || ''
  const text = String(raw).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  const words = text.length > NAME_CHARS ? `${text.slice(0, NAME_CHARS - 1)}…` : text
  return [id, shape.type, ...(words ? [`"${words}"`] : [])].join(' ')
}

const problemKey = check => `${check.rule}|${[...check.ids].sort().join('|')}`

/**
 * Text that does not fit: notes and shapes are measured with A6's own fitters
 * (src/canvas-engine/utils/textCutOff.js), which know when a note cannot grow
 * and how a shape sizes its label. The lint's rough estimate judges the rest.
 * A6-618: a card whose size was locked got a long text and Em was told nothing.
 */
function cutOffChecks(shapes) {
  return itemsWithTextCutOff(shapes).map(id => ({ rule: 'textFit', ids: [id] }))
}

/** The board as it is drawn: the journal kept off the canvas covers nothing there. */
const drawnShapes = (shapes) => Object.fromEntries(Object.entries(shapes || {}).filter(([, shape]) => !isHiddenShape(shape)))

function lintProblems(board) {
  const shapes = drawnShapes(board)
  try {
    const judged = new Set(Object.keys(shapes || {}).filter(id => CUT_OFF_KINDS.includes(shapes[id]?.type)))
    const lint = lintDesign(fromA6Shapes(shapes), { rules: PROBLEM_RULES }).checks
      .filter(check => check.rule !== 'textFit' || !judged.has(check.ids[0]))
    return [...lint, ...cutOffChecks(shapes)]
  } catch {
    return []
  }
}

/**
 * Sums the edit got wrong: a frame label or a "total" item whose amount is not
 * what the items it counts add up to (scene/boardAmounts.js). New since the
 * board before, and naming a part the edit touched.
 */
export function findSumEditProblems(before = {}, after = {}, touched = []) {
  const mine = new Set(touched)
  const had = new Set(findSumProblems(before).map(check => check.message))
  return findSumProblems(after).filter(check => check.ids.some(id => mine.has(id)) && !had.has(check.message))
}

const svgSourceOf = shape => (shape?.type === 'computed' && shape.props?.renderer === 'svg' && typeof shape.props.source === 'string'
  ? shape.props.source
  : null)

/**
 * Geometry slips in SVG graphics the edit drew: every touched SVG item whose
 * source is new or changed, judged whole, since Em wrote the whole source.
 */
export function findSvgEditProblems(before = {}, after = {}, touched = []) {
  const out = []
  for (const id of touched) {
    const source = svgSourceOf(after[id])
    if (!source || source === svgSourceOf(before[id])) continue
    out.push(...svgProblemsOf(id, source))
  }
  return out
}

function svgProblemsOf(id, source) {
  try {
    const { checks } = lintSvgGeometry(source)
    const shown = checks.slice(0, SVG_PROBLEMS_PER_ITEM)
    const rest = checks.length - shown.length
    return shown.map((check, i) => ({
      rule: `svg.${check.rule}`,
      ids: [id],
      message: `svg ${id}: ${check.message}${rest > 0 && i === shown.length - 1 ? ` (+${rest} more like these)` : ''}`,
    }))
  } catch {
    return []
  }
}

/**
 * Layout problems the edit made: lint findings on the board after it that were
 * not on the board before, and that name a part the edit touched. Sums it got
 * wrong come first: a wrong number on the board matters more than a tight fit.
 */
export function findEditProblems(before = {}, after = {}, touched = []) {
  const mine = new Set(touched)
  if (!mine.size) return []
  return [...findSumEditProblems(before, after, touched), ...findSvgEditProblems(before, after, touched), ...findLintEditProblems(before, after, mine)]
}

const samePlace = (a, b) => Boolean(a && b) && a.x === b.x && a.y === b.y

/** A locked item that a frame moved away from. It was left alone on purpose, so there is nothing to fix. */
function leftByMovedFrame(before, after, { rule, ids: [id, frameId] }) {
  return rule === 'outside' && isLocked(after[id]) && samePlace(before[id], after[id]) && !samePlace(before[frameId], after[frameId])
}

function findLintEditProblems(before, after, mine) {
  const had = new Set(lintProblems(before).map(problemKey))
  const name = id => partName(after[id], id)
  return lintProblems(after)
    .filter(check => check.ids.some(id => mine.has(id)) && !had.has(problemKey(check)) && !leftByMovedFrame(before, after, check))
    .map((check) => {
      const [a, b] = check.ids
      const message = check.rule === 'overlap'
        ? `${name(a)} and ${name(b)} cover each other`
        : check.rule === 'outside'
          ? `${name(a)} sticks out of ${name(b)}, so the frame hides part of it`
          : `${name(a)} has more text than its box can show`
      return { rule: check.rule, ids: check.ids, message }
    })
}

/** How far a part moved between two reads: the distance its top-left corner went, in px. */
function moveDistance(a, b) {
  return Math.hypot((Number(b.x) || 0) - (Number(a.x) || 0), (Number(b.y) || 0) - (Number(a.y) || 0))
}

/** Parts the edit moved (made before it, at a new place after it) and how far each went. */
function movedParts(pre, now, ids) {
  return ids
    .filter(id => pre[id] && now[id])
    .map(id => ({ id, by: moveDistance(pre[id], now[id]) }))
    .filter(part => part.by > 0.5)
}

/**
 * `moved`: how many of the parts the edit names moved, and the largest move.
 * A reply that says "more room between steps" can be checked against it.
 */
export function movesOf(pre = {}, now = {}, ids = []) {
  const moved = movedParts(pre, now, ids)
  if (!moved.length) return {}
  return { moved: { count: moved.length, largest: Math.round(Math.max(...moved.map(part => part.by))) } }
}

/** Below this, a move does not show at a normal zoom: the board looks as it did. */
export const BARELY_MOVED_PX = 8

/**
 * An edit that only nudged parts by a few pixels: nothing made, deleted,
 * resized or rewritten, and no part moved more than BARELY_MOVED_PX. Its
 * answer says so, so "I expanded the spacing" cannot rest on it.
 */
export function barelyChanged(pre = {}, now = {}, items = [], deleted = []) {
  if (deleted.length || !items.length) return []
  const onlyMoved = items.every(id => pre[id] && changedKeys(pre[id], now[id]).every(key => key === 'x' || key === 'y'))
  if (!onlyMoved) return []
  const moved = movedParts(pre, now, items)
  const largest = moved.length ? Math.round(Math.max(...moved.map(part => part.by))) : 0
  if (largest > BARELY_MOVED_PX) return []
  return [{
    rule: 'barelyChanged',
    ids: moved.map(part => part.id),
    message: `this edit barely changed the board: no item moved more than ${largest}px, so it looks the same as before`,
  }]
}

/**
 * Parts the edit put into a box or took out of one (change_board's `movedIds`)
 * that did move. A move inside the same box changes only places, like a
 * reflow, so it is shown because the edit names it. A part that was already
 * there is left out: then the board did not change.
 */
function movedByEdit(receipt, pre, now) {
  const named = Array.isArray(receipt?.movedIds) ? receipt.movedIds : []
  return named.filter(id => pre[id] && now[id] && changedKeys(pre[id], now[id]).length > 0)
}

/**
 * @param {{ before: object, after: object, receipt: object }} input
 *   before / after: shape maps read from the window before and after the call
 * @returns {object|null} null when the board did not change
 */
export function buildEditResult({ before = {}, after = {}, receipt = {} } = {}) {
  const pre = settleShapes(before).shapes
  const { shapes: now, solved } = settleShapes(after)
  const list = Object.values(now)

  const named = receiptIds(receipt)
  const seen = new Set()
  const items = []
  const take = (id) => {
    if (seen.has(id) || !now[id]) return
    seen.add(id)
    items.push(id)
  }
  named.forEach(take)
  movedByEdit(receipt, pre, now).forEach(take)
  for (const id of Object.keys(now)) {
    if (seen.has(id)) continue
    if (!pre[id]) { take(id); continue }
    const keys = changedKeys(pre[id], now[id])
    if (!keys.length) continue
    // Moved only because a layout re-solved around another change: it shows
    // in its box's children, not as a change of its own.
    const parent = now[id].parentId ? now[now[id].parentId] : null
    const reflowed = keys.every(key => GEOMETRY.has(key))
      && (isLayoutBox(now[id]) || (parent && isLayoutBox(parent) && pre[id].parentId === now[id].parentId))
    if (!reflowed) take(id)
  }
  const deleted = [...new Set([...named, ...Object.keys(pre)])].filter(id => pre[id] && !now[id])
  if (!items.length && !deleted.length) return null

  // Boxes: the layout box each touched part is in (and the one it left), and
  // touched parts that are layout boxes themselves.
  const boxIds = []
  const addBox = (id) => { if (id && now[id] && isLayoutBox(now[id]) && !boxIds.includes(id)) boxIds.push(id) }
  for (const id of items) {
    addBox(id)
    addBox(now[id].parentId)
    if (pre[id]?.parentId !== now[id].parentId) addBox(pre[id]?.parentId)
  }
  for (const id of deleted) addBox(pre[id]?.parentId)

  const shownItems = items.slice(0, RESULT_LIMITS.items)
  const shownBoxes = boxIds.slice(0, RESULT_LIMITS.boxes)

  // Scene rows (observe_canvas's words) for just the parts the result names.
  const childrenOf = new Map()
  const childList = (id) => {
    if (!childrenOf.has(id)) childrenOf.set(id, orderedChildren(list, now[id]))
    return childrenOf.get(id)
  }
  const rowIds = new Set(shownItems)
  for (const id of shownItems) {
    if (now[id].parentId && now[now[id].parentId]) rowIds.add(now[id].parentId)
    const mapParent = now[id].meta?.mindmap?.parentId
    if (mapParent && now[mapParent]) rowIds.add(mapParent)
  }
  for (const id of shownBoxes) {
    rowIds.add(id)
    childList(id).slice(0, RESULT_LIMITS.children).forEach(s => rowIds.add(s.id))
  }
  const subset = Object.fromEntries([...rowIds].map(id => [id, now[id]]))
  const rows = new Map(buildSceneGraph({ shapes: subset }, { budget: 'standard' }).shapes.map(row => [row.id, row]))
  // A computed item says what draws it (`computed mermaid`), so a read-back of a
  // Mermaid diagram reads as a diagram, not as one bare item.
  const words = (id) => {
    const row = rows.get(id)
    if (!row) return { id, type: now[id]?.type }
    const out = outlineFields(row)
    return row.type === 'computed' && row.renderer ? { ...out, renderer: row.renderer } : out
  }
  const parentRef = (id) => {
    const parent = words(id)
    return { id, ...(parent.name ? { name: parent.name } : parent.text ? { name: parent.text.slice(0, RESULT_LIMITS.childText) } : {}) }
  }

  const itemRows = shownItems.map((id) => {
    const shape = now[id]
    const out = words(id)
    const parentId = shape.parentId && now[shape.parentId] ? shape.parentId : null
    const mapParent = shape.meta?.mindmap?.parentId && now[shape.meta.mindmap.parentId] ? shape.meta.mindmap.parentId : null
    if (parentId) {
      out.parent = parentRef(parentId)
      out.index = childList(parentId).findIndex(s => s.id === id)
    } else if (mapParent) {
      out.parent = parentRef(mapParent)
    }
    return { ...out, ...box(shape) }
  })

  const boxRows = shownBoxes.map((id) => {
    const kids = childList(id)
    const { text: _text, ...head } = words(id)
    return {
      ...head,
      ...box(now[id]),
      children: kids.slice(0, RESULT_LIMITS.children).map((kid) => {
        const { id: kidId, name, type, text } = words(kid.id)
        return {
          id: kidId,
          ...(name ? { name } : {}),
          type,
          ...(text ? { text: text.length > RESULT_LIMITS.childText ? `${text.slice(0, RESULT_LIMITS.childText - 1)}…` : text } : {}),
        }
      }),
      ...(more(kids.length, RESULT_LIMITS.children) ? { moreChildren: more(kids.length, RESULT_LIMITS.children) } : {}),
    }
  })

  const shownDeleted = deleted.slice(0, RESULT_LIMITS.deleted)
  const problems = [...findEditProblems(pre, now, items), ...barelyChanged(pre, now, items, deleted)]
  const shownProblems = problems.slice(0, RESULT_LIMITS.problems)
  return {
    // "settled": the window had laid out its boxes already. "solved": A6's
    // layout solver placed them on the read-back; text heights are estimates
    // until the window redraws.
    layout: solved ? 'solved' : 'settled',
    items: itemRows,
    ...movesOf(pre, now, items),
    ...(more(items.length, shownItems.length) ? { moreItems: more(items.length, shownItems.length) } : {}),
    ...(boxRows.length ? { boxes: boxRows } : {}),
    ...(more(boxIds.length, shownBoxes.length) ? { moreBoxes: more(boxIds.length, shownBoxes.length) } : {}),
    ...(shownDeleted.length ? { deleted: shownDeleted } : {}),
    ...(more(deleted.length, shownDeleted.length) ? { moreDeleted: more(deleted.length, shownDeleted.length) } : {}),
    ...(shownProblems.length ? { problems: shownProblems } : {}),
    ...(more(problems.length, shownProblems.length) ? { moreProblems: more(problems.length, shownProblems.length) } : {}),
  }
}

/**
 * Facts about the edit that only the caller can work out (how close a redraw is
 * to its picture, which needs the vault): `notesFor({ before, after, items })`
 * answers with lines, added to the result as `notes`. A failure adds nothing.
 */
async function withNotes(shown, { before, after, notesFor }) {
  if (typeof notesFor !== 'function') return shown
  try {
    const notes = (await notesFor({ before, after, items: shown.items.map(item => item.id) })).filter(Boolean).slice(0, RESULT_LIMITS.notes)
    return notes.length ? { ...shown, notes } : shown
  } catch {
    return shown
  }
}

/**
 * A tool answer that says the edit did not happen: an error, or the person
 * declined or stopped it (src/runtime/bulk-approval.js). It gets no result.
 * (`confirmed: false` alone is not a refusal: update_shape says it when one
 * look word was ignored and the rest applied.)
 */
export function refusedEdit(receipt) {
  return Boolean(!receipt || typeof receipt !== 'object' || receipt.error || receipt.status === 'error'
    || receipt.success === false || receipt.declined || receipt.stopped)
}

// Short names the tool layer also answers to (tools/index.js).
const EDIT_ALIASES = new Set(['create', 'update', 'delete', 'connect', 'edit_content', 'edit_text'])

export function isEditTool(name) {
  return EDIT_TOOLS.includes(name) || EDIT_ALIASES.has(name)
}

// Calls that never change the board: the board read after the last edit stays true across them.
const BOARD_READS = new Set([
  'observe_canvas', 'read_shape_content', 'read_map', 'read_style', 'list_styles',
  'navigate_canvas', 'glance', 'see_board',
  'find_image_visual_anchors', 'load_skill', 'web_search', 'read_page', 'canvas_bash', 'search_workspace', 'recall_research',
  'read_conversation', 'log_feedback',
  'observe', 'get_shape_content', 'read_content', 'navigate',
])

const SHOW_OPS = new Set(['show', 'zoom', 'focus', 'fit', 'highlight', 'navigate', 'select'])

function changeListOf(args) {
  if (Array.isArray(args?.changes)) return args.changes
  return args?.op || args?.operation ? [args] : null
}

/** A change_board call that only shows items (show, zoom, fit, highlight, select) is not meant to change the board. */
function onlyShows(toolCall) {
  if (toolCall?.name !== 'change_board') return false
  const changes = changeListOf(toolCall?.arguments)
  return Boolean(changes?.length)
    && changes.every(change => SHOW_OPS.has(String(change?.op || change?.operation || '').toLowerCase()))
}

/**
 * The answer of an edit that landed but left the board exactly as it was:
 * every part in the same place with the same content. Without it the receipt
 * alone ("applied: 15") reads as done. Null for a call that only shows items.
 */
export function unchangedResult(toolCall) {
  return onlyShows(toolCall) ? null : { layout: 'settled', items: [], unchanged: true }
}

export const UNCHANGED_SUMMARY = 'Accepted, but the board did not change: everything was already where this edit put it.'

/** The same when a lock kept some items out of the edit: they were not already in place. */
const UNCHANGED_LOCKED = 'Accepted, but the board did not change.'

function unchangedSummary({ locked }) {
  return locked?.length ? `${UNCHANGED_LOCKED} Left alone because locked: ${locked.join(', ')}.` : UNCHANGED_SUMMARY
}

/**
 * An edit that left the board as it was: its own count ("4 moved") says what
 * was asked, not what happened, so the summary says what happened instead.
 * Test run 2026-11-21: an arrange of an already even row answered "4 moved",
 * and Em said she had spaced the notes out.
 */
function answerUnchanged(receipt, unchanged) {
  if (!unchanged) return receipt
  return { ...receipt, ...(typeof receipt.summary === 'string' ? { summary: unchangedSummary(receipt) } : {}), result: unchanged }
}

/**
 * Em's turn (src/runtime/muse.js): each edit's answer gets `result`, the same
 * object an outside agent gets over MCP. `readBoard({ settle })` asks Em's
 * window for its board (a shape map, or null when it did not answer); with
 * `settle` the window lets its layout controller run first.
 *
 * The board before an edit is the one read back after the previous edit, or
 * the board the turn started from. Any other call that may change the board,
 * and any refused edit, drops it, and the next edit reads the board first.
 * Em's in-memory copy of the board is never used here: it holds the request,
 * not what the layouts did with it.
 *
 * A window that does not answer a read (an old tab) is not asked again this
 * turn: its edits answer as they did before, without `result`.
 */
export function createEditResultTracker({ readBoard, startShapes = null, notesFor = null } = {}) {
  let known = startShapes ? structuredClone(startShapes) : null
  let unanswered = false
  const read = async (params) => {
    if (unanswered) return null
    let shapes = null
    try {
      shapes = await readBoard(params)
    } catch {
      shapes = null
    }
    if (shapes && typeof shapes === 'object') return shapes
    unanswered = true
    return null
  }
  return {
    /** Every call of the turn, before it runs. */
    saw(toolCall) {
      const name = toolCall?.name
      if (!isEditTool(name) && !BOARD_READS.has(name)) known = null
    },
    /** Run one tool; an edit that landed comes back with `result`. */
    async run(toolCall, execute) {
      if (!isEditTool(toolCall?.name)) return execute()
      const before = known || await read({})
      known = null
      const receipt = await execute()
      if (!before || refusedEdit(receipt)) return receipt
      const after = await read({ settle: true })
      if (!after) return receipt
      known = after
      const shown = buildEditResult({ before, after, receipt })
      if (shown) return { ...receipt, result: await withNotes(shown, { before, after, notesFor }) }
      return answerUnchanged(receipt, unchangedResult(toolCall))
    },
  }
}

const place = row => `at ${row.x},${row.y} ${row.w}×${row.h}`
const quote = text => `"${text}"`

/** One part in the outline's words: id, type, renderer, role, layout, fill, name, text. */
function partWords(row) {
  const words = [row.id, row.type]
  for (const key of ['renderer', 'role', 'layout', 'fill']) if (row[key]) words.push(row[key])
  if (row.name) words.push(quote(row.name))
  if (row.text) words.push(quote(row.text))
  return words.join(' ')
}

/**
 * The result as short lines for Em's model, which pays for every character:
 * the same facts as the object, without the JSON keys. One line per item,
 * one per box with its children in order, one for what went. `#n` is the
 * place in the parent, counted from 0.
 *
 *   layout settled
 *   item n7 note "Dinner by the fjord" in "Day 1" #3 at 116,404 228×60
 *   box day1 frame stack "Day 1" at 100,100 260×380: head "Arrive" | museum "Museum" | … | n7 "Dinner by the fjord"
 */
export function editResultLines(result) {
  if (!result || typeof result !== 'object' || !Array.isArray(result.items)) return result
  const lines = [result.layout === 'solved'
    ? 'layout solved (placed by the layout rules; text heights are estimates until the window redraws)'
    : 'layout settled']
  for (const item of result.items) {
    const where = item.parent
      ? ` in ${item.parent.name ? quote(item.parent.name) : item.parent.id}${Number.isInteger(item.index) && item.index >= 0 ? ` #${item.index}` : ''}`
      : ''
    lines.push(`item ${partWords(item)}${where} ${place(item)}`)
  }
  if (result.unchanged) lines.push('the board did not change: nothing was made, moved, edited or deleted')
  if (result.moved) lines.push(`moved ${result.moved.count} item${result.moved.count === 1 ? '' : 's'}, the largest move ${result.moved.largest}px`)
  if (result.moreItems) lines.push(`items ${result.moreItems}`)
  for (const box of result.boxes || []) {
    const kids = box.children.map(kid => `${kid.id} ${kid.name ? quote(kid.name) : kid.text ? quote(kid.text) : kid.type}`)
    if (box.moreChildren) kids.push(box.moreChildren)
    lines.push(`box ${partWords(box)} ${place(box)}: ${kids.length ? kids.join(' | ') : 'empty'}`)
  }
  if (result.moreBoxes) lines.push(`boxes ${result.moreBoxes}`)
  if (result.deleted?.length) lines.push(`deleted ${result.deleted.join(', ')}${result.moreDeleted ? ` ${result.moreDeleted}` : ''}`)
  for (const note of result.notes || []) lines.push(note)
  for (const problem of result.problems || []) lines.push(`problem ${problem.message}`)
  if (result.moreProblems) lines.push(`problems ${result.moreProblems}`)
  if (result.problems?.length) lines.push('fix these in your next change, or say why they are as meant')
  return lines
}

/** An edit's answer as Em's model reads it: `result` as lines. Other answers unchanged. */
export function editAnswerForModel(toolName, answer) {
  if (!isEditTool(toolName) || !answer || typeof answer !== 'object' || !Array.isArray(answer.result?.items)) return answer
  return { ...answer, result: editResultLines(answer.result) }
}
