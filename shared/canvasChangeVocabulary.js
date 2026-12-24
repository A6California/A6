/**
 * The words the canvas observer is allowed to use for a change.
 *
 * A closed set, one verb per entry, shared by the chronicle strip and the
 * chronology handed to Em so both describe the same tick the same way.
 *
 * Reading order is deliberate: the verb classifies, the labels carry the
 * content, and a count only appears when the labels do not already account for
 * everything that changed. "Added ferry times, Del Mare house" needs no number;
 * "Added ferry times, Del Mare house +1" says there was one more thing with no
 * text to name it.
 */

export const CANVAS_CHANGE_VERBS = {
  add: 'Added',
  remove: 'Removed',
  edit: 'Rewrote',
  move: 'Moved',
  group: 'Grouped',
  separate: 'Separated',
  mixed: 'Reworked',
}

const FALLBACK_VERB = 'Changed'

/**
 * Structural reorganisation says more about the work than the raw operation
 * did, so it outranks the shape-level kind.
 *
 * @param {object} entry timeline entry
 * @returns {string} key into CANVAS_CHANGE_VERBS
 */
export function classifyCanvasChange(entry) {
  if (entry?.structure === 'grouped') return 'group'
  if (entry?.structure === 'separated') return 'separate'
  const kind = typeof entry?.kind === 'string' ? entry.kind : ''
  return CANVAS_CHANGE_VERBS[kind] ? kind : 'mixed'
}

function itemCount(entry, key) {
  if (key === 'add') return Number(entry?.added || 0)
  if (key === 'remove') return Number(entry?.removed || 0)
  if (key === 'edit') return Number(entry?.edited || 0)
  if (key === 'move') return Number(entry?.moved || 0)
  return (
    Number(entry?.added || 0)
    + Number(entry?.removed || 0)
    + Number(entry?.edited || 0)
    + Number(entry?.moved || 0)
  )
}

/**
 * One line describing what changed. Verb first, labels next, count last and
 * only when it adds something the labels did not.
 *
 * @param {object} entry timeline entry
 * @returns {string}
 */
export function describeCanvasChange(entry) {
  const key = classifyCanvasChange(entry)
  const verb = CANVAS_CHANGE_VERBS[key] || FALLBACK_VERB
  const labels = (Array.isArray(entry?.labels) ? entry.labels : [])
    .filter((label) => typeof label === 'string' && label.trim())
    .map((label) => label.trim())
  const total = itemCount(entry, key)

  if (!labels.length) return total ? `${verb} ${total}` : verb

  const unnamed = Math.max(0, total - labels.length)
  return `${verb} ${labels.join(', ')}${unnamed ? ` +${unnamed}` : ''}`
}
