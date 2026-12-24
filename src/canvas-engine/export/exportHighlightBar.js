/**
 * Place an export highlight on the glyphs html2canvas will draw.
 *
 * Range.getClientRects() on a <mark> is the font em box (ascent + descent),
 * not the alphabetic baseline and not the line box. html2canvas then draws
 * the words one full line-box leading below that em box. The leading is
 * the used line-height minus the em box. It changes with the font.
 *
 * Shift the bar down by that measured leading and keep the em-box height,
 * so the baseline sits inside the bar and descenders stay in the descent.
 * If the rect is already a line box, do not add the leading again.
 *
 * After that shift, a scale-2 export of Inter 22px still had no yellow
 * above cap ink and 10 device pixels below the descender. Half of that
 * gap is 2.5 CSS pixels, the middle of the 2–3px range. html2canvas adds
 * a fixed +2 in its baseline probe, so this lift is that remainder, not
 * a second copy of the leading.
 */
export const EXPORT_HIGHLIGHT_LIFT_PX = 2.5

/** A text highlight's paint when export cannot read it from the page. Must equal --writing-highlight (tokens.css). */
export const TEXT_HIGHLIGHT = { background: '#f6d45a', color: '#1a1a1a' }

export function exportHighlightBar(lineRect, metrics = {}) {
  const ascent = Number(metrics.emAscent) || 0
  const descent = Number(metrics.emDescent) || 0
  const em = ascent + descent
  const lineHeight = Number(metrics.lineHeightPx)
  const height = em > 0 ? em : lineRect.height
  const hasLine = Number.isFinite(lineHeight) && lineHeight > 0
  const rectIsEm = !(em > 0 && hasLine)
    || Math.abs(lineRect.height - em) <= Math.abs(lineRect.height - lineHeight)
  const leading = rectIsEm && em > 0 && hasLine
    ? Math.max(0, lineHeight - em)
    : 0
  const lift = rectIsEm && em > 0 && hasLine ? EXPORT_HIGHLIGHT_LIFT_PX : 0
  return {
    left: lineRect.left,
    top: lineRect.top + leading - lift,
    width: lineRect.width,
    height,
  }
}

export function markFontMetrics(mark) {
  const empty = { emAscent: 0, emDescent: 0, lineHeightPx: NaN }
  if (!mark || typeof getComputedStyle !== 'function') return empty
  const cs = getComputedStyle(mark)
  const lineHeightPx = parseFloat(cs.lineHeight)
  let emAscent = 0
  let emDescent = 0
  const doc = mark.ownerDocument
  const canvas = doc?.createElement?.('canvas')
  const ctx = canvas?.getContext?.('2d')
  if (ctx) {
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
    const measured = ctx.measureText('Hgyjpq')
    emAscent = measured.fontBoundingBoxAscent || 0
    emDescent = measured.fontBoundingBoxDescent || 0
  }
  return { emAscent, emDescent, lineHeightPx }
}
