/**
 * Staging tray layout — "placed here for now", and its committed finish.
 *
 * Two finishes on one planner. `provisional` (the default) is the staging
 * tray: obviously temporary, easy to pull apart. `committed` is the same
 * groups presented as a finished board: a big title, one headed panel per
 * group, groups laid out in a grid, full text that shrinks to fit. "Keep
 * this" turns a provisional tray into the committed finish in place
 * (trayKeep.js).
 *
 * When Em drops more than one artifact on a board, scattering them with
 * best-effort free-space placement reads as mess: different sizes, different
 * formatting, no shared edge to scan against. A staging tray solves that with
 * one rule the human can see — a labelled frame, section dividers, and a
 * uniform grid per section.
 *
 * Everything here is pure geometry. The compiler turns a flat list of artifacts
 * into native A6 create/update ops, so the result stays fully editable: drag an
 * item out, drag the frame, or delete the tray once the thinking has moved on.
 */

import { PALETTE, TYPOGRAPHY } from './editorialTokens.js'
import { clampPlainText, plainTextFromContent } from './contentFit.js'
import { estimatedLabelFit } from '../../../src/canvas-engine/utils/labelFitCore.js'
import { parseFontSize } from '../canvas-program/listItems.js'
import { CATEGORY } from '../../../src/canvas-engine/layout/boardTokens.js'

/** meta.source marker — `layout:` keeps tray artifacts inside layout integrity checks. */
export const TRAY_SOURCE = 'layout:staging-tray'

export const TRAY_TOKENS = {
  padding: 40,
  gutter: 24,
  kickerH: 15,
  kickerGap: 9,
  titleH: 38,
  headerRuleGap: 18,
  ruleH: 2,
  sectionTopGap: 26,
  sectionLabelH: 20,
  sectionLabelGap: 9,
  sectionRuleGap: 18,
  sectionGap: 38,
  footerGap: 26,
  footerTextH: 16,
  minContentW: 620,
  maxContentW: 1560,
  // Trays should read like a board region, not a column or a banner.
  targetFrameAspect: 1.45,
}

/**
 * Per-kind cell geometry. `aspect` is height ÷ width; min/max clamp the stretch
 * so a two-item section inside a wide tray never balloons into a poster.
 *
 * `headroom` reserves space above each cell for chrome the shape paints outside
 * its own box — a document renders its editable title strip 26px above the card,
 * and without the reservation that title lands on the divider rule above it.
 */
export const TRAY_KIND_SPECS = {
  document: { order: 1, label: 'Documents', shape: 'document', idealW: 320, minW: 250, maxW: 470, aspect: 1.3, minH: 280, maxH: 560, maxCols: 4, headroom: 30 },
  image: { order: 2, label: 'Images', shape: 'image', idealW: 300, minW: 200, maxW: 460, aspect: 0.72, minH: 150, maxH: 340, maxCols: 5 },
  card: { order: 3, label: 'Cards', shape: 'note', idealW: 280, minW: 200, maxW: 390, aspect: 0.74, minH: 150, maxH: 300, maxCols: 5 },
  note: { order: 4, label: 'Notes', shape: 'note', idealW: 220, minW: 184, maxW: 300, aspect: 1, minH: 160, maxH: 300, maxCols: 6 },
  text: { order: 5, label: 'Text', shape: 'text', idealW: 300, minW: 220, maxW: 440, aspect: 0.44, minH: 90, maxH: 220, maxCols: 4 },
  shape: { order: 6, label: 'Shapes', shape: 'primitive', idealW: 170, minW: 120, maxW: 250, aspect: 1, minH: 120, maxH: 250, maxCols: 7 },
}

const KIND_ALIASES = {
  doc: 'document', document: 'document', paper: 'document', report: 'document', article: 'document', pdf: 'document',
  image: 'image', img: 'image', photo: 'image', picture: 'image',
  card: 'card', 'note-card': 'card',
  note: 'note', sticky: 'note', stickynote: 'note', 'sticky-note': 'note',
  text: 'text', caption: 'text', label: 'text', heading: 'text',
  shape: 'shape', primitive: 'shape', rect: 'shape', rectangle: 'shape', squircle: 'shape', ellipse: 'shape', diamond: 'shape', geo: 'shape',
}

const TRAY_TYPOGRAPHY = {
  kicker: { fontFamily: 'sans', fontSize: 11, fontWeight: 700, lineHeight: 1.2, color: PALETTE.charcoal },
  title: { fontFamily: 'serif', fontSize: 28, fontWeight: 500, lineHeight: 1.12, color: PALETTE.ink },
  sectionLabel: { fontFamily: 'sans', fontSize: 14, fontWeight: 700, lineHeight: 1.2, color: PALETTE.charcoal },
  hint: { ...TYPOGRAPHY.footer },
}

// A tray is agent-built work: its stickies and tiles take the soft category set (A6-587).
const DEFAULT_NOTE_COLOR = CATEGORY.yellow
const DEFAULT_SHAPE_FILL = CATEGORY.blue

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function round(value) {
  return Math.round(value)
}

export function normalizeTrayKind(rawKind, item = {}) {
  const key = String(rawKind || '').trim().toLowerCase()
  if (KIND_ALIASES[key]) return KIND_ALIASES[key]
  if (item.src) return 'image'
  if (item.geo) return 'shape'
  if (item.title && item.content) return 'document'
  if (item.content && !item.text) return 'document'
  return 'note'
}

/**
 * A page fold is 1440×900 (height ÷ width = 0.625). The photo cell is 0.72,
 * and image paint covers the frame, so that taller box clips the left and
 * right of the screenshot. Fold sections use this ratio, and the min/max
 * height stay on it so the clamp cannot reintroduce the crop.
 */
export const FOLD_ASPECT = 900 / 1440

function foldSectionSpec(spec) {
  return {
    ...spec,
    aspect: FOLD_ASPECT,
    idealW: 480,
    minW: 320,
    maxW: 640,
    minH: 200,
    maxH: 400,
  }
}

