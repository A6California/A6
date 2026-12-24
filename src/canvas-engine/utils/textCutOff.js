/**
 * Text that A6 draws cut off: more words than the item's box can show.
 *
 * Used for what Em is told after an edit (server/agent-v2/scene/editResult.js,
 * A6-618). It measures with A6's own fitters, the ones that size the items on
 * the canvas, so the report agrees with what the person sees:
 *
 *   note (sticky or card)  noteContentFitCore.js. Judged only when the note
 *                          cannot grow to its text: its size is locked
 *                          (fitPolicy "fixed", lockSize, or resized by hand,
 *                          fixedHeight), or it is already as tall as A6 lets
 *                          that kind of note grow. Any other note grows.
 *                          A note's own fit record (meta.contentFit), when it
 *                          still matches the note, wins over the estimate.
 *   shape with a label     labelFitCore.js. The label is drawn at its set size,
 *                          or at the size A6 fits it to; at the smallest
 *                          size a long label can still be cut off.
 *
 * Text boxes are not judged here: the canvas unlocks a fixed-height text box
 * whose words overflow it and grows it (TextShape.jsx, A6-317). Mind-map
 * nodes measure themselves, a frame's name sits above the frame, arrow labels
 * size to their words, and a document scrolls.
 */
import { NOTE_FIT_DEFAULTS, estimatedNoteFit, noteFitRecordSaysItFits } from './noteContentFitCore.js'
import { DEFAULT_NOTE_VARIANT } from './stickyRichness.js'
import { estimatedLabelFit, shapeLabelCeiling, labelBoxFor, labelHeightAt } from './labelFitCore.js'

// Em runs with no window, so widths here are the estimates the fitters fall back to.
const { noteTextOverflows } = estimatedNoteFit
const { fitLabelFontSize, measureLabelWidth, wrapLabelLines } = estimatedLabelFit

const finite = (value) => (value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value))

function noteText(props = {}) {
  const html = props.htmlContent
  return (typeof html === 'string' && html ? html : null) ?? props.content ?? props.text ?? ''
}

/** A note that A6 will not make taller for its text. */
function noteCannotGrow(shape, variant) {
  const props = shape.props || {}
  const meta = shape.meta || {}
  if (props.fixedHeight === true || meta.lockSize === true) return true
  if ((props.fitPolicy ?? meta.fitPolicy) === 'fixed') return true
  const tallest = (NOTE_FIT_DEFAULTS[variant] || NOTE_FIT_DEFAULTS.sticky).maxH
  return Number(shape.h) >= tallest
}

function noteCutOff(shape) {
  const props = shape.props || {}
  const variant = props.variant === 'sticky' ? 'sticky' : props.variant === 'card' ? 'card' : DEFAULT_NOTE_VARIANT
  if (!noteCannotGrow(shape, variant)) return false
  const text = noteText(props)
  // A6 just fitted this note to this text and saw it fit: trust the measure that drew it.
  if (noteFitRecordSaysItFits(shape, text)) return false
  return noteTextOverflows({ text, variant, fontSize: finite(props.fontSize) ?? undefined, w: Number(shape.w), h: Number(shape.h) })
}

/** Lines a label takes at this size, counting a word too wide for the line as the lines CSS breaks it into. */
function labelLines(label, size, width) {
  return wrapLabelLines(label, size, width)
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(measureLabelWidth(line, size) / width)), 0)
}

function labelCutOff(shape) {
  const props = shape.props || {}
  const label = String(props.label ?? '').replace(/<[^>]+>/g, ' ').trim()
  const w = Number(shape.w)
  const h = Number(shape.h)
  if (!label || !(w > 0) || !(h > 0)) return false
  const geo = props.geo || 'rectangle'
  // Same order PrimitiveShape.jsx reads: the set size, then its alias, then the fit.
  const size = finite(props.labelFontSize) ?? finite(props.fontSize) ?? fitLabelFontSize(label, w, h, geo, shapeLabelCeiling(props.labelMaxFontSize, w, h))
  const box = labelBoxFor(geo, w, h)
  if (props.labelIcon && geo !== 'icon') {
    const badge = Math.round(size * 1.5) + Math.round(size * 0.4)
    box.h = Math.max(size, box.h - badge)
  }
  if (box.w <= 0 || box.h <= 0) return true
  return labelHeightAt(labelLines(label, size, box.w), size) > box.h + 1
}

/**
 * Ids of the notes and shapes on this board whose text A6 draws cut off.
 * @param {Record<string, object>} shapes
 * @returns {string[]}
 */
export function itemsWithTextCutOff(shapes = {}) {
  const out = []
  for (const [id, shape] of Object.entries(shapes || {})) {
    if (!shape) continue
    if (shape.type === 'note' ? noteCutOff(shape) : shape.type === 'primitive' ? labelCutOff(shape) : false) out.push(id)
  }
  return out
}

/** Kinds of item whose cut-off text this module judges (the lint's estimate is not used for them). */
export const CUT_OFF_KINDS = Object.freeze(['note', 'primitive'])
