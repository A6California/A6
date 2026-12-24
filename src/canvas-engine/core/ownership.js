/**
 * Whose work a part of a drawn page or tray is.
 *
 * A6 tags the parts it draws for a page or tray with `meta.source: 'layout:…'`.
 * That says where a part came from, and it stays true. It does not say whose
 * the part is now: when a person rewrites a heading, or pastes a copy of a
 * card, that is their work, and a redraw must treat it as such (A6-661).
 *
 * An edit is recognised, not reported. Each time Em writes a part, the board
 * engine keeps a fingerprint of its words and look in `meta.drawn`. A part
 * that no longer matches was changed by someone else, whichever menu, editor
 * or key they used. What the canvas writes on its own (place, size, fitted
 * height, a drawn diagram, a picture's address or description) is not in the
 * fingerprint, so it never counts. Undoing the edit makes the part match again.
 *
 * Two fields record what the fingerprint cannot. They are apart, because a
 * part can be both a copy and rewritten:
 *   meta.theirs  'copy': a person's paste, duplicate or Option-drag of a part
 *                'item': an item of the board that a page or tray took in
 *   meta.edited  Em changed a part after the person did, so it stays theirs
 *
 * Not seen: a picture's crop, which the canvas also writes when it opens and
 * closes the crop, and a part that was only moved or resized.
 *
 * A part drawn before fingerprints has none, and counts as A6's until Em next
 * writes it. One a tray took in back then (`meta.adopted`) counts as the
 * person's: nothing says any more who made it. Board core: no store and no page.
 */
import { fingerprint } from '../../../shared/svgKitProgram.js'
import { LOOK } from '../shapes/shapeLook.js'

/** The props a person writes or styles. Nothing the canvas sets on its own may be added here. */
const AUTHORED_PROPS = [...new Set([
  'content', 'htmlContent', 'text', 'title', 'label', 'source', 'geo', 'icon', 'variant',
  'matteCaption', 'matteFrame', 'hairlineBorder',
  'fontFamily', 'fontStyle', 'letterSpacing', 'lineHeight', 'textTransform', 'verticalAlign',
  'colorTint', 'borderRadius', 'strokeWidth', 'routing', 'arrowheadStart', 'arrowheadEnd',
  ...Object.values(LOOK).flatMap((words) => Object.values(words)),
])].sort()

/** A part A6 drew for a page or tray, or a copy of one. */
const isLayoutPart = (shape) => String(shape?.meta?.source || '').startsWith('layout:')

function drawnAs(shape) {
  const props = shape.props || {}
  return fingerprint(JSON.stringify(AUTHORED_PROPS.filter((key) => props[key] != null).map((key) => [key, props[key]])))
}

const withMeta = (shape, meta) => ({ ...shape, meta: { ...shape.meta, ...meta } })

/** Taken into a tray before fingerprints, when `adopted` was all a tray wrote down. */
const isOldAdopted = (shape) => Boolean(shape.meta.adopted && !shape.meta.drawn)

/** A copy a person made of a part. It never belonged to the page it was copied from. */
export const isPersonsCopy = (shape) => isLayoutPart(shape) && shape.meta.theirs === 'copy'

/** Was this part, or this copy of one, rewritten or restyled by a person? */
export function isPersonsEdit(shape) {
  if (!isLayoutPart(shape)) return false
  const { edited, drawn } = shape.meta
  return Boolean(edited || (drawn && drawn !== drawnAs(shape)))
}

/** Is this part the person's now: their copy, their edit, or an item of theirs that was taken in? */
export const isPersonsWork = (shape) => isPersonsEdit(shape) || (isLayoutPart(shape) && (Boolean(shape.meta.theirs) || isOldAdopted(shape)))

/** A shape a person just copied, marked as theirs. Other shapes come back as they are. */
export const asPersonsCopy = (shape) => (isLayoutPart(shape) ? withMeta(shape, { theirs: 'copy' }) : shape)

/** A part as Em just made it. Whatever it was made from, it is hers. */
export function asDrawn(shape) {
  if (!isLayoutPart(shape)) return shape
  const { theirs: _theirs, edited: _edited, adopted: _adopted, ...meta } = shape.meta
  return { ...shape, meta: { ...meta, drawn: drawnAs(shape) } }
}

/** Where a part Em is changing came from, when not from her: a person's copy, or an item of the board. */
function theirsBefore(was) {
  if (!isLayoutPart(was) || isOldAdopted(was)) return was.meta?.theirs || 'item'
  return was.meta.theirs
}

/**
 * A part after Em changed it. One that was the person's stays theirs.
 * `adopted` is set on every item a tray moves, also on one Em drew: it is kept
 * only where the item is the person's, so both marks say the same.
 */
function afterEmsChange(was, now) {
  const theirs = theirsBefore(was)
  const edited = isPersonsEdit(was)
  return withMeta(now, {
    drawn: drawnAs(now),
    ...(theirs ? { theirs } : {}),
    ...(edited ? { edited } : {}),
    ...(now.meta.adopted ? { adopted: Boolean(theirs || edited) } : {}),
  })
}

/** Did A6 draw this part with these words in it? True also when a person has rewritten them since, as long as that is all they changed. */
export function drawnWithProps(shape, words) {
  if (!isLayoutPart(shape) || !shape.meta.drawn) return false
  const { htmlContent: _rich, ...props } = shape.props || {}
  return shape.meta.drawn === drawnAs({ props: { ...props, ...words } })
}

/** The shapes after a step of Em's that changed `ids`, with who made each part kept. */
export function keepingOwners(before, after, ids) {
  const changed = ids.filter((id) => before[id] && after[id] && before[id] !== after[id] && isLayoutPart(after[id]))
  if (!changed.length) return after
  return { ...after, ...Object.fromEntries(changed.map((id) => [id, afterEmsChange(before[id], after[id])])) }
}
