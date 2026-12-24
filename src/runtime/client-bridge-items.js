/**
 * Em's copy of the board after a list of changes: the items the window sent
 * back with its answer, taken as they are. Nothing is worked out here.
 */
import { buildStoreState } from './store-state.js'

/**
 * Put the window's `boardChanges` ({ items, removedIds }) into Em's copy. An
 * item is read the way the whole board is read at the start of a turn. One
 * already in the copy keeps its object, because the turn's selected items
 * point at it.
 */
export function applyBoardChangesToState(state, { items = [], removedIds = [] }) {
  const held = { ...state.shapes }
  for (const id of removedIds) delete state.shapes[id]
  const { shapes } = buildStoreState({ shapes: items })
  for (const [id, shape] of Object.entries(shapes)) {
    const item = held[id] || {}
    for (const key of Object.keys(item)) delete item[key]
    state.shapes[id] = Object.assign(item, shape)
  }
}

/**
 * Remember which items Em's lists named this turn. Her copy now also holds
 * what followed from a change (items carried along by a frame, a group that
 * refit), and the "what your last reply moved" note keeps to what she named
 * (last-moves.js).
 */
export function noteNamedByEm(state, ids = []) {
  state.namedByEm = [...new Set([...(state.namedByEm || []), ...ids.map(String)])]
}

