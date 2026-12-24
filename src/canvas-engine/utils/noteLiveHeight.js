/**
 * Real-DOM height measurement for live TipTap notes (cards and stickies).
 *
 * Measures the actual rendered `.ProseMirror` block bottom and padding inside
 * `.nce-note__tiptap-wrap` at any canvas zoom, avoiding heuristic drift on
 * fonts, headings, lists, blank paragraphs, or trailing returns.
 */

export const MAX_LIVE_NOTE_HEIGHT = 4000

function lastChildBottomMargin(pm) {
  const lastEl = pm.lastElementChild
  if (!lastEl) return 0
  return parseFloat(getComputedStyle(lastEl).marginBottom) || 0
}

function measureUnrotatedBottom(pm, offsetW, padTop) {
  const pmRect = pm.getBoundingClientRect()
  if (!(pmRect.width > 0)) return null
  const zoom = pmRect.width / offsetW
  if (!(zoom > 0) || !Number.isFinite(zoom)) return null
  const lastEl = pm.lastElementChild
  if (!lastEl) return padTop
  const bottom = (lastEl.getBoundingClientRect().bottom - pmRect.top) / zoom
  return Math.max(padTop, bottom + lastChildBottomMargin(pm))
}

function measureRotatedBottom(pm, padTop) {
  const lastEl = pm.lastElementChild
  if (!lastEl) return padTop
  const bottom = lastEl.offsetTop + lastEl.offsetHeight
  return Math.max(padTop, bottom + lastChildBottomMargin(pm))
}

function noteWrapAndEditor(containerEl) {
  if (!containerEl) return null
  const wrap = containerEl.querySelector('.nce-note__tiptap-wrap')
  const pm = containerEl.querySelector('.ProseMirror')
  if (!wrap || !pm) return null
  const offsetW = pm.offsetWidth || containerEl.offsetWidth || 0
  return offsetW > 0 ? { wrap, pm, offsetW } : null
}

function overflowScrollHeight(containerEl, wrap, pm) {
  const scrollH = Math.max(pm.scrollHeight || 0, wrap.scrollHeight || 0)
  return scrollH > containerEl.clientHeight ? scrollH : 0
}

/**
 * Measure the height (in board/page pixels) needed to display the live note
 * editor without vertical scrolling or clipping. Returns `null` when DOM layout
 * metrics are unavailable (e.g., jsdom).
 *
 * @param {HTMLElement | null} containerEl
 * @param {{ rotation?: number }} [opts]
 * @returns {number | null}
 */
export function measureNoteLiveHeight(containerEl, { rotation = 0 } = {}) {
  const nodes = noteWrapAndEditor(containerEl)
  if (!nodes) return null
  const { wrap, pm, offsetW } = nodes

  const cs = getComputedStyle(pm)
  const padTop = parseFloat(cs.paddingTop) || 0
  const padBottom = parseFloat(cs.paddingBottom) || 0
  const isRotated = Math.abs(rotation) > 0.01

  const contentBottom = isRotated
    ? measureRotatedBottom(pm, padTop)
    : measureUnrotatedBottom(pm, offsetW, padTop)
  if (contentBottom == null) return null

  const exactH = contentBottom + padBottom
  const measured = Math.ceil(Math.max(exactH, overflowScrollHeight(containerEl, wrap, pm)))
  return measured > 0 ? Math.min(MAX_LIVE_NOTE_HEIGHT, measured) : null
}
