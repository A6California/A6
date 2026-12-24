/**
 * A6 Canvas Engine — Primitive label fitting.
 *
 * A shape's centered label used to take its size from the box alone
 * (`min(w, h) * 0.42`), which is right for "a number inside a circle" — the case
 * the label was built for — and wrong for anything with words in it. A 130px
 * tall tile asked for 48px type whether the label read "3" or
 * "1. Management", and the stylesheet then truncated the overflow to
 * "1. Man…". Em cannot reasonably pre-compute type metrics, so the shape
 * fits its own label instead.
 *
 * The box heuristic is kept as the *ceiling*, so short labels render exactly as
 * they always have; longer ones wrap and step down until they fit.
 *
 * Measurement uses a shared canvas 2D context when the DOM provides one and a
 * deterministic per-character estimator otherwise (unit tests, SSR), mirroring
 * `mindmap/measure.js`. Both routes are monotonic in text length, which is all
 * the fit needs.
 */

export const LABEL_FONT_STACK = 'Inter, system-ui, sans-serif'
export const LABEL_FONT_WEIGHT = 500
export const LABEL_LINE_HEIGHT = 1.25
export const LABEL_MIN_FONT_SIZE = 11
export const LABEL_MAX_FONT_SIZE = 48
/** Ceiling for a shape placed from the toolbar: its label is body text (TYPE.body). */
export const SHAPE_LABEL_MAX_FONT_SIZE = 18

/**
 * A shape's own `labelMaxFontSize` as a fit ceiling: never above it, never
 * above what the box would pick anyway. Undefined when the shape sets none.
 */
export function shapeLabelCeiling(labelMaxFontSize, w, h) {
  const max = labelMaxFontSize == null || labelMaxFontSize === '' ? NaN : Number(labelMaxFontSize)
  if (!(max > 0) || !Number.isFinite(max)) return undefined
  return Math.min(max, idealLabelFontSize(w, h))
}

/**
 * Inter's ink overflows its line box by a couple of px at display sizes, so a
 * label sized to exactly `lines × lineHeight` can still have a descender shaved
 * by `overflow: hidden`. Reserve a slice of the em to keep tails intact.
 */
const LABEL_GLYPH_BLEED = 0.12

/** Reference size for one measurement pass; widths scale linearly from here. */
const REF_SIZE = 100

/**
 * Fraction of the bounding box a centered label may use, per geo. A rectangle
 * gives up nearly all of it; a triangle or star only has a narrow band through
 * the middle before the text crosses an edge.
 */
const LABEL_BOX_RATIO = {
  rectangle: { w: 0.88, h: 0.86 },
  // Capsule ends eat the short axis; keep more of the long axis for words.
  pill: { w: 0.78, h: 0.62 },
  // Icon glyph occupies the center; a short caption still fits in a wide band.
  icon: { w: 0.92, h: 0.34 },
  // A squircle's corners eat into the box, but its edges stay flat, so it gives
  // up only a little more than a rectangle.
  squircle: { w: 0.84, h: 0.82 },
  ellipse: { w: 0.72, h: 0.72 },
  circle: { w: 0.72, h: 0.72 },
  hexagon: { w: 0.78, h: 0.82 },
  diamond: { w: 0.58, h: 0.58 },
  triangle: { w: 0.54, h: 0.44 },
  trapezoid: { w: 0.72, h: 0.8 },
  star: { w: 0.46, h: 0.42 },
}
const DEFAULT_BOX_RATIO = LABEL_BOX_RATIO.rectangle

/** Usable label box in page units for a shape of this geo and size. */
export function labelBoxFor(geo, w, h) {
  const ratio = LABEL_BOX_RATIO[geo] ?? DEFAULT_BOX_RATIO
  return { w: Math.max(0, w * ratio.w), h: Math.max(0, h * ratio.h) }
}

/**
 * The pre-existing box heuristic, now used as the largest size a label may take.
 * Keeping it means single-glyph labels look exactly as they did before.
 */
export function idealLabelFontSize(w, h) {
  return Math.max(12, Math.min(LABEL_MAX_FONT_SIZE, Math.round(Math.min(w, h) * 0.42)))
}

/**
 * Advance widths of Inter Medium in em, measured from the browser and grouped
 * into buckets. Node has no canvas, so the staging tray sizes labels through
 * this table server-side while the canvas renders them with real metrics — the
 * two have to agree or a baked-in size overflows the box it was chosen for.
 */