/** Height of the caption band under a matte-framed image (see .nce-image--matte). */
export const MATTE_CAPTION_H = 50

/**
 * A frame grid holds one captured frame from many pages (a reference hunt):
 * every cell has the same picture shape, `frameAspect` (height ÷ width), plus
 * a caption band when the items carry captions. Tall frames (whole pages) get
 * at most four columns of at least 300px, so a strip stays legible. min/max height follow the width band, so the clamp in
 * sectionCellHeight can never bend the shared shape. `frameScale` shrinks a
 * secondary row such as near misses: its widest cell stays at the main row's
 * narrowest, so it always reads as the smaller row.
 */
export function frameGridSpec(spec, { aspect, scale = 1, captioned = false }) {
  const tall = aspect >= 1.5
  // Whole-page strips need width to read: fewer, larger columns (≥ 300px).
  const band = tall ? { idealW: 340, minW: 300, maxW: 420 } : { idealW: 360, minW: 240, maxW: 480 }
  const k = clamp(Number(scale) || 1, 0.4, 1)
  const maxW = k < 1 ? band.minW : band.maxW
  const minW = round(band.minW * k)
  const idealW = Math.min(round(band.idealW * k), maxW)
  const captionH = captioned ? MATTE_CAPTION_H : 0
  return {
    ...spec,
    aspect,
    captionH,
    idealW,
    minW,
    maxW,
    minH: minW * aspect + captionH,
    maxH: maxW * aspect + captionH,
    maxCols: tall ? 4 : 5,
  }
}

/** The shared frame of a section, or null when its items are not one captured frame. */
function sectionFrame(section) {
  const items = section.items
  if (!items.length || !items.every((item) => item.kind === 'image' && item.page)) return null
  const aspect = Number(items[0].frameAspect)
  if (!(aspect > 0) || !items.every((item) => Number(item.frameAspect) === aspect)) return null
  return {
    aspect,
    scale: Number(items[0].frameScale) || 1,
    captioned: items.some((item) => item.caption),
  }
}

/** Spec for a section: a frame grid, a fold row, or the merged kind spec. */
function sectionSpec(section, kinds) {
  const merged = mergeKindSpecs(kinds)
  const frame = sectionFrame(section)
  if (frame) return frameGridSpec(merged, frame)
  return sectionIsFolds(section) ? foldSectionSpec(merged) : merged
}

function sectionIsFolds(section) {
  return section.items.length > 0 && section.items.every((item) => item.kind === 'image' && item.page)
}

/** Section-level spec for a mixed-kind section: big enough for its widest member. */
function mergeKindSpecs(kinds) {
  const specs = kinds.map(kind => TRAY_KIND_SPECS[kind]).filter(Boolean)
  if (specs.length === 1) return specs[0]
  return {
    order: Math.min(...specs.map(spec => spec.order)),
    idealW: Math.max(...specs.map(spec => spec.idealW)),
    minW: Math.max(...specs.map(spec => spec.minW)),
    maxW: Math.min(...specs.map(spec => spec.maxW)),
    // Images are the visual priority in a mixed section: a square cell crops
    // a landscape photo, while a note reads fine at the image's shape.
    aspect: kinds.includes('image') ? TRAY_KIND_SPECS.image.aspect : Math.max(...specs.map(spec => spec.aspect)),
    minH: Math.max(...specs.map(spec => spec.minH)),
    maxH: Math.min(...specs.map(spec => spec.maxH)),
    maxCols: Math.min(...specs.map(spec => spec.maxCols)),
    headroom: Math.max(...specs.map(spec => spec.headroom || 0)),
  }
}

/**
 * Kinds whose natural height follows their copy rather than a fixed proportion.
 * A staged TLDR and a staged full paper should not both arrive as half-empty
 * portrait pages — that size mismatch is what makes a drop read as messy.
 */
const CONTENT_SIZED_KINDS = new Set(['document', 'text'])

/** Rough rendered height of an item's copy at a given cell width. */
function estimateItemHeight(item, cellW) {
  const isDocument = item.kind === 'document'
  const fontSize = isDocument ? 15 : 15
  const lineHeight = 1.45
  const padding = isDocument ? 56 : 24
  const titleH = isDocument && String(item.title || '').trim() ? 44 : 0
  const body = plainTextFromContent(item.content || item.text || '')
  const charsPerLine = Math.max(12, Math.floor((cellW - padding) / (fontSize * 0.52)))
  // Block tags survive as newlines, so paragraphs each claim at least one line.
  const blocks = body ? body.split('\n').filter(Boolean) : []
  const lines = blocks.length
    ? blocks.reduce((sum, block) => sum + Math.max(1, Math.ceil(block.length / charsPerLine)), 0)
    : 0
  return padding + titleH + lines * fontSize * lineHeight
}

/**
 * Height the whole section needs at `cellW`, so every cell in it stays uniform.
 * Falls back to the kind's fixed aspect for shapes, images and stickies, whose
 * proportions are visual rather than textual.
 */
function sectionCellHeight(section, spec, cellW) {
  const contentSized = section?.items?.length
    && section.items.every(item => CONTENT_SIZED_KINDS.has(item.kind))
  const natural = contentSized
    ? Math.max(...section.items.map(item => estimateItemHeight(item, cellW)))
    : cellW * spec.aspect + (spec.captionH || 0)
  return clamp(natural, spec.minH, spec.maxH)
}

/**
 * Pick a column count for one section at a fixed content width.
 *
 * Four things make a grid read as tidy: cells close to their natural size, a
 * last row that is not mostly holes, a right edge that reaches the tray's rail,
 * and a block short enough to stay on screen. Cells are clamped to the kind's
 * size band first, so a small section in a wide tray stays left-aligned at a
 * sane size rather than ballooning.
 *
 * `spec.maxCols` is the preferred spread, not a hard ceiling. A big section is
 * allowed past it — down to the kind's minimum cell width — because twenty notes
 * stacked five-wide push the whole tray off screen, and an unreadable tray is
 * worse than slightly narrow notes.
 */
