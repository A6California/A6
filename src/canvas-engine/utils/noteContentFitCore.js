/**
 * Note / sticky content fit — size the box (then font) so Em-authored text
 * is readable without clipping.
 *
 * Policy (default `grow-then-shrink`) — height-only growth (A6-375):
 *  1. Prefer the variant's design font (sticky 24 / card 14)
 *  2. Keep the given width fixed (gutter alignment); grow height within caps
 *  3. If still overflowing, shrink font down to a readable floor
 *  4. Beyond that, return the max box + min font (UI may still scroll)
 *
 * Width is an input the fitter respects — never a free variable. Only creation
 * defaults snap to the 80px grid; live / manually resized widths are left alone.
 *
 * vs `shrink-font`: that policy keeps both width and height fixed and only
 * shrinks type. `grow-then-shrink` still grows height (and may soft-shrink for
 * density); the two remain distinct.
 *
 * Mirrors mindmap `measure.js` (canvas 2D + monotonic estimator fallback).
 * Metrics track `.nce-note--sticky` / `.nce-note--card` padding + line-height.
 *
 * Creation defaults live in noteSizeDefaults.js (SSOT). Fit profiles use those
 * as defaultW/H; minW/H stay slightly lower so explicit smaller boxes (e.g.
 * fitPolicy:fixed at 150×150) are not clamped up on autofit entry.
 */

import { NOTE_SIZE_DEFAULTS } from './noteSizeDefaults.js'

/** @typedef {'sticky' | 'card'} NoteVariant */
/** @typedef {'grow-then-shrink' | 'grow-box' | 'shrink-font' | 'fixed'} NoteFitPolicy */

export { NOTE_SIZE_DEFAULTS }

export const NOTE_FIT_DEFAULTS = {
  sticky: {
    preferFont: 24,
    minFont: 20,
    defaultW: NOTE_SIZE_DEFAULTS.sticky.w,
    defaultH: NOTE_SIZE_DEFAULTS.sticky.h,
    minW: 150,
    minH: 150,
    maxW: 320,
    maxH: 640,
    padX: 62, // 31px on both sides — .nce-note--sticky
    padY: 50, // 24px top + 26px bottom
    lineHeight: 1.25,
    fontWeight: 500,
    fontFamilyCss: 'Georgia, "Times New Roman", Times, serif',
    // Soft density: above this word count, prefer shrinking type even if the
    // max box could still hold 24px (avoids edge-clipped multi-line stickies).
    softWordThreshold: 6,
    comfortMaxLines: 3,
  },
  card: {
    preferFont: 14,
    minFont: 12,
    defaultW: NOTE_SIZE_DEFAULTS.card.w,
    defaultH: NOTE_SIZE_DEFAULTS.card.h,
    minW: 200,
    minH: 120,
    maxW: 560,
    maxH: 800,
    padX: 64, // 32px left + 32px right — .nce-note--card
    padY: 64, // 32px top + 32px bottom
    lineHeight: 1.45,
    fontWeight: 500,
    fontFamilyCss: 'Inter, system-ui, sans-serif',
    softWordThreshold: 40,
    comfortMaxLines: 12,
  },
}

/** Coarse glyph widths for Georgia/Inter-ish 1em — scaled by fontSize. */
function estimateEmWidth(text) {
  let em = 0
  for (const ch of String(text)) {
    if ('iljI.,:;!|\'’`'.includes(ch)) em += 0.28
    else if ('ftr()[]{} "'.includes(ch)) em += 0.38
    else if ('mwMW@'.includes(ch)) em += 0.92
    else if (ch >= 'A' && ch <= 'Z') em += 0.72
    else em += 0.55
  }
  return em
}

export function plainTextFromNoteContent(value) {
  return String(value || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h1|h2|h3|li|div)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function paragraphCount(text) {
  return Math.max(1, String(text).split('\n').filter(p => p.trim().length).length)
}

function wordCount(text) {
  return String(text).trim().split(/\s+/).filter(Boolean).length
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n))
}

function isDefaultNoteSize(w, h, variant) {
  const d = NOTE_SIZE_DEFAULTS[variant] || NOTE_SIZE_DEFAULTS.sticky
  if (w == null && h == null) return true
  const ww = w ?? d.w
  const hh = h ?? d.h
  return ww === d.w && hh === d.h
}

/**
 * Whether Em should auto-fit this note.
 * Skip when the caller locked size (`fitPolicy: 'fixed'` / `lockSize`).
 */