const GLYPH_EM = (() => {
  const table = new Map()
  const add = (chars, em) => { for (const ch of chars) table.set(ch, em) }
  add(' Iijl', 0.25)
  add('!\',.:;', 0.30)
  add('()/[\\]`t|', 0.35)
  add('1fr', 0.40)
  add('-_{}', 0.45)
  add('"*^', 0.50)
  add('7?Laksvxz', 0.55)
  add('25EFJbcdeghnopquy', 0.60)
  add('034689#$&+<=>BPRSTZ~', 0.65)
  add('ADKVXY', 0.70)
  add('CGHNOQU', 0.75)
  add('w', 0.85)
  add('Mm', 0.90)
  add('%@W', 1.00)
  return table
})()
const GLYPH_EM_FALLBACK = 0.65

/**
 * Summing advances ignores kerning and any glyph outside the table, so the
 * estimate is nudged up: the server erring slightly small on type is invisible,
 * erring large breaks a word across lines.
 */
const ESTIMATE_SAFETY = 1.02

/** Fallback width estimate for Inter Medium, used when no canvas is available. */
export function estimateLabelWidth(text, fontSize = REF_SIZE) {
  let em = 0
  for (const ch of String(text)) em += GLYPH_EM.get(ch) ?? GLYPH_EM_FALLBACK
  return em * fontSize * ESTIMATE_SAFETY
}

/**
 * Greedy word-wrap line count for pre-measured word widths.
 * An unbreakable word wider than the line is split, matching `overflow-wrap`.
 */
function countLines(wordWidths, spaceW, innerW) {
  if (!wordWidths.length) return 1
  if (innerW <= 0) return Infinity
  let lines = 1
  let lineW = 0
  for (const wordW of wordWidths) {
    if (wordW > innerW) {
      const chunks = Math.max(1, Math.ceil(wordW / innerW))
      lines += lineW > 0 ? chunks : chunks - 1
      lineW = wordW % innerW || innerW
      continue
    }
    const next = lineW > 0 ? lineW + spaceW + wordW : wordW
    if (next > innerW) {
      lines += 1
      lineW = wordW
    } else {
      lineW = next
    }
  }
  return lines
}

/**
 * Largest font size at or below the box heuristic at which `label` wraps into
 * the shape's usable label box. Falls back to LABEL_MIN_FONT_SIZE when even that
 * overflows — clipping a genuinely oversized label beats spilling it across the
 * canvas.
 *
 * @returns {number} font size in page units
 */
/** Placeholder word used only to measure an empty editor. */
export const LABEL_EDIT_PROBE = 'Label'

/**
 * Comfortable starting size for an empty editor. FigJam / tldraw start
 * readable, not at the single-glyph ceiling (~42px on a 100px circle).
 */
export const LABEL_EDIT_START_MAX = 22

/**
 * Text used to pick a font size. While editing, fit the live draft so the
 * caret matches the committed look — not the empty-label ceiling.
 */
export function labelTextForFit(committed, draft, isEditing) {
  if (!isEditing) return String(committed ?? '')
  const live = String(draft ?? '').trim()
  if (live) return live
  return String(committed ?? '').trim()
}

function longestWordWidth(paragraphRefWidths) {
  let max = 0
  for (const refWidths of paragraphRefWidths) {
    for (const width of refWidths) {
      if (width > max) max = width
    }
  }
  return max
}

function countParagraphLines(paragraphRefWidths, refSpace, scale, innerW) {
  let total = 0
  for (const refWidths of paragraphRefWidths) {
    total += countLines(refWidths.map(width => width * scale), refSpace * scale, innerW)
  }
  return total || 1
}

function resolveReservedHeight(reserveHeight, size) {
  if (typeof reserveHeight === 'function') return Math.max(0, Number(reserveHeight(size)) || 0)
  return Math.max(0, Number(reserveHeight) || 0)
}

/** Rendered height of a wrapped label, including the glyph bleed allowance. */
export function labelHeightAt(lines, fontSize) {
  return lines * fontSize * LABEL_LINE_HEIGHT + fontSize * LABEL_GLYPH_BLEED
}

/**
 * The label fitting functions that need to know how wide text is.
 *
 * `getContext` returns a 2D canvas context to measure with, or null. The window
 * passes a real one (labelFit.js). Em and the local server have no canvas, so
 * they use `estimatedLabelFit` below, which sizes text from the glyph table.
 */