export function chooseSectionColumns(count, spec, contentW, gutter = TRAY_TOKENS.gutter, section = null) {
  const cellHeightAt = cellW => sectionCellHeight(section, spec, cellW)
  const headroom = spec.headroom || 0
  const widthCap = Math.floor((contentW + gutter) / (spec.minW + gutter))
  const maxCols = Math.max(1, Math.min(Math.max(spec.maxCols, widthCap), count))
  let best = null

  for (let cols = 1; cols <= maxCols; cols += 1) {
    // Clamping a cell up to minW can push the row past the rail; skip those.
    if (cols * spec.minW + (cols - 1) * gutter > contentW) continue
    const cellW = clamp((contentW - (cols - 1) * gutter) / cols, spec.minW, spec.maxW)
    const rows = Math.ceil(count / cols)
    const emptyCells = rows * cols - count
    const gridW = cols * cellW + (cols - 1) * gutter
    const gridH = rows * (cellHeightAt(cellW) + headroom) + (rows - 1) * gutter
    const widthScore = Math.abs(cellW - spec.idealW) / spec.idealW
    const slackScore = Math.max(0, (contentW - gridW) / contentW)
    const raggedScore = emptyCells / cols
    // Height measured against the rail: a block taller than the tray is wide is
    // the thing that forces a human to zoom out past reading size.
    const heightScore = gridH / contentW
    const spreadScore = 0.06 * Math.max(0, cols - spec.maxCols)
    // A grid with no gaps at all reads as deliberate; worth trading a little
    // cell-size fidelity for (six documents want 3x2, not 4+2).
    const exactFitBonus = emptyCells === 0 ? 0.2 : 0
    const score = 1.4 * widthScore + 0.35 * slackScore + 0.75 * raggedScore
      + 0.45 * heightScore + spreadScore - exactFitBonus
    if (!best || score < best.score) {
      best = { cols, rows, cellW, emptyCells, score }
    }
  }

  if (!best) {
    best = { cols: 1, rows: count, cellW: Math.min(contentW, spec.maxW), emptyCells: 0, score: 1 }
  }

  const cellH = round(cellHeightAt(best.cellW))
  return {
    ...best,
    cellW: round(best.cellW),
    cellH,
    headroom,
    // Distance between the top edges of consecutive rows — the cell plus the
    // strip reserved above it plus one gutter.
    rowStride: cellH + headroom + gutter,
    gridW: round(best.cols * best.cellW + (best.cols - 1) * gutter),
    gridH: round(best.rows * (cellH + headroom) + (best.rows - 1) * gutter),
  }
}

/** One section's grid at a fixed column count (same cell math as chooseSectionColumns). */
function sectionGridAt(count, spec, contentW, gutter, section, cols) {
  const cellW = clamp((contentW - (cols - 1) * gutter) / cols, spec.minW, spec.maxW)
  const rows = Math.ceil(count / cols)
  const headroom = spec.headroom || 0
  const cellH = round(sectionCellHeight(section, spec, cellW))
  return {
    cols,
    rows,
    cellW: round(cellW),
    cellH,
    headroom,
    emptyCells: rows * cols - count,
    rowStride: cellH + headroom + gutter,
    gridW: round(cols * cellW + (cols - 1) * gutter),
    gridH: round(rows * (cellH + headroom) + (rows - 1) * gutter),
  }
}

function candidateContentWidths(sections, gutter) {
  const widths = new Set()
  for (const section of sections) {
    const maxCols = Math.max(1, Math.min(section.spec.maxCols, section.items.length))
    for (let cols = 1; cols <= maxCols; cols += 1) {
      widths.add(round(cols * section.spec.idealW + (cols - 1) * gutter))
    }
  }
  // A coarse sweep gives the solver room between the section-native widths, which
  // matters when no single section can define a good shared rail on its own.
  for (let width = TRAY_TOKENS.minContentW; width <= TRAY_TOKENS.maxContentW; width += 40) {
    widths.add(width)
  }
  return [...new Set([...widths].map(width => clamp(width, TRAY_TOKENS.minContentW, TRAY_TOKENS.maxContentW)))]
    .sort((a, b) => a - b)
}

function sectionBlockHeight(grid, tokens) {
  return tokens.sectionLabelH + tokens.sectionLabelGap + tokens.ruleH + tokens.sectionRuleGap + grid.gridH
}

function frameHeightFor(sections, grids, tokens, { hint }) {
  const header = tokens.kickerH + tokens.kickerGap + tokens.titleH + tokens.headerRuleGap + tokens.ruleH
  const body = sections.reduce(
    (total, section, index) =>
      total + (index === 0 ? tokens.sectionTopGap : tokens.sectionGap) + sectionBlockHeight(grids[index], tokens),
    0,
  )
  const footer = hint ? tokens.footerGap + tokens.ruleH + tokens.sectionLabelGap + tokens.footerTextH : 0
  return round(tokens.padding * 2 + header + body + footer)
}

/**
 * Choose the tray's content width by scoring every plausible grid, weighted by
 * how many artifacts each section holds, plus a mild penalty for trays that end
 * up far from a comfortable on-screen shape.
 */
function solveTrayGrid(sections, tokens, { hint }) {
  const totalItems = sections.reduce((sum, section) => sum + section.items.length, 0) || 1
  let best = null

  for (const contentW of candidateContentWidths(sections, tokens.gutter)) {
    const grids = sections.map(section => chooseSectionColumns(section.items.length, section.spec, contentW, tokens.gutter, section))
    const gridScore = grids.reduce(
      (sum, grid, index) => sum + grid.score * (sections[index].items.length / totalItems),
      0,
    )
    // A section whose cells cannot reach the tray edge leaves a ragged right
    // margin — penalise proportionally to how short it falls.
    const edgeScore = grids.reduce(
      (sum, grid, index) => sum + (1 - grid.gridW / contentW) * (sections[index].items.length / totalItems),
      0,
    )
    const frameW = contentW + tokens.padding * 2
    const frameH = frameHeightFor(sections, grids, tokens, { hint })
    const aspect = frameW / frameH
    // Asymmetric on purpose: a wide tray still scans in one screen, a tall one
    // forces the human to scroll past the sections they were comparing.
    const aspectScore = aspect < tokens.targetFrameAspect
      ? Math.log(tokens.targetFrameAspect / aspect)
      : 0.6 * Math.log(aspect / tokens.targetFrameAspect)
    const score = gridScore + 0.9 * edgeScore + 1.1 * aspectScore

    if (!best || score < best.score) {
      best = { contentW, grids, frameW, frameH, score }
    }
  }

  return best
}