export function shouldAutoFitNote({
  fitPolicy,
  lockSize,
  w,
  h,
  variant = 'sticky',
  explicitSize = false,
} = {}) {
  if (lockSize === true) return false
  if (fitPolicy === 'fixed') return false
  if (explicitSize && !isDefaultNoteSize(w, h, variant)) {
    // Intentional non-default size: still fit if content would overflow
    // (grow-then-shrink uses the provided box as the starting floor).
    return true
  }
  return true
}

const FIT_FONT_CSS = {
  serif: NOTE_FIT_DEFAULTS.sticky.fontFamilyCss,
  sans: NOTE_FIT_DEFAULTS.card.fontFamilyCss,
  mono: '"SF Mono", "Courier New", Consolas, monospace',
}

function resolveFitProfile(variant, fontFamily) {
  const base = NOTE_FIT_DEFAULTS[variant] || NOTE_FIT_DEFAULTS.sticky
  const fontFamilyCss = FIT_FONT_CSS[fontFamily]
  return fontFamilyCss && fontFamilyCss !== base.fontFamilyCss
    ? { ...base, fontFamilyCss }
    : base
}

/**
 * What a note keeps in `meta.contentFit`: the verdict, and the box, font and
 * text length it was measured at, so a reader can tell whether it still holds.
 */
function noteFitRecord(fitted, text) {
  return {
    strategy: fitted.strategy,
    overflow: fitted.overflow,
    lines: fitted.lines,
    w: fitted.w,
    h: fitted.h,
    fontSize: fitted.fontSize,
    chars: plainTextFromNoteContent(text).length,
  }
}

/**
 * Whether the note's own fit record says its text fits, and still describes
 * the note as it is now (same box, font and text length). The fit that wrote
 * it ran where the note is drawn, with the browser's own text measure; Node
 * only has an estimate, which can count a line more on a narrow card.
 */
export function noteFitRecordSaysItFits(shape, text) {
  const record = shape?.meta?.contentFit
  if (!record || record.overflow !== false) return false
  return record.w === Number(shape.w)
    && record.h === Number(shape.h)
    && record.fontSize === Number(shape.props?.fontSize)
    && record.chars === plainTextFromNoteContent(text).length
}

/**
 * The width one line of text needs in a text box, at its font size, with
 * heading marks (# ## ###) read as the headings they become.
 *
 * @param {string} text
 * @param {number} [fontSize]
 * @returns {{ lineWidth: number, lines: number, lineHeight: number }}
 */
