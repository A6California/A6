/**
 * change_board's compose op (Em trim, step 3): one whole board from a layout
 * recipe (a timeline, a 2×2, phone screens, a journey map), in the same list
 * and the same undo step as every other change.
 *
 * The recipe code is the one execute_canvas_program's composeRecipe runs
 * (server/agent-v2/canvas-program/compile.js): this file only reads the
 * change into a composeRecipe step and adds what it built to the list.
 *
 * Kept out of changeBoard.js so each op stays small. Every function reads
 * and adds to the compile state `s` that changeBoard.js keeps for a list.
 */

import { compileCanvasProgram } from '../canvas-program/compile.js'
import { staysPut } from './change-board/lockedItems.js'

// Words on a compose change that are change_board's own, not the recipe's inputs.
const CHANGE_KEYS = new Set(['op', 'operation', 'ref', 'x', 'y', 'goal'])

const finite = (value) => typeof value === 'number' && Number.isFinite(value)

/** The composeRecipe step a compose change asks for. Inputs are change.inputs, or the recipe's fields on the change itself. */
export function composeStepOf(change) {
  const step = { op: 'composeRecipe' }
  for (const [key, value] of Object.entries(change)) {
    if (!CHANGE_KEYS.has(key)) step[key] = value
  }
  if (finite(change.x) && finite(change.y)) step.origin = { x: change.x, y: change.y }
  return step
}

/** A rect for every new top-level item, so the next compose and the placing passes keep clear of it. */
function rectsOf(creates) {
  return creates
    .map((op) => op.params.config)
    .filter((config) => !config.parentId && finite(config.x) && finite(config.y) && finite(config.w) && finite(config.h))
    .map((config) => ({ id: config.id, x: config.x, y: config.y, w: config.w, h: config.h }))
}

/** The board as the recipe sees it: what is there, plus what earlier composes in this list built. */
function boardSoFar(s) {
  const base = s.storeState || { shapes: s.shapes }
  if (!s.composedShapes?.size) return base
  return { ...base, shapes: { ...base.shapes, ...Object.fromEntries(s.composedShapes) } }
}

/** Remember what a compose built: its ids are known for later changes, and its space is taken. */
function recordBuilt(s, creates, deletes) {
  if (!s.composedShapes) s.composedShapes = new Map()
  if (!s.composedRects) s.composedRects = []
  for (const op of creates) {
    const config = op.params.config
    s.createdIds.add(config.id)
    s.createdTypes.set(config.id, op.params.type)
    s.composedShapes.set(config.id, { ...config, type: op.params.type, props: { ...config } })
  }
  for (const id of deletes) {
    if (!s.createdIds.has(id) && !staysPut(s, id)) s.deleted.add(id)
  }
  s.composedRects.push(...rectsOf(creates))
}

/** name -> id for the parts the recipe built ("Day 3", "Log in button"), so the next call can say the name. */
function namesOf(plannedAnchors) {
  const names = {}
  for (const anchor of plannedAnchors || []) {
    for (const [name, id] of Object.entries(anchor?.names || {})) {
      if (!(name in names)) names[name] = id
    }
  }
  return names
}

/** The recipe's build, compiled by the code execute_canvas_program runs. */
function compileRecipe(s, change) {
  return compileCanvasProgram({
    program: { version: 1, steps: [composeStepOf(change)] },
    storeState: boardSoFar(s),
    viewport: s.viewport,
    contentBounds: s.contentBounds,
    styleCards: s.styleCards,
  })
}

/** The ids a build removes: the old parts of a board it redoes. */
function deletedBy(operations) {
  return operations
    .filter((op) => op.actionType === 'manipulate' && op.params?.operation === 'delete')
    .flatMap((op) => op.params.targets || [])
}

/** The new board, listed with the new items: its root frame, with the ref it was given. */
function listBoard(s, change, creates) {
  const root = creates.find((op) => op.params.type === 'frame' && op.params.config.meta?.recipe)?.params.config || creates[0]?.params.config
  if (!root) return
  const ref = change.ref ? String(change.ref) : null
  if (ref) s.refs.set(ref, root.id)
  s.created.push({ id: root.id, ...(ref ? { ref } : {}), type: 'layout', recipe: root.meta?.recipe?.id, parts: creates.length })
}

/** compose: a whole board from a layout recipe, as part of the list. */
export function compileCompose(s, change, n, what) {
  const compiled = compileRecipe(s, change)
  if (!compiled.ok) {
    s.problem(n, what, compiled.errors.map((error) => error.replace(/^compose(Recipe|Layout): /, '')).join(' '))
    return
  }
  const creates = compiled.operations.filter((op) => op.actionType === 'create')
  for (const op of compiled.operations) s.emit({ ...op, id: `change-${n}-${op.id}` }, n, what)
  recordBuilt(s, creates, deletedBy(compiled.operations))
  listBoard(s, change, creates)
  s.composedNames = { ...s.composedNames, ...namesOf(compiled.plannedAnchors) }
  s.notes.push(...compiled.warnings)
  s.counts.compose = (s.counts.compose || 0) + 1
}

/** What a compose said a part is called, for the parts that landed. */
export function landedNames(names = {}, landed = []) {
  const ids = new Set(landed.map(String))
  const out = Object.fromEntries(Object.entries(names).filter(([, id]) => !ids.size || ids.has(id)))
  return Object.keys(out).length ? out : null
}

/** Describe a compose change for a refusal: which recipe, and the board it redoes. */
export function describeCompose(change) {
  const recipe = change.recipe ?? change.kind ?? 'no recipe'
  return `compose ${recipe}${change.replace ? ` over "${change.replace}"` : ''}`
}