function buildSections(items, { groupBy }) {
  const order = []
  const byKey = new Map()

  items.forEach((item, index) => {
    const kind = normalizeTrayKind(item.kind || item.type, item)
    const customSection = groupBy === 'none' ? null : (item.section ? String(item.section).trim() : null)
    const key = groupBy === 'none' ? 'all' : (customSection || `kind:${kind}`)
    if (!byKey.has(key)) {
      byKey.set(key, { key, customLabel: customSection, kinds: new Set(), items: [], firstIndex: index })
      order.push(key)
    }
    const section = byKey.get(key)
    section.kinds.add(kind)
    section.items.push({ ...item, kind, index })
  })

  const sections = order.map(key => {
    const section = byKey.get(key)
    const kinds = [...section.kinds]
    const spec = sectionSpec(section, kinds)
    const label = section.customLabel
      || (kinds.length === 1 ? TRAY_KIND_SPECS[kinds[0]].label : 'Items')
    return { ...section, kinds, spec, label }
  })

  // Custom sections keep author order; kind sections fall back to the canonical
  // documents → images → cards → notes → text → shapes reading order.
  return sections.sort((a, b) => {
    if (Boolean(a.customLabel) !== Boolean(b.customLabel)) return a.customLabel ? -1 : 1
    if (a.customLabel && b.customLabel) return a.firstIndex - b.firstIndex
    return a.spec.order - b.spec.order || a.firstIndex - b.firstIndex
  })
}

function textOp({ id, frameId, rect, content, typography, role, slotId }) {
  return {
    opId: `${id}`,
    actionType: 'create',
    params: {
      type: 'text',
      config: {
        id,
        parentId: frameId,
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        content,
        fixedHeight: true,
        ...typography,
        meta: { source: TRAY_SOURCE, role, slotId },
      },
    },
  }
}

function ruleOp({ id, frameId, rect, fill, role, slotId }) {
  return {
    opId: `${id}`,
    actionType: 'create',
    params: {
      type: 'primitive',
      config: {
        id,
        parentId: frameId,
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        geo: 'rectangle',
        fill,
        stroke: 'none',
        strokeWidth: 0,
        borderRadius: 0,
        meta: { source: TRAY_SOURCE, role, slotId },
      },
    },
  }
}

/** Trays hold short staged copy — clamp anything that would visibly overflow its cell. */
function fitCellText(raw, rect, fontSize, lineHeight) {
  const plain = plainTextFromContent(raw)
  if (!plain) return ''
  const charsPerLine = Math.max(8, Math.floor(rect.w * 0.86 / (fontSize * 0.58)))
  const maxLines = Math.max(1, Math.floor(rect.h * 0.86 / (fontSize * lineHeight)))
  return clampPlainText(plain, Math.max(40, charsPerLine * maxLines))
}

/**
 * One label size for every shape cell in a section, or null when the section has
 * no labelled shapes. Uses the engine's own fitter so the number the tray bakes
 * in matches what the canvas would have chosen.
 */
function sectionShapeLabelFontSize(section, grid) {
  const shapes = section.items.filter(item => item.kind === 'shape')
  const labels = shapes.map(item => item.label || item.text).filter(Boolean)
  if (!labels.length) return null
  // A section can mix geos; the tightest one governs so no label overflows.
  const geos = [...new Set(shapes.map(item => item.geo || 'rectangle'))]
  return geos.reduce(
    (smallest, geo) => Math.min(smallest, estimatedLabelFit.fitUniformLabelFontSize(labels, grid.cellW, grid.cellH, geo)),
    Infinity,
  )
}

/**
 * Image props for a tray cell. Contain keeps the whole fold visible if the
 * cell is a pixel off the 1440×900 ratio; photos without a page stay on the
 * default cover fit; a frame grid may ask for cover, so every crop fills the
 * same shape. A caption sits in a white band under the picture (the cell
 * keeps room for it: see frameGridSpec).
 */
function imageItemProps(item) {
  const props = { src: item.src || '', alt: item.alt || '' }
  if (item.page) props.fit = item.fit === 'cover' ? 'cover' : 'contain'
  if (item.caption) {
    props.matteFrame = true
    props.matteCaption = String(item.caption).slice(0, 100)
  }
  return props
}