export function textLineMetrics(text, fontSize = 18) {
  const scale = { 1: 1.4, 2: 1.25, 3: 1.1 }
  let lineWidth = 0
  let height = 0
  const rows = String(text ?? '').split('\n').filter((row) => row.trim())
  for (const row of rows.length ? rows : ['']) {
    const heading = /^\s{0,3}(#{1,3})\s+/.exec(row)
    const size = fontSize * (heading ? scale[heading[1].length] : 1)
    const plain = row.replace(/^\s{0,3}#{1,3}\s+/, '').replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/[*_`~]/g, '')
    const weight = heading ? 1.08 : 1
    lineWidth = Math.max(lineWidth, estimateEmWidth(plain) * size * weight)
    height += size * 1.45
  }
  return { lineWidth: Math.ceil(lineWidth), lines: rows.length || 1, lineHeight: Math.ceil(height) }
}


/**
 * The note fitting functions that need to know how wide text is.
 *
 * `getContext` returns a 2D canvas context to measure with, or null. The window
 * passes a real one (noteContentFit.js). Em and the local server have no
 * canvas, so they use `estimatedNoteFit` below, which sizes text from coarse
 * glyph widths.
 */
export function createNoteFit(getContext = () => null) {
  function measureLineWidth(text, fontSize, fontWeight, fontFamilyCss) {
    const s = String(text)
    if (!s) return 0
    const ctx = getContext()
    if (ctx) {
      ctx.font = `${fontWeight} ${fontSize}px ${fontFamilyCss}`
      const w = ctx.measureText(s).width
      if (w > 0) return w
    }
    return estimateEmWidth(s) * fontSize
  }

  function countWrappedLines(text, innerW, fontSize, fontWeight, fontFamilyCss) {
    let lines = 0
    const spaceW = measureLineWidth(' ', fontSize, fontWeight, fontFamilyCss)
    for (const paragraph of String(text).split('\n')) {
      const words = paragraph.split(/\s+/).filter(Boolean)
      if (!words.length) {
        lines += 1
        continue
      }
      let lineW = 0
      lines += 1
      for (const word of words) {
        const wordW = measureLineWidth(word, fontSize, fontWeight, fontFamilyCss)
        if (wordW > innerW) {
          const chunks = Math.max(1, Math.ceil(wordW / Math.max(1, innerW)))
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

  function neededHeight(text, boxW, fontSize, profile) {
    const innerW = Math.max(8, boxW - profile.padX)
    const lines = countWrappedLines(
      text,
      innerW,
      fontSize,
      profile.fontWeight,
      profile.fontFamilyCss,
    )
    // Rich sticky/card bodies use `.nce-note__body--rich p { margin-bottom: 0.2em }`
    // plus serif descenders — pure line×lh+pad under-measures and clips the last line.
    // Keep slack modest: a near-half-line cushion sized notes up before content needed it.
    const richMargin = Math.ceil(Math.max(0, paragraphCount(text) - 1) * fontSize * 0.2)
    const slack = Math.ceil(fontSize * profile.lineHeight * 0.2)
    return Math.ceil(lines * fontSize * profile.lineHeight + profile.padY + richMargin + slack)
  }

  /**
   * @param {object} opts
   * @param {string} [opts.text]
   * @param {NoteVariant} [opts.variant]
   * @param {number} [opts.fontSize]
   * @param {string} [opts.fontFamily]
   * @param {number} [opts.w]
   * @param {number} [opts.h]
   * @param {NoteFitPolicy} [opts.fitPolicy]
   * @returns {{ w: number, h: number, fontSize: number, overflow: boolean, strategy: string, lines: number }}
   */
  function fitNoteToContent({
    text,
    variant = 'sticky',
    fontSize,
    fontFamily,
    w,
    h,
    fitPolicy = 'grow-then-shrink',
  } = {}) {
    const profile = resolveFitProfile(variant, fontFamily)
    const plain = plainTextFromNoteContent(text)
    // Autofit may not shrink below minFont, but an explicit request (18pt on a
    // checklist drop) must not be floored up to the sticky default of 20.
    const preferFont = fontSize != null && Number.isFinite(fontSize)
      ? clamp(Math.round(fontSize), 8, 72)
      : profile.preferFont

    let boxW = clamp(Math.round(w ?? profile.defaultW), profile.minW, profile.maxW)
    let boxH = clamp(Math.round(h ?? profile.defaultH), profile.minH, profile.maxH)
    // Floor for grow policies — never the height from a larger font attempt.
    // Soft-density / overflow shrink used to keep the pre-shrink tower, which left
    // huge empty sticky margins once the type got smaller (user-reported oversize).
    const startW = boxW
    const startH = boxH

    if (!plain) {
      return {
        w: boxW,
        h: boxH,
        fontSize: preferFont,
        overflow: false,
        strategy: 'empty',
        lines: 0,
      }
    }

    if (fitPolicy === 'fixed') {
      const needH = neededHeight(plain, boxW, preferFont, profile)
      return {
        w: boxW,
        h: boxH,
        fontSize: preferFont,
        overflow: needH > boxH + 1,
        strategy: 'fixed',
        lines: countWrappedLines(
          plain,
          Math.max(8, boxW - profile.padX),
          preferFont,
          profile.fontWeight,
          profile.fontFamilyCss,
        ),
      }
    }

    let size = preferFont
    let strategy = 'prefer-font'

    const tryAtFont = (fs) => {
      // Width stays fixed for all grow policies (A6-375). Height absorbs content;
      // shrink-font additionally keeps height fixed (font-only overflow fallback).
      // Always measure from the caller's starting box — not a taller prior attempt —
      // so shrinking the font can release unused height.
      const nextW = startW
      let nextH = startH

      if (fitPolicy === 'shrink-font') {
        const needH = neededHeight(plain, nextW, fs, profile)
        return { w: nextW, h: nextH, needH, fits: needH <= nextH + 1 }
      }

      let needH = neededHeight(plain, nextW, fs, profile)
      if (needH > nextH) {
        nextH = clamp(needH, profile.minH, profile.maxH)
        needH = neededHeight(plain, nextW, fs, profile)
      }

      return { w: nextW, h: nextH, needH, fits: needH <= nextH + 1 }
    }

    let best = tryAtFont(size)
    boxW = best.w
    boxH = best.h

    const linesAt = (fs, width) => countWrappedLines(
      plain,
      Math.max(8, width - profile.padX),
      fs,
      profile.fontWeight,
      profile.fontFamilyCss,
    )

    const shouldShrinkForOverflow = !best.fits
      && (fitPolicy === 'grow-then-shrink' || fitPolicy === 'shrink-font')

    // Soft density (stickies especially): even when the max box "fits" at 36px,
    // long phrases still clip in real CSS. Above N words — or more than the
    // comfort line budget — keep shrinking type until the line count is calm.
    const words = wordCount(plain)
    let lines = linesAt(size, boxW)
    const shouldShrinkForDensity = fitPolicy === 'grow-then-shrink'
      && (
        words >= (profile.softWordThreshold ?? Infinity)
        || lines > (profile.comfortMaxLines ?? Infinity)
      )

    if (shouldShrinkForOverflow || shouldShrinkForDensity) {
      strategy = shouldShrinkForOverflow ? 'shrink-font' : 'shrink-density'
      const comfortLines = profile.comfortMaxLines ?? Infinity
      for (let fs = size - 2; fs >= profile.minFont; fs -= 2) {
        const attempt = tryAtFont(fs)
        size = fs
        boxW = attempt.w
        boxH = attempt.h
        best = attempt
        lines = linesAt(size, boxW)
        const denseEnough = !shouldShrinkForDensity || lines <= comfortLines
        if (attempt.fits && denseEnough) break
      }
    } else if (best.fits && (boxW > (w ?? profile.defaultW) || boxH > (h ?? profile.defaultH))) {
      strategy = 'grow-box'
    }

    lines = linesAt(size, boxW)

    return {
      w: boxW,
      h: boxH,
      fontSize: size,
      overflow: !best.fits,
      strategy: best.fits ? strategy : 'overflow-min-font',
      lines,
      words,
    }
  }

  /**
   * Whether a note's text needs more height than its box has, at its own font
   * and its exact size (no clamping to the variant's limits). The same measure
   * the fixed policy uses. What Em is told after an edit (A6-618).
   *
   * @param {{ text?: string, variant?: NoteVariant, fontSize?: number, w?: number, h?: number }} opts
   * @returns {boolean}
   */
  function noteTextOverflows({ text, variant = 'sticky', fontSize, w, h } = {}) {
    const profile = NOTE_FIT_DEFAULTS[variant] || NOTE_FIT_DEFAULTS.sticky
    const plain = plainTextFromNoteContent(text)
    if (!plain || !(w > 0) || !(h > 0)) return false
    const size = Number.isFinite(fontSize) ? clamp(Math.round(fontSize), 8, 72) : profile.preferFont
    return neededHeight(plain, w, size, profile) > h + 1
  }

  /**
   * Apply fit result onto a shape draft / update props.
   * @returns {{ w: number, h: number, props: { fontSize: number } }}
   */
  function applyNoteContentFit(shapeLike, { text, fitPolicy, lockSize, explicitSize } = {}) {
    const props = shapeLike?.props || {}
    const meta = shapeLike?.meta || {}
    const variant = props.variant === 'card' ? 'card' : 'sticky'
    // Empty htmlContent is an intentional clear (A6-324) — do not let '' mask plain content.
    const storedHtml = props.htmlContent
    const content = text
      ?? (typeof storedHtml === 'string' && storedHtml ? storedHtml : null)
      ?? props.content
      ?? props.text
      ?? ''
    const resolvedPolicy = fitPolicy ?? meta.fitPolicy ?? props.fitPolicy
    if (!shouldAutoFitNote({
      fitPolicy: resolvedPolicy,
      lockSize: lockSize ?? meta.lockSize,
      w: shapeLike?.w,
      h: shapeLike?.h,
      variant,
      explicitSize,
    })) {
      return null
    }

    const fitted = fitNoteToContent({
      text: content,
      variant,
      fontSize: props.fontSize,
      fontFamily: props.fontFamily,
      w: shapeLike?.w,
      h: shapeLike?.h,
      fitPolicy: resolvedPolicy ?? 'grow-then-shrink',
    })

    return {
      w: fitted.w,
      h: fitted.h,
      props: { fontSize: fitted.fontSize },
      fit: fitted,
      record: noteFitRecord(fitted, content),
    }
  }

  /**
   * The height a note needs for its text at its design font and the given
   * width, on the 20px step, within the variant's own limits. What "size to
   * content" means for a new note whose box is mostly empty.
   *
   * @param {{ text?: string, variant?: NoteVariant, fontSize?: number, w?: number }} opts
   * @returns {number}
   */
  function snugNoteHeight({ text, variant = 'sticky', fontSize, w } = {}) {
    const profile = NOTE_FIT_DEFAULTS[variant] || NOTE_FIT_DEFAULTS.sticky
    const plain = plainTextFromNoteContent(text)
    const size = Number.isFinite(fontSize) ? clamp(Math.round(fontSize), 8, 72) : profile.preferFont
    const boxW = clamp(Math.round(w ?? profile.defaultW), profile.minW, profile.maxW)
    const need = plain ? neededHeight(plain, boxW, size, profile) : profile.minH
    return clamp(Math.ceil(need / 20) * 20, profile.minH, profile.maxH)
  }

  return { fitNoteToContent, noteTextOverflows, applyNoteContentFit, snugNoteHeight }
}

/** Note fitting with no canvas: every width is an estimate. */
export const estimatedNoteFit = createNoteFit()