export function createLabelFit(getContext = () => null) {
  /** Width of one run of label text at a given font size, in px. */
  function measureLabelWidth(text, fontSize = REF_SIZE) {
    const s = String(text)
    if (!s) return 0
    const ctx = getContext()
    if (ctx) {
      ctx.font = `${LABEL_FONT_WEIGHT} ${fontSize}px ${LABEL_FONT_STACK}`
      const w = ctx.measureText(s).width
      if (w > 0) return w
    }
    return estimateLabelWidth(s, fontSize)
  }

  function measureParagraphWordWidths(text) {
    return String(text).split(/\r?\n/).map((paragraph) => {
      const words = paragraph.split(/\s+/).filter(Boolean)
      return words.map(word => measureLabelWidth(word, REF_SIZE))
    })
  }

  /**
   * Auto size while the label editor is open. Empty starts modest so the
   * placeholder fits; typed text uses the same fitter as display.
   */
  function fitEditingLabelFontSize(draft, committed, w, h, geo = 'rectangle', maxSize, options) {
    const live = labelTextForFit(committed, draft, true)
    if (!live) {
      return Math.min(
        LABEL_EDIT_START_MAX,
        fitLabelFontSize(LABEL_EDIT_PROBE, w, h, geo, maxSize, options),
      )
    }
    return fitLabelFontSize(live, w, h, geo, maxSize, options)
  }

  function fitLabelFontSize(label, w, h, geo = 'rectangle', maxSize, options = {}) {
    const ceiling = Math.round(maxSize ?? idealLabelFontSize(w, h))
    const text = String(label ?? '').trim()
    if (!text) return ceiling

    const box = labelBoxFor(geo, w, h)
    if (box.w <= 0 || box.h <= 0) return LABEL_MIN_FONT_SIZE

    // One measurement pass at REF_SIZE; text width is linear in font size.
    // Split on explicit newlines first so hard breaks match wrapLabelLines and
    // CSS `white-space: pre-wrap`.
    const paragraphRefWidths = measureParagraphWordWidths(text)
    const refSpace = measureLabelWidth(' ', REF_SIZE)
    const refLongestWord = longestWordWidth(paragraphRefWidths)
    const reserveHeight = options?.reserveHeight

    const heightFits = (size) => {
      const availH = box.h - resolveReservedHeight(reserveHeight, size)
      if (availH <= 0) return false
      const scale = size / REF_SIZE
      const lines = countParagraphLines(paragraphRefWidths, refSpace, scale, box.w)
      return labelHeightAt(lines, size) <= availH
    }

    // Prefer a size where every word stays whole. Splitting "safeguarding" across
    // two lines with no hyphen is worse to read than simply setting it smaller.
    for (let size = ceiling; size >= LABEL_MIN_FONT_SIZE; size -= 1) {
      if (refLongestWord * (size / REF_SIZE) > box.w) continue
      if (heightFits(size)) return size
    }

    // A single word too wide for the box at any size — let CSS break it rather
    // than overflow, and take the largest size that still fits vertically.
    for (let size = ceiling; size > LABEL_MIN_FONT_SIZE; size -= 1) {
      if (heightFits(size)) return size
    }
    return LABEL_MIN_FONT_SIZE
  }

  /**
   * The actual lines a label wraps into, for renderers that cannot wrap text
   * themselves — SVG `<text>` has no flow, so the exporter has to lay out the
   * lines it would have seen on canvas or the export stops matching the canvas.
   *
   * @returns {string[]}
   */
  function wrapLabelLines(label, fontSize, innerW) {
    const text = String(label ?? '').trim()
    if (!text) return []
    if (!(innerW > 0)) return [text]

    const lines = []
    for (const paragraph of text.split('\n')) {
      const words = paragraph.split(/\s+/).filter(Boolean)
      if (!words.length) {
        lines.push('')
        continue
      }
      let line = ''
      for (const word of words) {
        const candidate = line ? `${line} ${word}` : word
        if (line && measureLabelWidth(candidate, fontSize) > innerW) {
          lines.push(line)
          line = word
        } else {
          line = candidate
        }
      }
      if (line) lines.push(line)
    }
    return lines
  }

  /**
   * One font size that fits every label in a set of same-sized cells — the
   * smallest of their individual fits.
   *
   * Fitting each tile independently is correct per tile and wrong per grid: a row
   * of identical tiles reading "1. Management" at 32px beside "2. Youth voice" at
   * 48px looks like a mistake, because the tiles claim to be peers. Callers that
   * lay out a set (the staging tray) size the set; a lone shape still fits itself.
   *
   * @returns {number} font size in page units
   */
  function fitUniformLabelFontSize(labels, w, h, geo = 'rectangle', maxSize) {
    const worded = (Array.isArray(labels) ? labels : []).filter(label => String(label ?? '').trim())
    if (!worded.length) return Math.round(maxSize ?? idealLabelFontSize(w, h))
    return worded.reduce(
      (smallest, label) => Math.min(smallest, fitLabelFontSize(label, w, h, geo, maxSize)),
      Infinity,
    )
  }

  return { measureLabelWidth, fitEditingLabelFontSize, fitLabelFontSize, wrapLabelLines, fitUniformLabelFontSize }
}

/** Label fitting with no canvas: every width comes from the glyph table. */
export const estimatedLabelFit = createLabelFit()
