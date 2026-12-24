/**
 * An undo step that remembers only the fields a change touched.
 *
 * A step that put whole shapes back would also take back anything that
 * happened to those shapes afterwards without an undo step of its own: writing
 * in the notes pane, an arrow's label, a picture's final address. So this step
 * keeps, for each shape, just the fields that differed, and puts those back.
 * `props` and `meta` are compared one key at a time for the same reason.
 */

const HOLDERS = ['props', 'meta']

const isPlainObject = (value) => value != null && typeof value === 'object' && !Array.isArray(value)
const sideOf = (has, value) => (has ? { has, value } : { has })

/** [holder, key] of every field where the two differ. holder is null for the shape's own fields. */
function fieldsThatDiffer(was, now) {
  const out = []
  const compare = (holder, a, b) => {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (a[key] === b[key]) continue
      if (!holder && HOLDERS.includes(key) && isPlainObject(a[key]) && isPlainObject(b[key])) compare(key, a[key], b[key])
      else out.push({ holder, key, was: sideOf(key in a, a[key]), now: sideOf(key in b, b[key]) })
    }
  }
  compare(null, was, now)
  return out
}

/**
 * What changed between two shape maps, or null when nothing did. A shape on
 * one side only is remembered whole.
 */
export function fieldStep(shapesBefore, shapesAfter) {
  const step = {}
  for (const id of new Set([...Object.keys(shapesBefore), ...Object.keys(shapesAfter)])) {
    const was = shapesBefore[id]
    const now = shapesAfter[id]
    if (was === now) continue
    if (was && now) step[id] = { fields: fieldsThatDiffer(was, now) }
    else step[id] = { whole: { was: was ?? null, now: now ?? null } }
  }
  return Object.keys(step).length ? step : null
}

function withField(shape, { holder, key }, side) {
  const target = { ...(holder ? shape[holder] : shape) }
  if (side.has) target[key] = side.value
  else delete target[key]
  return holder ? { ...shape, [holder]: target } : target
}

function withFields(shape, fields, to) {
  let next = shape
  for (const field of fields) {
    // props or meta replaced by something that holds no keys: nothing of ours is left to put back.
    if (field.holder && !isPlainObject(next[field.holder])) continue
    next = withField(next, field, field[to])
  }
  return next
}

/**
 * `shapes` with the step's fields as they were (`to` = 'was') or as the step
 * left them ('now'). A shape that is gone in the meantime stays gone.
 */
export function withFieldStep(shapes, step, to) {
  const next = { ...shapes }
  for (const [id, { fields, whole }] of Object.entries(step)) {
    if (whole) {
      if (whole[to]) next[id] = whole[to]
      else delete next[id]
    } else if (next[id]) {
      next[id] = withFields(next[id], fields, to)
    }
  }
  return next
}

/**
 * Just before a step takes a shape off the board (undo of an add, redo of a
 * delete), note how the shape looks now. Bringing it back later then brings
 * back this, with whatever was written in it since it was made.
 */
function seeingWhatGoes(step, shapes, to) {
  const other = to === 'was' ? 'now' : 'was'
  const next = { ...step }
  for (const [id, { whole }] of Object.entries(step)) {
    if (whole && !whole[to] && shapes[id]) next[id] = { whole: { ...whole, [other]: shapes[id] } }
  }
  return next
}

/**
 * A step as two functions over the board's shapes, for an undo list:
 * `back(shapes)` for undo and `on(shapes)` for redo.
 */
export function fieldStepper(step) {
  let current = step ?? {}
  const go = (to) => (shapes) => {
    current = seeingWhatGoes(current, shapes, to)
    return withFieldStep(shapes, current, to)
  }
  return { back: go('was'), on: go('now') }
}
