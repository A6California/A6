/**
 * The locked items a list of changes left alone, in the words change_board
 * answers with. The board engine decides what a lock stops
 * (src/canvas-engine/core/boardLocks.js) and names the ids on each step's line.
 */
import { heldByLock, isLocked, lockStops, lockedGroupOf, splitLocked } from '../../../../src/canvas-engine/core/boardLocks.js'
import { partName } from '../../scene/editResult.js'

const NAMES_SHOWN = 8

/** A step the locks left with nothing to do. It is not done, and it is not a failure to fix and send again. */
export const lockedOut = (line) => line?.success === false && Boolean(line.locked?.length)

/** Will the board leave this item alone when a step of the list moves or deletes it? A copy the list makes of a locked item is locked too. */
export const staysPut = (s, id) => heldByLock(s.shapes, id) || s.lockedCopies.has(id)

/** The targets of a moving step that will move, in the order given. */
export const movable = (s, targets) => splitLocked(s.shapes, targets, { moves: true }).free.filter((id) => !s.lockedCopies.has(id))

/**
 * Every locked item the steps left alone, once each, as Em can name it: `n1
 * note "Budget"`. An item that only its group's lock holds is named with that
 * group, which is what the person would unlock, and not at all beside it.
 */
export function lockedLines(lines, shapes = {}) {
  const ids = [...new Set(lines.flatMap((line) => line?.locked || []))]
  const named = (id) => {
    const group = isLocked(shapes[id]) ? null : lockedGroupOf(shapes, id)
    if (!group) return partName(shapes[id], id)
    return ids.includes(group) ? null : `${partName(shapes[id], id)} (in the locked ${partName(shapes[group], group)})`
  }
  return ids.map(named).filter(Boolean)
}

/** One plain sentence or two: which items, and what can be done about it. */
export function lockedWords(locked) {
  const more = locked.length - NAMES_SHOWN
  const names = `${locked.slice(0, NAMES_SHOWN).join(', ')}${more > 0 ? ` +${more} more` : ''}`
  return `Left alone because locked: ${names}. Nothing to fix or send again; the person can unlock ${locked.length === 1 ? 'it' : 'them'}.`
}

/**
 * Part-of-text edits (append, bold, highlight): the ones to write, and the
 * ones on a locked item. They are written after the list, one item at a time,
 * so no step of the list names the locked item.
 */
export function splitLockedEdits(edits = [], shapes = {}) {
  const stopped = (edit) => heldByLock(shapes, edit.id) && lockStops('update')
  return { open: edits.filter((edit) => !stopped(edit)), stopped: edits.filter(stopped) }
}

/** Why an edit was not done when the locks left it nothing to do, with the items by name. */
export function lockedRefusal(ids, shapes) {
  const locked = lockedLines([{ locked: ids }], shapes)
  return { locked, error: `Nothing was changed. ${lockedWords(locked)}` }
}

/** What a mind-map action answers then. */
export const lockedAnswer = (action, ids, shapes) => ({ action, confirmed: false, ...lockedRefusal(ids, shapes) })

/** The locked nodes a mind-map action left alone, as the fields its answer carries. */
export function lockedFields(ids, shapes) {
  if (!ids?.length) return {}
  const locked = lockedLines([{ locked: ids }], shapes)
  return { locked, note: lockedWords(locked) }
}

/** The kind of count a step's targets went into when the list was compiled. */
const countOf = (operation) => (operation === 'delete' ? 'delete' : 'move')

/** The count a step's items went into, or null when another step of the change counted them. */
function countedAs(step, about) {
  if (about?.counted) return about.counted
  return step?.id === `change-${about?.change}` ? countOf(step.params.operation) : null
}

const targetsOf = ({ id, targets = [id] }) => targets

/** The items the steps of each change did something to, as `${change} ${id}`. */
function landedItems(compiled, lines) {
  const landed = new Set()
  lines.forEach((line, i) => {
    if (!line?.success) return
    for (const id of targetsOf(compiled.operations[i].params)) if (!line.locked?.includes(id)) landed.add(`${compiled.about?.[i]?.change} ${id}`)
  })
  return landed
}

/**
 * The list's counts ("4 moved") without the targets the locks left alone, and
 * without any target of a step that was not done for that (an align with one
 * item left), unless another step of the same change moved it. The step that
 * carries a change's own id names all its targets, and a step for one item
 * says what it counted as; a change's other steps (an arrange's corner, a
 * compose's parts) name them again or were not counted.
 */
export function countsWithoutLocked(compiled, result, stoppedEdits = []) {
  const counts = { ...compiled.counts }
  const lines = result?.operationResults || []
  const landed = landedItems(compiled, lines)
  lines.forEach((line, i) => {
    const step = compiled.operations[i]
    const kind = line?.locked ? countedAs(step, compiled.about?.[i]) : null
    if (!kind) return
    const idle = (id) => line.locked.includes(id) || (lockedOut(line) && !landed.has(`${compiled.about[i].change} ${id}`))
    counts[kind] -= targetsOf(step.params).filter(idle).length
  })
  // Several edits on one item in one change counted as one.
  counts.update -= new Set(stoppedEdits.map((edit) => `${edit.change} ${edit.id}`)).size
  return counts
}