function itemShapeConfig({ item, rect, frameId, id, slotId, shapeLabelFontSize, fontSize: stepFontSize, committed = false, section = null }) {
  const base = {
    id,
    parentId: frameId,
    x: rect.x,
    y: rect.y,
    w: rect.w,
    h: rect.h,
    // Lock cell size: Em note autofit (#592) must not widen stickies/cards
    // after place — that breaks the uniform column pitch (w + gutter) the tray
    // promises. create/update honor meta.fitPolicy: 'fixed'.
    meta: {
      // `source` stays the tray marker string. Layout checks require it to
      // start with "layout:". A captured page's URL lives on `page`.
      source: TRAY_SOURCE,
      role: 'tray-item',
      slotId,
      kind: item.kind,
      // Provisional cells stay fixed and clamp long copy (a tray cell is a
      // preview). Committed cells keep the box and shrink the type instead,
      // so a finished board never cuts a sentence off.
      fitPolicy: committed ? 'shrink-font' : 'fixed',
      ...(section ? { section } : {}),
      ...(item.page ? { page: item.page } : {}),
    },
  }

  if (item.kind === 'document') {
    return {
      type: 'document',
      config: {
        ...base,
        title: String(item.title || '').trim(),
        content: item.content || item.text || '',
        background: item.background || PALETTE.white,
      },
    }
  }

  if (item.kind === 'image') {
    return {
      type: 'image',
      config: {
        ...base,
        ...imageItemProps(item),
      },
    }
  }

  if (item.kind === 'shape') {
    return {
      type: 'primitive',
      config: {
        ...base,
        geo: item.geo || 'rectangle',
        fill: item.fill || item.color || DEFAULT_SHAPE_FILL,
        stroke: item.stroke || 'none',
        strokeWidth: item.strokeWidth ?? 0,
        borderRadius: item.borderRadius ?? 12,
        ...(item.label || item.text
          ? {
            label: item.label || item.text,
            ...(shapeLabelFontSize ? { labelFontSize: shapeLabelFontSize } : {}),
          }
          : {}),
      },
    }
  }

  if (item.kind === 'text') {
    return {
      type: 'text',
      config: {
        ...base,
        content: committed ? plainTextFromContent(item.content || item.text) : fitCellText(item.content || item.text, rect, 15, 1.35),
        fixedHeight: true,
        fontFamily: 'sans',
        fontSize: 15,
        lineHeight: 1.35,
        color: PALETTE.ink,
      },
    }
  }

  const variant = item.kind === 'card' ? 'card' : 'sticky'
  const fontSize = parseFontSize(item.fontSize) || stepFontSize || (variant === 'card' ? 15 : 20)
  return {
    type: 'note',
    config: {
      ...base,
      variant,
      text: committed
        ? plainTextFromContent(item.text || item.content || item.title)
        : fitCellText(item.text || item.content || item.title, rect, fontSize, 1.32),
      color: item.color || DEFAULT_NOTE_COLOR,
      fontSize,
      ...(variant === 'card' ? { textAlign: 'left' } : {}),
    },
  }
}

export const TRAY_FINISH = Object.freeze({ provisional: 'provisional', committed: 'committed' })

/** Anything that is not "committed" (or its plain synonyms) is the provisional default. */
export function normalizeTrayFinish(value) {
  const key = String(value || '').trim().toLowerCase()
  return ['committed', 'finished', 'final', 'keep', 'kept'].includes(key) ? TRAY_FINISH.committed : TRAY_FINISH.provisional
}

/**
 * What a tray remembers about itself on its frame: the finish, the title and
 * the group names as written, so "Keep this" can rebuild it later without
 * guessing from the labels on the board.
 */
function trayMeta({ finish, title, sections, itemCount }) {
  return {
    finish,
    title,
    itemCount,
    sections: sections.length,
    sectionLabels: sections.map(section => section.label),
  }
}

/** Committed finish geometry. A finished board, not a staging tray. */
export const COMMITTED_TOKENS = {
  padding: 56,
  titleH: 48,
  titleGap: 32,
  groupGap: 32,
  groupPad: 24,
  headingH: 30,
  headingGap: 16,
  gutter: 20,
  minGroupW: 360,
  maxGroupW: 1120,
  targetFrameAspect: 1.45,
}

const COMMITTED_TYPOGRAPHY = {
  title: { fontFamily: 'serif', fontSize: 40, fontWeight: 500, lineHeight: 1.1, color: PALETTE.ink },
  heading: { fontFamily: 'sans', fontSize: 24, fontWeight: 600, lineHeight: 1.2, color: PALETTE.ink },
}

function groupBlockHeight(grid, tokens) {
  return tokens.groupPad * 2 + tokens.headingH + tokens.headingGap + grid.gridH
}

/**
 * Lay the groups out as a grid of panels. Tries one to three panel columns
 * and a sweep of panel widths, and scores each the way the provisional
 * solver does (cell fit, ragged edges, a comfortable on-screen shape), plus
 * a cost for empty panel slots and for panels in one row whose heights differ.
 */
export function solveCommittedGrid(sections, tokens = COMMITTED_TOKENS) {
  const totalItems = sections.reduce((sum, section) => sum + section.items.length, 0) || 1
  let best = null
  const maxGroupCols = Math.min(3, sections.length)
  for (let groupCols = 1; groupCols <= maxGroupCols; groupCols += 1) {
    for (let innerW = tokens.minGroupW; innerW <= tokens.maxGroupW; innerW += 20) {
      const grids = sections.map(section => chooseSectionColumns(section.items.length, section.spec, innerW, tokens.gutter, section))
      const rowCount = Math.ceil(sections.length / groupCols)
      const rowHeights = []
      let imbalance = 0
      for (let row = 0; row < rowCount; row += 1) {
        const heights = grids.slice(row * groupCols, row * groupCols + groupCols).map(grid => groupBlockHeight(grid, tokens))
        const rowH = Math.max(...heights)
        rowHeights.push(rowH)
        imbalance += heights.reduce((sum, h) => sum + (rowH - h) / rowH, 0) / heights.length
      }
      const gridScore = grids.reduce((sum, grid, index) => sum + grid.score * (sections[index].items.length / totalItems), 0)
      const edgeScore = grids.reduce((sum, grid, index) => sum + (1 - grid.gridW / innerW) * (sections[index].items.length / totalItems), 0)
      const groupW = innerW + tokens.groupPad * 2
      const frameW = tokens.padding * 2 + groupCols * groupW + (groupCols - 1) * tokens.groupGap
      const frameH = tokens.padding * 2 + tokens.titleH + tokens.titleGap
        + rowHeights.reduce((sum, h) => sum + h, 0) + (rowCount - 1) * tokens.groupGap
      const aspect = frameW / frameH
      const aspectScore = aspect < tokens.targetFrameAspect
        ? Math.log(tokens.targetFrameAspect / aspect)
        : 0.6 * Math.log(aspect / tokens.targetFrameAspect)
      const emptySlots = (rowCount * groupCols - sections.length) / sections.length
      // A finished board is judged as one picture, so its overall shape weighs
      // more than any one group's grid (three groups of four read as three
      // panels side by side, not one tall column).
      const score = 0.5 * gridScore + 0.45 * edgeScore + 1.6 * aspectScore + 0.6 * emptySlots + 0.6 * (imbalance / rowCount)
      if (!best || score < best.score) {
        best = { groupCols, innerW, groupW, grids, rowHeights, frameW: round(frameW), frameH: round(frameH), score }
      }
    }
  }
  return best && fitCommittedPanels(best, sections, tokens)
}

