/**
 * A6 Canvas Engine — Mind-Map node sizing.
 *
 * Nodes auto-size to their label: width grows from NODE_W up to NODE_MAX_W on
 * a single line, then the label wraps and height grows instead. Metrics mirror
 * the `.nce-mindnode` stylesheet (Inter 14px/500, 8px 14px padding, 1px border,
 * border-box) so the measured box matches what CSS renders.
 *
 * `createNodeMeasure` takes the function that gives a canvas 2D context to
 * measure with. Without one, widths come from a deterministic per-character
 * estimator (unit tests, SSR) — both routes are monotonic in text length, which
 * is all layout correctness needs.
 */

export const NODE_W = 168
export const NODE_H = 44
export const NODE_MAX_W = 320

export const NODE_FONT = '500 14px Inter, system-ui, sans-serif'
const LINE_H = 18.2 // 14px × 1.3 line-height
const PAD_X = 30 // 14px padding ×2 + 1px border ×2
const PAD_Y = 18 // 8px padding ×2 + 1px border ×2

/**
 * Fallback width estimate for one line of Inter Medium 14px. Coarse per-glyph
 * classes; only monotonicity and rough scale matter.
 */
export function estimateTextWidth(text) {
  let w = 0
  for (const ch of String(text)) {
    if ('iljI.,:;!|\'’`'.includes(ch)) w += 4.2
    else if ('ftr()[]{} "'.includes(ch)) w += 5.6
    else if ('mwMW@'.includes(ch)) w += 12.4
    else if (ch >= 'A' && ch <= 'Z') w += 9.6
    else w += 7.9
  }
  return w
}

/** Widest a decision's words run before they wrap, in px. */
export const DECISION_TEXT_MAX_W = 150
/** A decision diamond's width and height for words of a given box: tw/w + th/h stays near 0.9. */
const DECISION_W = (textW) => Math.ceil(textW * 1.7 + 24)
const DECISION_H = (textH) => Math.ceil(textH * 2.2 + 20)
export const DECISION_MIN_H = 72

/** Width the words of a decision of width `w` wrap at (the inverse of DECISION_W). */
export function decisionTextWidth(w) {
  return Math.max(40, Math.floor((w - 24) / 1.7))
}

/**
 * The node sizing functions that need to know how wide text is.
 *
 * `getContext` returns a 2D canvas context to measure with, or null. The window
 * passes a real one (measure.js). Em and the local server have no canvas, so
 * they use `estimatedNodeMeasure` below, which sizes text from the estimate.
 */
export function createNodeMeasure(getContext = () => null) {
  /** Width of one line of node-label text in px. */
  function measureTextWidth(text) {
    const s = String(text)
    if (!s) return 0
    const ctx = getContext()
    if (ctx) {
      ctx.font = NODE_FONT
      const w = ctx.measureText(s).width
      if (w > 0) return w
    }
    return estimateTextWidth(s)
  }

  /** Greedy word-wrap: number of lines the label needs at a given inner width. */
  function countWrappedLines(text, innerW) {
    let lines = 0
    for (const paragraph of String(text).split('\n')) {
      const words = paragraph.split(/\s+/).filter(Boolean)
      if (!words.length) {
        lines += 1
        continue
      }
      const spaceW = measureTextWidth(' ')
      let lineW = 0
      lines += 1
      for (const word of words) {
        const wordW = measureTextWidth(word)
        if (wordW > innerW) {
          // Unbreakable word longer than the line — CSS break-word splits it.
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
    }
    return Math.max(1, lines)
  }

  /**
   * A decision diamond for a label. The words wrap at DECISION_TEXT_MAX_W and the
   * diamond is drawn around them: a w×h diamond holds a centred tw×th box when
   * tw/w + th/h ≤ 1, and these sizes keep that near 0.9, so the words sit inside
   * the diamond's edges, never across them.
   * @returns {{ w: number, h: number }}
   */
  function measureDecisionSize(label) {
    const text = String(label ?? '').trim()
    const widest = Math.max(0, ...text.split('\n').map(measureTextWidth))
    const textW = Math.min(DECISION_TEXT_MAX_W, Math.max(40, Math.ceil(widest)))
    const w = Math.max(NODE_W, DECISION_W(textW))
    const lines = countWrappedLines(text || ' ', decisionTextWidth(w))
    return { w, h: Math.max(DECISION_MIN_H, DECISION_H(lines * LINE_H)) }
  }

  /**
   * Node box for a label. Single line up to NODE_MAX_W, then wrap + grow height.
   * `decision`: a Flow decision, drawn as a diamond around its words.
   * @returns {{ w: number, h: number }}
   */
  function measureNodeSize(label, { decision = false } = {}) {
    if (decision) return measureDecisionSize(label)
    const text = String(label ?? '').trim()
    if (!text) return { w: NODE_W, h: NODE_H }

    const singleLine = !text.includes('\n')
    const textW = singleLine
      ? measureTextWidth(text)
      : Math.max(...text.split('\n').map(measureTextWidth))
    const oneLineW = Math.ceil(textW) + PAD_X

    if (singleLine && oneLineW <= NODE_MAX_W) {
      return { w: Math.max(NODE_W, oneLineW), h: NODE_H }
    }

    const w = Math.min(NODE_MAX_W, Math.max(NODE_W, oneLineW))
    const lines = countWrappedLines(text, w - PAD_X)
    const h = Math.max(NODE_H, Math.ceil(lines * LINE_H) + PAD_Y)
    return { w, h }
  }

  return { measureTextWidth, measureDecisionSize, measureNodeSize }
}

/** Node sizing with no canvas: every width comes from the estimate. */
export const estimatedNodeMeasure = createNodeMeasure()
