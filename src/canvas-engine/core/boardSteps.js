/**
 * The step vocabulary: every kind of change a batch can make to a board.
 *
 * A batch is a list of steps applied in order by the board engine
 * (`core/boardEngine.js`):
 *
 *   { id, goal, operations: [ { id, actionType, params }, ... ] }
 *
 * Steps are not all-or-nothing at apply time: a refused step leaves its own
 * changes unapplied, a step that fails part-way keeps what it already wrote,
 * and later steps still run. On an open board the window records the batch as
 * one undo step; closed-board writes have no undo.
 *
 * `boardEngine.js`, `boardLocks.js`, and `src/runtime/bulk-approval.js` read
 * this vocabulary directly. `boardSteps.test.js` holds it in sync with the
 * window actions (`src/services/canvas-actions`) and the pre-engine reference
 * (`test/support/windowBatchBeforeEngine.js`).
 *
 * It is board core: no React, no store, no page.
 */

/** What the batch itself carries, apart from its steps. */
export const BATCH_FIELDS = Object.freeze({
  operations: 'the steps, in the order they are applied',
  id: 'names the batch; the receipt and the undo step carry it',
  transactionId: 'an older name for id; wins over id when both are set',
  goal: 'a few words on what the batch is for; names the undo step',
})

/** What every step carries. */
export const STEP_FIELDS = Object.freeze({
  id: 'a label for the step, echoed in its receipt; never an item id',
  actionType: 'the kind of step: create, update, manipulate or mindmap',
  params: 'what the step needs; its shape depends on the kind',
})

/** The kinds of step. Em's mind map tool sends the mindmap step; change_board and outside agents are not told of it. */
export const STEP_KINDS = Object.freeze(['create', 'update', 'manipulate', 'mindmap'])

/**
 * create: put one new item on the board.
 *   params.config   the item (or params itself, when there is no config)
 *   params.type     the item type; else config.type; else a note
 *   config.id       the id to give it; reusing a live id replaces that item
 *   config.copyOf   copy this item whole instead of building a new one
 *   params.stack    { at, kept }: its place in the stack, a whole number, and the
 *                   items it was drawn around, of which the answer names the locked ones
 */
export const CREATE_TYPES = Object.freeze([
  'note', 'text', 'document', 'primitive', 'image', 'arrow', 'line', 'frame', 'group', 'portal', 'computed',
])

/** A mind-map node is never made by a create step: the mindmap step owns those. */
export const CREATE_REFUSED_TYPES = Object.freeze(['mindnode'])

/** What every created item may set, whatever its type. */
export const CREATE_BASE_FIELDS = Object.freeze(['id', 'x', 'y', 'w', 'h', 'meta', 'parentId', 'layoutItem'])

/** What a copy (config.copyOf) reads. */
export const COPY_FIELDS = Object.freeze(['copyOf', 'id', 'x', 'y', 'parentId', 'copyEnds'])

/**
 * update: change one item that is already on the board.
 *   params.id       the item (or config.id)
 *   params.config   the new values (or params itself)
 *   params.type     only read when the item is not on the board
 * These fields apply to every type. The rest depend on the item's type.
 */
export const UPDATE_BASE_FIELDS = Object.freeze(['x', 'y', 'w', 'h', 'parentId', 'layoutItem', 'meta'])

/**
 * manipulate: one operation on a list of items.
 *   params.operation  which one
 *   params.targets    the item ids
 *   params.params     what the operation needs
 *
 * `fields` are the names the operation reads from params.params. `moves` marks
 * the operations that carry a frame's items along with it. `open` marks style,
 * which also writes any other name straight onto the item.
 */
export const MANIPULATIONS = Object.freeze({
  delete: { fields: ['reason'], moves: false, withFrameItems: true },
  move: { fields: ['x', 'y', 'toX', 'toY', 'dx', 'dy'], moves: true, withFrameItems: true },
  style: {
    fields: ['parentId', 'x', 'y', 'w', 'h', 'width', 'height', 'search', 'replace', 'content', 'text', 'htmlContent', 'variant', 'font', 'size', 'shadow'],
    moves: false,
    withFrameItems: false,
    open: true,
  },
  render: { fields: ['fit'], moves: false, withFrameItems: false },
  align: { fields: ['alignment'], moves: true, withFrameItems: true },
  distribute: { fields: ['axis', 'spacing'], moves: true, withFrameItems: true },
  layout: { fields: ['layout', 'columns', 'gap'], moves: true, withFrameItems: true },
  bringToFront: { fields: [], moves: false, withFrameItems: false },
})