/**
 * Make each panel hold its items with no empty linen (A6-580). Cells stop
 * growing at their size cap, so a grid can be narrower than its panel, and a
 * group shorter than its row neighbours left a strip below its items.
 *  1. A group shorter than the tallest in its row tries other column counts
 *     and takes the one that fills the row height best without passing it.
 *  2. Each panel column is as wide as its widest grid; each row as tall as its
 *     tallest group. Edges stay aligned per row and per column.
 */
function fitCommittedPanels(solved, sections, tokens) {
  const { groupCols, innerW } = solved
  const grids = [...solved.grids]
  const rowCount = Math.ceil(sections.length / groupCols)
  for (let row = 0; row < rowCount; row += 1) {
    const members = []
    for (let i = row * groupCols; i < Math.min(sections.length, (row + 1) * groupCols); i += 1) members.push(i)
    const target = Math.max(...members.map(i => grids[i].gridH))
    for (const i of members) {
      const section = sections[i]
      const count = section.items.length
      if (grids[i].gridH >= target * 0.9 || count < 2) continue
      let pick = grids[i]
      for (let cols = 1; cols <= count; cols += 1) {
        const grid = sectionGridAt(count, section.spec, innerW, tokens.gutter, section, cols)
        if (grid.gridW > innerW + 0.5 || grid.gridH > target + 0.5) continue
        // Closest to the row height; on a tie, fewer empty cells.
        const gap = target - grid.gridH
        const pickGap = target - pick.gridH
        if (gap < pickGap - 0.5 || (Math.abs(gap - pickGap) <= 0.5 && grid.emptyCells < pick.emptyCells)) pick = grid
      }
      grids[i] = pick
    }
  }
  const colInnerW = Array.from({ length: groupCols }, (_, col) =>
    Math.max(...grids.filter((_, i) => i % groupCols === col).map(grid => grid.gridW)))
  const colW = colInnerW.map(w => w + tokens.groupPad * 2)
  const colX = colW.map((_, col) => colW.slice(0, col).reduce((sum, w) => sum + w + tokens.groupGap, 0))
  const rowHeights = Array.from({ length: rowCount }, (_, row) =>
    Math.max(...grids.slice(row * groupCols, (row + 1) * groupCols).map(grid => groupBlockHeight(grid, tokens))))
  const frameW = tokens.padding * 2 + colW.reduce((sum, w) => sum + w, 0) + (groupCols - 1) * tokens.groupGap
  const frameH = tokens.padding * 2 + tokens.titleH + tokens.titleGap
    + rowHeights.reduce((sum, h) => sum + h, 0) + (rowCount - 1) * tokens.groupGap
  return { ...solved, grids, colInnerW, colW, colX, rowHeights, frameW: round(frameW), frameH: round(frameH) }
}

/**
 * The committed finish: a big title, one headed panel per group, panels in a
 * grid. No "placed here for now" chrome. Items keep their full text and
 * shrink to fit (fitPolicy "shrink-font"). Adopted items are moved in, never
 * recreated, so "Keep this" keeps the person's edits.
 */
function planCommittedTray({ items, title, origin, idPrefix, groupBy, fontSize, warnings }) {
  const tokens = COMMITTED_TOKENS
  const sections = buildSections(items, { groupBy })
  const solved = solveCommittedGrid(sections, tokens)
  const frameId = `${idPrefix}-frame`
  const frame = { id: frameId, x: round(origin.x), y: round(origin.y), w: solved.frameW, h: solved.frameH }
  const ops = [{
    opId: frameId,
    actionType: 'create',
    params: {
      type: 'frame',
      config: {
        id: frameId,
        x: frame.x,
        y: frame.y,
        w: frame.w,
        h: frame.h,
        label: title,
        background: PALETTE.white,
        meta: {
          source: TRAY_SOURCE,
          role: 'frame',
          slotId: 'frame',
          autoVisualReview: false,
          tray: trayMeta({ finish: TRAY_FINISH.committed, title, sections, itemCount: items.length }),
        },
      },
    },
  }]
  const contentX = round(origin.x + tokens.padding)
  ops.push(textOp({
    id: `${idPrefix}-title`,
    frameId,
    rect: { x: contentX, y: round(origin.y + tokens.padding), w: frame.w - tokens.padding * 2, h: tokens.titleH },
    content: title,
    typography: COMMITTED_TYPOGRAPHY.title,
    role: 'tray-title',
    slotId: 'title',
  }))

  const placedSections = []
  let rowY = round(origin.y + tokens.padding + tokens.titleH + tokens.titleGap)
  sections.forEach((section, sectionIndex) => {
    const grid = solved.grids[sectionIndex]
    const col = sectionIndex % solved.groupCols
    const row = Math.floor(sectionIndex / solved.groupCols)
    if (col === 0 && row > 0) rowY += solved.rowHeights[row - 1] + tokens.groupGap
    const panel = {
      x: round(contentX + solved.colX[col]),
      y: rowY,
      w: solved.colW[col],
      h: solved.rowHeights[row],
    }
    const slug = `s${sectionIndex + 1}`
    ops.push({
      opId: `${idPrefix}-${slug}-panel`,
      actionType: 'create',
      params: {
        type: 'primitive',
        config: {
          id: `${idPrefix}-${slug}-panel`,
          parentId: frameId,
          ...panel,
          geo: 'rectangle',
          fill: PALETTE.linen,
          stroke: 'none',
          strokeWidth: 0,
          borderRadius: 16,
          meta: { source: TRAY_SOURCE, role: 'tray-panel', slotId: `${slug}-panel`, section: section.label },
        },
      },
    })
    const innerX = panel.x + tokens.groupPad
    ops.push(textOp({
      id: `${idPrefix}-${slug}-label`,
      frameId,
      rect: { x: innerX, y: panel.y + tokens.groupPad, w: solved.colInnerW[col], h: tokens.headingH },
      content: section.label,
      typography: COMMITTED_TYPOGRAPHY.heading,
      role: 'tray-section-label',
      slotId: `${slug}-label`,
    }))
    const gridY = panel.y + tokens.groupPad + tokens.headingH + tokens.headingGap
    const shapeLabelFontSize = sectionShapeLabelFontSize(section, grid)
    const placedItems = section.items.map((item, itemIndex) => {
      const c = itemIndex % grid.cols
      const r = Math.floor(itemIndex / grid.cols)
      const rect = {
        x: round(innerX + c * (grid.cellW + tokens.gutter)),
        y: round(gridY + grid.headroom + r * grid.rowStride),
        w: grid.cellW,
        h: grid.cellH,
      }
      const slotId = `${slug}-item-${itemIndex + 1}`
      const shapeId = `${idPrefix}-${slotId}`
      if (item.adoptId) {
        const isNote = item.kind === 'note' || item.kind === 'card'
        ops.push({
          opId: shapeId,
          actionType: 'update',
          params: {
            id: item.adoptId,
            type: item.adoptType || undefined,
            config: {
              id: item.adoptId,
              ...rect,
              parentId: frameId,
              // Re-sending the note's own text runs the fit for the new cell.
              ...(isNote && item.text ? { text: item.text } : {}),
              meta: {
                source: TRAY_SOURCE,
                role: 'tray-item',
                slotId,
                kind: item.kind,
                adopted: true,
                fitPolicy: isNote ? 'shrink-font' : 'fixed',
                section: section.label,
              },
            },
          },
        })
        return { slotId, shapeId: item.adoptId, kind: item.kind, rect, adopted: true }
      }
      const built = itemShapeConfig({ item, rect, frameId, id: shapeId, slotId, shapeLabelFontSize, fontSize, committed: true, section: section.label })
      ops.push({ opId: shapeId, actionType: 'create', params: built })
      return { slotId, shapeId, kind: item.kind, rect, adopted: false }
    })
    placedSections.push({
      key: section.key,
      label: section.label,
      kinds: section.kinds,
      columns: grid.cols,
      rows: grid.rows,
      cell: { w: grid.cellW, h: grid.cellH },
      headroom: grid.headroom,
      rowStride: grid.rowStride,
      rect: { x: innerX, y: gridY, w: grid.gridW, h: grid.gridH },
      panel,
      items: placedItems,
    })
  })

  return {
    frameId,
    frame,
    finish: TRAY_FINISH.committed,
    sections: placedSections,
    ops,
    warnings,
    stats: {
      finish: TRAY_FINISH.committed,
      itemCount: items.length,
      sectionCount: placedSections.length,
      groupColumns: solved.groupCols,
      gutter: tokens.gutter,
      padding: tokens.padding,
      frameAspect: Number((frame.w / frame.h).toFixed(3)),
    },
  }
}

/**
 * Plan a staging tray.
 *
 * @param {object} options
 * @param {Array} options.items          Artifacts to stage (see TRAY_KIND_SPECS for kinds).
 * @param {string} [options.title]       Frame label + in-frame title.
 * @param {string} [options.kicker]      Small caps line above the title.
 * @param {string|false} [options.hint]  Footer hint; pass false to omit.
 * @param {{x:number,y:number}} [options.origin]
 * @param {string} [options.idPrefix]
 * @param {'kind'|'none'} [options.groupBy]
 * @param {'provisional'|'committed'} [options.finish]  Default provisional.
 * @returns {{ frame: object, sections: Array, ops: Array, warnings: string[], stats: object }}
 */