/** The operations a batch accepts. */
export const BATCH_MANIPULATIONS = Object.freeze(Object.keys(MANIPULATIONS))

/**
 * Window-only single-step operations handled in
 * `src/services/canvas-actions/manipulateActions.js` rather than in a batch.
 */
export const SINGLE_ONLY_MANIPULATIONS = Object.freeze(['connector', 'undo', 'select', 'clear_selection'])

/**
 * mindmap: one mind map action, whole: it changes the nodes it names and tidies the map.
 *   params.action   which one (MINDMAP_STEP_ACTIONS)
 *   the rest        what the action needs, beside `action` (mindmap/mapActions.js)
 *
 * read_map is not here: it changes nothing, and a step is a change. An action
 * that fails changes nothing. A locked node keeps its place, and `locked` names it.
 * create_map without x and y puts the map at the origin: whoever makes the step
 * fills them in first, as the window does with the middle of the view.
 *
 * The step's receipt carries the action's own answer as `mindmap`, and these ids:
 *   createdIds, deletedIds  every item that is new on the board or gone from it,
 *                           with the lines and arrows the layout drew or took away
 *   updatedIds              the items that changed by value AND that the step names:
 *                           the id is a string somewhere in params or in the answer.
 *                           move_map names the whole map, so all of its nodes
 * An item the tidy moved that nothing named is left out of the lists on purpose:
 * what Em is told of her own moves keeps to what her steps named.
 * manipulatedIds is not used.
 */
export const MINDMAP_STEP_ACTIONS = Object.freeze([
  'create_map', 'create_nodes', 'expand_node', 'restructure', 'rename_node', 'annotate', 'summarize_subtree',
  'propose_delete', 'confirm_delete', 'set_direction', 'link', 'move_map', 'set_spacing',
])

export const ALIGNMENTS = Object.freeze(['left', 'right', 'center', 'top', 'bottom', 'middle'])
export const DISTRIBUTE_AXES = Object.freeze(['horizontal', 'vertical'])
export const LAYOUTS = Object.freeze(['grid', 'row', 'column'])

/** What the board says back about one step. */
export const STEP_RECEIPT_FIELDS = Object.freeze([
  'id', 'actionType', 'success', 'action', 'createdIds', 'updatedIds', 'manipulatedIds', 'deletedIds', 'error',
  'confirmed', 'looks', 'ignored', 'locked', 'settled', 'containment', 'mindmap',
])

/** What the board says back about the whole batch. */
export const BATCH_RECEIPT_FIELDS = Object.freeze([
  'action', 'transactionId', 'requested', 'applied', 'confirmedCount',
  'createdIds', 'updatedIds', 'manipulatedIds', 'deletedIds', 'operationResults',
  'layoutIntegrity', 'success', 'errors', 'warnings', 'durationMs', 'undo',
])

/**
 * The plain name of a step: 'create', 'update', 'mindmap', or the manipulate
 * operation ('move', 'style', 'delete', ...). Null when the step is not in the
 * vocabulary, a mindmap step with an action that is not in it included.
 */
export function stepName(step) {
  const kind = step?.actionType
  if (kind === 'create' || kind === 'update') return kind
  if (kind === 'mindmap') return MINDMAP_STEP_ACTIONS.includes(step.params?.action) ? kind : null
  if (kind !== 'manipulate') return null
  const operation = step?.params?.operation
  return typeof operation === 'string' && Object.hasOwn(MANIPULATIONS, operation) ? operation : null
}

/** A step as a problem names it: its kind, and which operation or action when the kind has several. */
function saidStep(step) {
  if (step?.actionType === 'manipulate') return `manipulate "${step.params?.operation}"`
  if (step?.actionType === 'mindmap') return `mindmap "${step.params?.action}"`
  return `"${step?.actionType}"`
}

/**
 * Why a batch is not well formed, as a list of plain sentences. Empty when it
 * is. This checks shape only (a list of known steps), not whether the items
 * exist or the values make sense: the board decides that when it applies them.
 */
export function batchShapeProblems(batch) {
  if (!batch || typeof batch !== 'object' || Array.isArray(batch)) return ['A batch is an object with a list of steps under "operations".']
  if (!Array.isArray(batch.operations)) return ['The batch has no list of steps under "operations".']
  const problems = []
  batch.operations.forEach((step, index) => {
    if (stepName(step)) return
    problems.push(`Step ${index + 1} is ${saidStep(step)}, which is not a step a batch can take.`)
  })
  return problems
}