export function planStagingTray({
  items = [],
  title,
  kicker,
  hint,
  origin = { x: 120, y: 120 },
  idPrefix = `tray-${Date.now().toString(36)}`,
  groupBy = 'kind',
  fontSize = null,
  finish = TRAY_FINISH.provisional,
} = {}) {
  const warnings = []
  const usableItems = (Array.isArray(items) ? items : []).filter(item => item && typeof item === 'object')
  if (!usableItems.length) {
    throw new Error('planStagingTray: items must contain at least one artifact')
  }

  const trayTitle = String(title || 'Staged for now').trim() || 'Staged for now'
  if (normalizeTrayFinish(finish) === TRAY_FINISH.committed) {
    return planCommittedTray({ items: usableItems, title: trayTitle, origin, idPrefix, groupBy, fontSize, warnings })
  }
  const tokens = TRAY_TOKENS
  const footerHint = hint === false
    ? null
    : String(hint || 'Placed here for now — drag anything out, or right-click the tray and choose Keep this.')
  const sections = buildSections(usableItems, { groupBy })
  const solved = solveTrayGrid(sections, tokens, { hint: footerHint })

  const frameId = `${idPrefix}-frame`
  const contentX = round(origin.x + tokens.padding)
  const contentW = solved.contentW
  const frame = {
    id: frameId,
    x: round(origin.x),
    y: round(origin.y),
    w: round(contentW + tokens.padding * 2),
    h: solved.frameH,
  }

  // One short line: the section labels below already say what is in each group.
  const kickerLine = String(
    kicker
      || `PLACED HERE FOR NOW · ${usableItems.length} ${usableItems.length === 1 ? 'ITEM' : 'ITEMS'}`,
  ).toUpperCase()

  const ops = [{
    opId: frameId,
    actionType: 'create',
    params: {
      type: 'frame',
      config: {
        id: frameId,
        x: frame.x,
        y: frame.y,
        w: frame.w,
        h: frame.h,
        label: trayTitle,
        background: PALETTE.paper,
        meta: {
          source: TRAY_SOURCE,
          role: 'frame',
          slotId: 'frame',
          // Tray geometry is deterministic; a vision pass would only spend budget.
          autoVisualReview: false,
          tray: trayMeta({ finish: TRAY_FINISH.provisional, title: trayTitle, sections, itemCount: usableItems.length }),
        },
      },
    },
  }]

  let cursorY = round(origin.y + tokens.padding)

  ops.push(textOp({
    id: `${idPrefix}-kicker`,
    frameId,
    rect: { x: contentX, y: cursorY, w: contentW, h: tokens.kickerH },
    content: kickerLine,
    typography: TRAY_TYPOGRAPHY.kicker,
    role: 'tray-kicker',
    slotId: 'kicker',
  }))
  cursorY += tokens.kickerH + tokens.kickerGap

  ops.push(textOp({
    id: `${idPrefix}-title`,
    frameId,
    rect: { x: contentX, y: cursorY, w: contentW, h: tokens.titleH },
    content: trayTitle,
    typography: TRAY_TYPOGRAPHY.title,
    role: 'tray-title',
    slotId: 'title',
  }))
  cursorY += tokens.titleH + tokens.headerRuleGap

  ops.push(ruleOp({
    id: `${idPrefix}-header-rule`,
    frameId,
    rect: { x: contentX, y: cursorY, w: contentW, h: tokens.ruleH },
    fill: PALETTE.ink,
    role: 'tray-rule',
    slotId: 'header-rule',
  }))
  cursorY += tokens.ruleH

  const placedSections = []

  sections.forEach((section, sectionIndex) => {
    const grid = solved.grids[sectionIndex]
    cursorY += sectionIndex === 0 ? tokens.sectionTopGap : tokens.sectionGap

    const slug = `s${sectionIndex + 1}`
    ops.push(textOp({
      id: `${idPrefix}-${slug}-label`,
      frameId,
      rect: { x: contentX, y: cursorY, w: contentW, h: tokens.sectionLabelH },
      content: `${section.label} · ${section.items.length}`,
      typography: TRAY_TYPOGRAPHY.sectionLabel,
      role: 'tray-section-label',
      slotId: `${slug}-label`,
    }))
    cursorY += tokens.sectionLabelH + tokens.sectionLabelGap

    ops.push(ruleOp({
      id: `${idPrefix}-${slug}-rule`,
      frameId,
      rect: { x: contentX, y: cursorY, w: contentW, h: tokens.ruleH },
      fill: PALETTE.rule,
      role: 'tray-rule',
      slotId: `${slug}-rule`,
    }))
    cursorY += tokens.ruleH + tokens.sectionRuleGap

    const gridY = cursorY
    // Shape cells in a section are identical boxes presented as peers, so they
    // share one label size. Left to fit themselves, "1. Management" would set at
    // 32px beside "6. Narrative" at 48px and the row would read as a mistake.
    const shapeLabelFontSize = sectionShapeLabelFontSize(section, grid)

    const placedItems = section.items.map((item, itemIndex) => {
      const col = itemIndex % grid.cols
      const row = Math.floor(itemIndex / grid.cols)
      const rect = {
        x: round(contentX + col * (grid.cellW + tokens.gutter)),
        y: round(gridY + grid.headroom + row * grid.rowStride),
        w: grid.cellW,
        h: grid.cellH,
      }
      const slotId = `${slug}-item-${itemIndex + 1}`
      const shapeId = `${idPrefix}-${slotId}`

      if (item.adoptId) {
        ops.push({
          opId: shapeId,
          actionType: 'update',
          params: {
            id: item.adoptId,
            type: item.adoptType || undefined,
            config: {
              id: item.adoptId,
              x: rect.x,
              y: rect.y,
              w: rect.w,
              h: rect.h,
              parentId: frameId,
              meta: {
                source: TRAY_SOURCE,
                role: 'tray-item',
                slotId,
                kind: item.kind,
                adopted: true,
                fitPolicy: 'fixed',
                section: section.label,
              },
            },
          },
        })
        return { slotId, shapeId: item.adoptId, kind: item.kind, rect, adopted: true }
      }

      const built = itemShapeConfig({ item, rect, frameId, id: shapeId, slotId, shapeLabelFontSize, fontSize, section: section.label })
      ops.push({ opId: shapeId, actionType: 'create', params: built })
      return { slotId, shapeId, kind: item.kind, rect, adopted: false }
    })

    cursorY = gridY + grid.gridH
    placedSections.push({
      key: section.key,
      label: section.label,
      kinds: section.kinds,
      columns: grid.cols,
      rows: grid.rows,
      cell: { w: grid.cellW, h: grid.cellH },
      headroom: grid.headroom,
      rowStride: grid.rowStride,
      rect: { x: contentX, y: gridY, w: grid.gridW, h: grid.gridH },
      items: placedItems,
    })
  })

  if (footerHint) {
    cursorY += tokens.footerGap
    ops.push(ruleOp({
      id: `${idPrefix}-footer-rule`,
      frameId,
      rect: { x: contentX, y: cursorY, w: contentW, h: tokens.ruleH },
      fill: PALETTE.rule,
      role: 'tray-rule',
      slotId: 'footer-rule',
    }))
    cursorY += tokens.ruleH + tokens.sectionLabelGap
    ops.push(textOp({
      id: `${idPrefix}-hint`,
      frameId,
      rect: { x: contentX, y: cursorY, w: contentW, h: tokens.footerTextH },
      content: footerHint,
      typography: TRAY_TYPOGRAPHY.hint,
      role: 'tray-hint',
      slotId: 'hint',
    }))
    cursorY += tokens.footerTextH
  }

  // Solver height and emitted height are computed from the same tokens; keep the
  // frame authoritative so a token change can never clip the last row.
  const measuredH = round(cursorY + tokens.padding - origin.y)
  if (measuredH !== frame.h) {
    warnings.push(`Tray frame height adjusted from ${frame.h} to ${measuredH} to contain all sections.`)
    frame.h = measuredH
    ops[0].params.config.h = measuredH
  }

  return {
    frameId,
    frame,
    finish: TRAY_FINISH.provisional,
    sections: placedSections,
    ops,
    warnings,
    stats: {
      finish: TRAY_FINISH.provisional,
      itemCount: usableItems.length,
      sectionCount: placedSections.length,
      contentW,
      gutter: tokens.gutter,
      padding: tokens.padding,
      frameAspect: Number((frame.w / frame.h).toFixed(3)),
    },
  }
}
