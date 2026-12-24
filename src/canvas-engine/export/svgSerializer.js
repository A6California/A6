/**
 * A6 Canvas Engine — SVG Serializer
 *
 * Copy as SVG: converts selected canvas shapes into an editable SVG, shape by
 * shape, so a paste into Figma or an editor lands as real paths where it can.
 * Uses foreignObject for DOM-rendered shapes (notes, text, documents) and
 * native SVG for shapes that are already SVG (primitives, arrows, draws).
 * Image hrefs are left as the board has them.
 *
 * Download SVG and every PNG use exportRender.js instead, which draws the
 * canvas itself and so matches it exactly. This file is a re-implementation
 * of each shape's look and can differ from the canvas in small ways.
 */
import {
  resolveExportSet,
  writeSvgToClipboard,
  downloadSvg,
  showExportToast,
} from './exportUtils'
import { resolveNoteColor } from '../shapes/NoteShape'
import { TEXT_HIGHLIGHT } from './exportHighlightBar'
import { highlightInkColor, isLegacyWhiteHighlight } from '../utils/textHighlightPalette'
import { primitiveLabelColor, textColorForBackground } from '../utils/colorContrast'
import { LABEL_LINE_HEIGHT, fitLabelFontSize, labelBoxFor, shapeLabelCeiling, wrapLabelLines } from '../utils/labelFit'
import { SQUIRCLE_SMOOTHING, squirclePath, squircleRadiusFor } from '../utils/squircle'
import { pillRadiusFor } from '../utils/primitiveGeo'
import { CANVAS_ICON_VIEWBOX, canvasIconSvgInner } from '../icons/canvasIconSet'
import { computeStrokeOutline, getSvgPathFromStroke, getStrokeOptions } from '../rendering/DrawLayer'
import { buildTrimmedCubicPathD, buildTrimmedCurvedRoutePathD, buildTrimmedElbowPathD, buildTrimmedPolylinePathD, buildTrimmedShaftPathD } from '../utils/arrowShaftTrim'
import { capSvgFragment } from '../utils/arrowCaps'
import { arrowRouteAvoid, buildConnectorRoute, buildLinePathD, linePagePoints, resolveArrowEndpoints, routeEnds } from '../utils/connectorGeometry'
import { offsetSurroundings } from '../utils/elbowAvoid'
import {
  computeImageFillLayout,
  imageClipOffsetInShape,
  canUseImageWorldAnchor,
  layoutWorldInViewportExport,
} from '../utils/imageFill'
import { mm, isHidden } from '../mindmap/graph'
import { isGroup } from '../core/groups'
import { collectMindEdges, mindEdgeStrokeAttrs } from '../rendering/mindEdgeGeometry'
import { inferArrowParentId } from '../utils/arrowFrameParent'
import { defaultNoteVariant } from '../utils/stickyRichness'
import { letterSpacingCss, textTransformCss } from '../utils/textTypography'
import { writtenFont } from '../utils/writtenShapes'
import { SVG_NAMESPACE, getSvgNaturalSize, sanitizeSvg } from '../computed/computedObject.js'
import { renderSelectionAsSvg } from './exportRender'

const EXPORT_PADDING = 32
const SVG_NS = 'http://www.w3.org/2000/svg'
const XHTML_NS = 'http://www.w3.org/1999/xhtml'

// ── Per-shape serializers ───────────────────────────────────────────────────

function serializeNote(shape, ox, oy) {
  const bg = resolveNoteColor(shape.props.color)
  const variant = defaultNoteVariant(shape.props)
  const fontFamilyId = shape.props.fontFamily ?? (variant === 'sticky' ? 'serif' : 'sans')
  const textAlign = shape.props.textAlign ?? (variant === 'sticky' ? 'center' : 'left')
  const fontSize = shape.props.fontSize ?? (variant === 'sticky' ? 36 : 14)

  const fontFamilyMap = {
    serif: "Georgia, 'Times New Roman', serif",
    sans: "'Inter', system-ui, sans-serif",
    mono: "'SF Mono', 'Courier New', monospace",
  }
  const fontFamily = fontFamilyMap[fontFamilyId] ?? fontFamilyMap.serif

  const fg = textColorForBackground(bg)

  const x = shape.x - ox
  const y = shape.y - oy
  const rawHtml = shape.props.htmlContent || escapeHtml(shape.props.content || '')
  const paper = isPaperNote(bg)
  const html = toXhtmlFragment(paintExportMarks(rawHtml, paper
    ? TEXT_HIGHLIGHT
    : { background: '#ffffff', color: fg }))
  const borderRadius = variant === 'sticky' ? '4px' : '16px'

  return `<foreignObject x="${x}" y="${y}" width="${shape.w}" height="${shape.h}">
    <div xmlns="${XHTML_NS}" style="
      width: ${shape.w}px; height: ${shape.h}px;
      background: ${bg}; border-radius: ${borderRadius};
      font-family: ${fontFamily}; font-size: ${fontSize}px;
      text-align: ${textAlign}; color: ${fg};
      padding: ${variant === 'sticky' ? '24px 31px 26px 31px' : '32px'};
      box-sizing: border-box; overflow: hidden;
      line-height: 1.45; white-space: pre-wrap; word-wrap: break-word;
    ">${html}</div>
  </foreignObject>`
}

function serializeText(shape, ox, oy) {
  const fontSize = shape.props.fontSize ?? 18
  const color = shape.props.color ?? 'rgba(0,0,0,0.85)'
  const fontFamilyKey = shape.props.fontFamily ?? 'sans'
  const fontFamilyMap = {
    serif: 'Georgia, serif',
    sans: "'Inter', system-ui, sans-serif",
    mono: "'SF Mono', 'Courier New', monospace",
  }
  const fontFamily = fontFamilyMap[fontFamilyKey] ?? fontFamilyKey
  const fontWeight = shape.props.fontWeight ?? 400
  const fontStyle = shape.props.fontStyle ?? 'normal'
  const lineHeight = shape.props.lineHeight ?? 1.45
  const textAlign = shape.props.textAlign ?? shape.props.align ?? 'left'
  const letterSpacing = letterSpacingCss(shape.props.letterSpacing)
  const textTransform = textTransformCss(shape.props.textTransform)
  const typeCss = `${letterSpacing ? ` letter-spacing: ${letterSpacing};` : ''}${textTransform ? ` text-transform: ${textTransform};` : ''}`

  const x = shape.x - ox
  const y = shape.y - oy
  const rawHtml = shape.props.htmlContent || escapeHtml(shape.props.content || '')
  const html = toXhtmlFragment(paintExportMarks(rawHtml, TEXT_HIGHLIGHT))

  return `<foreignObject x="${x}" y="${y}" width="${shape.w}" height="${shape.h}">
    <div xmlns="${XHTML_NS}" style="
      width: ${shape.w}px; height: ${shape.h}px;
      font-family: ${fontFamily}; font-size: ${fontSize}px;
      font-weight: ${fontWeight}; font-style: ${fontStyle}; text-align: ${textAlign};
      color: ${color}; line-height: ${lineHeight};${typeCss}
      white-space: pre-wrap; word-wrap: break-word;
      box-sizing: border-box; overflow: hidden;
      padding-bottom: 0.28em;
    ">${html}</div>
  </foreignObject>`
}

const DOC_EXPORT_FONTS = {
  sans: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  serif: "Georgia, 'Times New Roman', serif",
  mono: "ui-monospace, 'SF Mono', Menlo, monospace",
}

// Georgia has no 600, so serif headings stay regular (same rule as writing.css).
function documentExportStyles(isResearch, headingWeight = 600) {
  const accent = '#df5003'
  const researchCss = isResearch
    ? `.a6-exp-doc{font-family:'Charter','Iowan Old Style','Palatino Linotype',Georgia,serif;font-size:17px;line-height:1.7;color:#1f1d1b}
.a6-exp-doc h1{font-size:34px;font-weight:700;line-height:1.15;margin:0 0 10px}
.a6-exp-doc h2{font-size:22px;font-weight:600;line-height:1.3;margin:34px 0 12px}
.a6-exp-doc h3{font-size:17px;font-weight:700;line-height:1.4;margin:22px 0 8px}
.a6-exp-doc .a6-callout{margin:22px 0;padding:14px 18px;border-left:3px solid ${accent};background:rgba(223,80,3,0.08);font-size:16px;line-height:1.6}`
    : ''
  return `<style xmlns="${XHTML_NS}">
.a6-exp-doc>*:first-child{margin-top:0}
.a6-exp-doc>*:last-child{margin-bottom:0}
.a6-exp-doc h1{font-size:28px;line-height:34px;font-weight:${headingWeight};letter-spacing:-0.015em;margin:32px 0 12px}
.a6-exp-doc h2{font-size:22px;line-height:28px;font-weight:${headingWeight};letter-spacing:-0.01em;margin:24px 0 8px}
.a6-exp-doc h3{font-size:18px;line-height:26px;font-weight:${headingWeight};margin:20px 0 8px}
.a6-exp-doc p{margin:12px 0}
.a6-exp-doc ul:not([data-type="taskList"]){margin:12px 0;padding-left:22px;list-style:disc outside}
.a6-exp-doc ol{margin:12px 0;padding-left:18px;list-style:decimal outside}
.a6-exp-doc li::marker{color:${accent}}
.a6-exp-doc ul[data-type="taskList"]{margin:12px 0;padding-left:0;list-style:none}
.a6-exp-doc li[data-type="taskItem"]{display:flex;align-items:flex-start;gap:10px;margin:6px 0}
.a6-exp-doc li[data-type="taskItem"] input[type="checkbox"]{appearance:none;-webkit-appearance:none;width:17px;height:17px;margin:4px 0 0;border:1.75px solid ${accent};border-radius:4px;background:#fff;flex:0 0 17px}
.a6-exp-doc li[data-type="taskItem"][data-checked="true"] input[type="checkbox"]{background:${accent} url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M2.5 6.3 4.9 8.7 9.5 3.6' fill='none' stroke='%23ffffff' stroke-width='1.9' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center/11px 11px no-repeat}
.a6-exp-doc li[data-type="taskItem"][data-checked="true"]>div{text-decoration:line-through;text-decoration-color:${accent};color:#6b6b6b}
.a6-exp-doc blockquote{margin:16px 0;padding:2px 0 2px 16px;border-left:2.5px solid ${accent};color:#6b6b6b}
.a6-exp-doc a{color:${accent};text-decoration:underline;text-underline-offset:2.5px}
.a6-exp-doc u{text-decoration-color:${accent};text-decoration-thickness:1.5px;text-underline-offset:2.5px}
.a6-exp-doc code{padding:1px 4px;border-radius:6px;background:rgba(0,0,0,0.06);font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:0.875em}
.a6-exp-doc pre{margin:12px 0;padding:12px 16px;border-radius:8px;background:#f5f3f0;font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:13px;line-height:18px}
.a6-exp-doc pre code{padding:0;background:transparent;font-size:inherit}
.a6-exp-doc hr{margin:24px 0;border:0;border-top:1px solid rgba(0,0,0,0.1)}
${researchCss}
</style>`
}

function serializeDocument(shape, ox, oy) {
  const x = shape.x - ox
  const y = shape.y - oy
  const bg = shape.props.color ? resolveNoteColor(shape.props.color) : '#ffffff'
  const fg = textColorForBackground(bg)
  const isResearch = shape.meta?.a6Kind === 'research-report'
  const fontFamily = DOC_EXPORT_FONTS[writtenFont(shape)] ?? DOC_EXPORT_FONTS.sans
  const html = toXhtmlFragment(paintExportMarks(shape.props.content || '', TEXT_HIGHLIGHT))
  const title = shape.props.title
  const titleHtml = title && title !== 'Untitled'
    ? `<div style="font-size: 11px; font-weight: 600; color: rgba(0,0,0,0.5); margin-bottom: 12px; font-family: ${DOC_EXPORT_FONTS.sans};">${escapeHtml(title)}</div>`
    : ''

  return `<foreignObject x="${x}" y="${y}" width="${shape.w}" height="${shape.h}">
    <div xmlns="${XHTML_NS}" style="
      width: ${shape.w}px; height: ${shape.h}px;
      background: ${bg}; border: 1px solid rgba(0,0,0,0.08);
      border-radius: 2px; padding: 28px 44px 28px 56px;
      box-sizing: border-box; overflow: hidden;
      font-family: ${fontFamily};
      font-size: 16px; line-height: 1.6; color: ${fg};
    ">${documentExportStyles(isResearch, writtenFont(shape) === 'serif' ? 400 : 600)}${titleHtml}<div class="a6-exp-doc">${html}</div></div>
  </foreignObject>`
}

/** A clip-path id from the shape id, with only the characters an id can hold. */
function imageClipId(shape) {
  return `imgclip-${shape.id.replace(/[^a-zA-Z0-9_-]/g, '')}`
}

/** An image whose bitmap stays fixed on the page while the shape crops it (rotation 0 only). */
function worldAnchoredImageSvg(shape, x, y, src, ox, oy) {
  const wl = layoutWorldInViewportExport(shape, ox, oy)
  if (!wl) return null
  const gx = x + wl.ox
  const gy = y + wl.oy
  const ix = gx + wl.imgLeft
  const iy = gy + wl.imgTop
  const cid = imageClipId(shape)
  return `<g>
  <defs><clipPath id="${cid}"><rect x="${gx}" y="${gy}" width="${wl.vw}" height="${wl.vh}"/></clipPath></defs>
  <g clip-path="url(#${cid})">
    <image x="${ix}" y="${iy}" width="${wl.imgW}" height="${wl.imgH}"
      href="${escapeAttr(src)}" preserveAspectRatio="none"/>
  </g>
</g>`
}

/** An image scaled and panned inside its viewport, from its natural size. */
function filledImageSvg(shape, x, y, src, fit) {
  const nw = Number(shape.props.naturalW) || 0
  const nh = Number(shape.props.naturalH) || 0
  if (!(nw > 0 && nh > 0)) return null
  const fillScale = Number(shape.props.imageFillScale) || 1
  const panX = Number(shape.props.imagePanX) || 0
  const panY = Number(shape.props.imagePanY) || 0
  const { ox: clipOx, oy: clipOy, vw, vh } = imageClipOffsetInShape(shape)
  const layout = computeImageFillLayout(nw, nh, vw, vh, fillScale, panX, panY, fit === 'contain' ? 'contain' : 'cover')
  if (!layout) return null
  const cid = imageClipId(shape)
  const gx = x + clipOx
  const gy = y + clipOy
  return `<g>
  <defs><clipPath id="${cid}"><rect x="${gx}" y="${gy}" width="${vw}" height="${vh}"/></clipPath></defs>
  <g clip-path="url(#${cid})">
    <g transform="translate(${gx + vw / 2 + layout.panX} ${gy + vh / 2 + layout.panY})">
      <image x="${-layout.imgW / 2}" y="${-layout.imgH / 2}" width="${layout.imgW}" height="${layout.imgH}"
        href="${escapeAttr(src)}" preserveAspectRatio="none"/>
    </g>
  </g>
</g>`
}

function serializeImage(shape, ox, oy) {
  const x = shape.x - ox
  const y = shape.y - oy
  const src = shape.props.src || ''
  const fit = shape.props.fit ?? 'cover'

  if (!src) {
    return `<rect x="${x}" y="${y}" width="${shape.w}" height="${shape.h}" fill="#f5f5f5" stroke="rgba(0,0,0,0.1)" stroke-width="1" rx="4"/>`
  }

  const anchored = canUseImageWorldAnchor(shape) ? worldAnchoredImageSvg(shape, x, y, src, ox, oy) : null
  if (anchored) return anchored
  const filled = filledImageSvg(shape, x, y, src, fit)
  if (filled) return filled

  return `<image x="${x}" y="${y}" width="${shape.w}" height="${shape.h}"
    href="${escapeAttr(src)}"
    preserveAspectRatio="${fit === 'contain' ? 'xMidYMid meet' : 'xMidYMid slice'}"
    clip-path="inset(0 round 4px)"
  />`
}

const PRIMITIVE_LABEL_FAMILIES = {
  serif: "Georgia, 'Times New Roman', serif",
  sans: 'Inter, system-ui, sans-serif',
  mono: "'SF Mono', 'Courier New', monospace",
}

/** Dash pattern for a stroke: '8,6' when dashed, width-scaled dots when dotted, '' when solid. */
function strokeDashArray(dash, strokeWidth) {
  return dash === 'dashed'
    ? '8,6'
    : dash === 'dotted'
      ? `${Math.max(2, strokeWidth * 0.35)},${Math.max(14, strokeWidth * 3.6)}`
      : ''
}

/** Works out the fill, stroke, stroke width and dash a primitive is drawn with, plus the attribute text they share. */
function primitivePaint(fill, strokeProp, strokeWidthProp, dash) {
  const noFill = !fill || fill === 'none' || fill === 'transparent'
  const noStroke = !strokeProp || strokeProp === 'none' || strokeProp === 'transparent'
  const stroke = noStroke ? 'none' : strokeProp
  const strokeWidth = noStroke ? 0 : strokeWidthProp
  const dashArray = strokeDashArray(dash, strokeWidth)
  const fillVal = noFill ? 'none' : fill
  const commonAttrs = `fill="${fillVal}" stroke="${stroke}" stroke-width="${strokeWidth}"${dashArray ? ` stroke-dasharray="${dashArray}"` : ''}`
  return { noFill, stroke, strokeWidth, dashArray, commonAttrs }
}

/** Reads a primitive's props with their defaults and returns everything the drawing steps need. */
function readPrimitiveStyle(shape) {
  const {
    geo = 'rectangle',
    fill = '#6E9AC9',
    stroke: strokeProp = 'rgba(0,0,0,0.15)',
    strokeWidth: strokeWidthProp = 1.5,
    opacity = 1,
    dash = 'solid',
    borderRadius = 0,
  } = shape.props
  return { geo, fill, opacity, borderRadius, ...primitivePaint(fill, strokeProp, strokeWidthProp, dash) }
}

/** Trapezoid outline: the top edge is narrowed by the shape's taper. */
function trapezoidSvg(shape, w, h, style) {
  const { strokeWidth, commonAttrs } = style
  const t = Math.max(0, Math.min(1, Number(shape.props?.taper ?? 0.5) || 0))
  const inset = ((w - strokeWidth) * (1 - t)) / 2
  const sw2 = strokeWidth / 2
  return `<polygon points="${sw2 + inset},${sw2} ${w - sw2 - inset},${sw2} ${w - sw2},${h - sw2} ${sw2},${h - sw2}" ${commonAttrs} stroke-linejoin="round"/>`
}

/** Icon glyph, centred in the box and drawn in the fill colour (or the stroke when there is no fill). */
function iconGlyphSvg(shape, w, h, style) {
  const { fill, noFill, stroke } = style
  const iconSize = Math.max(12, Math.min(w, h) * 0.78)
  const ix = (w - iconSize) / 2
  const iy = (h - iconSize) / 2
  const scale = iconSize / CANVAS_ICON_VIEWBOX
  const iconColor = noFill
    ? (stroke && stroke !== 'none' && stroke !== 'transparent' ? stroke : '#2A2928')
    : fill
  const paths = canvasIconSvgInner(shape.props?.icon)
  return `<g transform="translate(${ix}, ${iy}) scale(${scale})" fill="none" stroke="${iconColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</g>`
}

/** Squircle path, using the shape's own corner radius when it has one. */
function squircleSvg(shape, w, h, style) {
  const { strokeWidth, borderRadius, commonAttrs } = style
  const iw = w - strokeWidth
  const ih = h - strokeWidth
  const d = squirclePath({
    w: iw,
    h: ih,
    x: strokeWidth / 2,
    y: strokeWidth / 2,
    radius: borderRadius > 0 ? borderRadius : squircleRadiusFor(iw, ih),
    smoothing: shape.props?.cornerSmoothing ?? SQUIRCLE_SMOOTHING,
  })
  return `<path d="${d}" ${commonAttrs} stroke-linejoin="round"/>`
}

/** Horizontal line primitive through the middle of the box. */
function linePrimitiveSvg(w, h, style) {
  const { fill, noFill, stroke, strokeWidth, dashArray } = style
  return `<line x1="${strokeWidth}" y1="${h / 2}" x2="${w - strokeWidth}" y2="${h / 2}" stroke="${noFill ? fill || stroke : stroke}" stroke-width="${strokeWidth * 1.5}" stroke-linecap="round"${dashArray ? ` stroke-dasharray="${dashArray}"` : ''}/>`
}

/** Draws the primitive's outline for its geo; unknown geos fall back to a rectangle. */
function primitiveBodySvg(shape, w, h, style) {
  const { geo, strokeWidth, borderRadius, commonAttrs } = style
  switch (geo) {
    case 'ellipse':
    case 'circle':
      return `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${w / 2 - strokeWidth / 2}" ry="${h / 2 - strokeWidth / 2}" ${commonAttrs}/>`
    case 'triangle':
      return `<polygon points="${w / 2},${strokeWidth / 2} ${w - strokeWidth / 2},${h - strokeWidth / 2} ${strokeWidth / 2},${h - strokeWidth / 2}" ${commonAttrs}/>`
    case 'trapezoid':
      return trapezoidSvg(shape, w, h, style)
    case 'diamond':
      return `<polygon points="${w / 2},${strokeWidth / 2} ${w - strokeWidth / 2},${h / 2} ${w / 2},${h - strokeWidth / 2} ${strokeWidth / 2},${h / 2}" ${commonAttrs}/>`
    case 'hexagon': {
      const pts = hexPoints(w, h, strokeWidth)
      return `<polygon points="${pts}" ${commonAttrs}/>`
    }
    case 'star': {
      const pts = starPoints(w, h, 5, strokeWidth)
      return `<polygon points="${pts}" ${commonAttrs}/>`
    }
    case 'pill': {
      const r = pillRadiusFor(w, h, strokeWidth)
      return `<rect x="${strokeWidth / 2}" y="${strokeWidth / 2}" width="${w - strokeWidth}" height="${h - strokeWidth}" rx="${r}" ry="${r}" ${commonAttrs}/>`
    }
    case 'icon':
      return iconGlyphSvg(shape, w, h, style)
    case 'squircle':
      return squircleSvg(shape, w, h, style)
    case 'line':
      return linePrimitiveSvg(w, h, style)
    default:
      return `<rect x="${strokeWidth / 2}" y="${strokeWidth / 2}" width="${w - strokeWidth}" height="${h - strokeWidth}" rx="${borderRadius}" ${commonAttrs}/>`
  }
}

/** Picks the label's font size, weight, colour and family, fitting the size to the shape when none is set. */
function primitiveLabelType(shape, label, w, h, style) {
  const { geo, fill, noFill, stroke } = style
  const labelFontSize = shape.props?.labelFontSize
    ?? shape.props?.fontSize
    ?? fitLabelFontSize(label, w, h, geo, shapeLabelCeiling(shape.props?.labelMaxFontSize, w, h))
  const labelWeight = shape.props?.labelFontWeight ?? 500
  const labelFill = shape.props?.labelColor || primitiveLabelColor(fill, noFill, stroke, {
    fontSize: labelFontSize,
    fontWeight: labelWeight,
  })
  const labelFamily = PRIMITIVE_LABEL_FAMILIES[shape.props?.labelFontFamily] ?? 'Inter, system-ui, sans-serif'
  return { labelFontSize, labelWeight, labelFill, labelFamily }
}

/** Draws the primitive's centred label (and its icon badge, if any); '' when there is no label. */
function primitiveLabelSvg(shape, w, h, style) {
  const { geo } = style
  const label = String(shape.props?.label ?? '').trim()
  if (!label) return ''
  // Match the canvas: same fitted size, same wrap points. SVG text does not
  // flow, so each line is placed as its own tspan around the vertical centre.
  const { labelFontSize, labelWeight, labelFill, labelFamily } = primitiveLabelType(shape, label, w, h, style)
  const lines = wrapLabelLines(label, labelFontSize, labelBoxFor(geo, w, h).w)
  const lineH = labelFontSize * LABEL_LINE_HEIGHT
  // Triangles carry their label low, where they are wide (as on the canvas).
  const centreY = geo === 'triangle' ? h * 0.68 : h / 2
  // A label icon sits above the words, the pair centred together.
  const badge = shape.props?.labelIcon && geo !== 'icon' ? Math.round(labelFontSize * 1.5) : 0
  const badgeGap = badge ? Math.round(labelFontSize * 0.4) : 0
  const blockH = lines.length * lineH + (badge ? badge + badgeGap : 0)
  const firstY = badge
    ? centreY - blockH / 2 + badge + badgeGap + lineH / 2
    : centreY - ((lines.length - 1) * lineH) / 2
  let svg = ''
  if (badge) {
    const scale = badge / CANVAS_ICON_VIEWBOX
    svg += `<g transform="translate(${w / 2 - badge / 2}, ${centreY - blockH / 2}) scale(${scale})" fill="none" stroke="${labelFill}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${canvasIconSvgInner(shape.props.labelIcon)}</g>`
  }
  const tspans = lines
    .map((line, i) => `<tspan x="${w / 2}" y="${firstY + i * lineH}">${escapeHtml(line)}</tspan>`)
    .join('')
  svg += `<text text-anchor="middle" dominant-baseline="central" font-family="${labelFamily.replace(/"/g, "'")}" font-size="${labelFontSize}" font-weight="${labelWeight}" fill="${labelFill}">${tspans}</text>`
  return svg
}

function serializePrimitive(shape, ox, oy) {
  const x = shape.x - ox
  const y = shape.y - oy
  const { w, h } = shape
  const style = readPrimitiveStyle(shape)

  let inner = primitiveBodySvg(shape, w, h, style)
  inner += primitiveLabelSvg(shape, w, h, style)

  return `<g transform="translate(${x}, ${y})" opacity="${style.opacity}">${inner}</g>`
}

function serializeLine(shape, ox, oy) {
  const p = shape.props || {}
  const pagePts = linePagePoints(shape).map(pt => ({ x: pt.x - ox, y: pt.y - oy }))
  const pathD = buildLinePathD(pagePts, p.spline || 'line')
  const strokeWidth = p.strokeWidth ?? 4
  const dashArray =
    p.dash === 'dashed'
      ? '8,6'
      : p.dash === 'dotted'
        ? `${Math.max(2, strokeWidth * 0.35)},${Math.max(14, strokeWidth * 3.6)}`
        : ''
  return `<path d="${pathD}" fill="none" stroke="${p.color || '#2A2928'}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${dashArray ? ` stroke-dasharray="${dashArray}"` : ''}/>`
}

function offsetTerminal(term, ox, oy) {
  const shift = (pt) => ({ x: pt.x - ox, y: pt.y - oy })
  return {
    ...term,
    edge: shift(term.edge),
    outer: shift(term.outer),
    stub: shift(term.stub),
  }
}

/** The elbow route's path: filleted corners when the route has them, else straight segments. */
function elbowArrowPathD(geom, ends, caps) {
  const { x1, y1, x2, y2 } = ends
  if (geom.fillet) {
    return buildTrimmedElbowPathD({ x1, y1, x2, y2, fillet: geom.fillet, ...caps, st: geom.st, et: geom.et })
  }
  return buildTrimmedPolylinePathD({
    points: geom.points ?? [{ x: x1, y: y1 }, { x: x2, y: y2 }],
    ...caps,
    st: geom.st,
    et: geom.et,
  })
}

/** The curved route's path: with straight leads off the shapes when it has them, else one cubic. */
function curvedArrowPathD(geom, ends, caps) {
  const { x1, y1, x2, y2 } = ends
  if (geom.hasStartLead || geom.hasEndLead) {
    return buildTrimmedCurvedRoutePathD({
      x1,
      y1,
      x2,
      y2,
      startStub: geom.startStub,
      endStub: geom.endStub,
      hasStartLead: geom.hasStartLead,
      hasEndLead: geom.hasEndLead,
      c1x: geom.cpx,
      c1y: geom.cpy,
      c2x: geom.c2x,
      c2y: geom.c2y,
      ...caps,
    })
  }
  return buildTrimmedCubicPathD({ x0: x1, y0: y1, c1x: geom.cpx, c1y: geom.cpy, c2x: geom.c2x, c2y: geom.c2y, x3: x2, y3: y2, ...caps })
}

/** The arrow shaft's path for its route, trimmed where its caps sit. */
function arrowPathD(geom, routing, bend, ends, caps) {
  if (geom.isElbow) return elbowArrowPathD(geom, ends, caps)
  if (routing === 'curved') return curvedArrowPathD(geom, ends, caps)
  const { x1, y1, x2, y2 } = ends
  return buildTrimmedShaftPathD({ x1, y1, x2, y2, cpx: geom.cpx, cpy: geom.cpy, bend, ...caps, st: geom.st, et: geom.et })
}

/** The arrow's caption: a pill at the route's middle, the same box as ArrowShape draws. */
function arrowLabelSvg(shape, label, mid) {
  const mx = mid.x
  const my = mid.y
  // Same caption box as ArrowShape, including a styled diagram's own type.
  const p = shape.props || {}
  const size = p.labelFontSize ?? 11
  const family = p.labelFontFamily ?? 'sans'
  const bg = p.labelBackground ?? 'white'
  const lw = label.length * size * (family === 'mono' ? 0.62 : 0.58) + size * 1.4
  const lh = size * 1.65
  return `<rect x="${mx - lw / 2}" y="${my - lh / 2}" width="${lw}" height="${lh}" rx="${lh / 2}" fill="${bg}" stroke="${bg === 'white' ? 'rgba(0,0,0,0.12)' : 'none'}" stroke-width="1"/>` +
    `<text x="${mx}" y="${my + size * 0.41}" text-anchor="middle" font-size="${size}" font-family="${PRIMITIVE_LABEL_FAMILIES[family] ?? family}" font-weight="500" fill="${p.labelColor ?? 'rgba(0,0,0,0.65)'}">${escapeHtml(label)}</text>`
}

function serializeArrow(shape, ox, oy, shapes) {
  const { startTerm, endTerm } = resolveArrowEndpoints(shape, shapes, 1)
  const p = shape.props
  const {
    color = 'rgba(0,0,0,0.75)',
    strokeWidth = 1.5,
    dash = 'solid',
    arrowheadStart = 'none',
    arrowheadEnd = 'arrow',
    label = '',
    bend = 0,
    routing = 'direct',
  } = p

  const geom = buildConnectorRoute(
    offsetTerminal(startTerm, ox, oy),
    offsetTerminal(endTerm, ox, oy),
    { bend, routing, strokeWidth, zoom: 1, avoid: offsetSurroundings(arrowRouteAvoid(shape, shapes, { startTerm, endTerm, zoom: 1 }), ox, oy) },
  )
  // An elbow that goes around other shapes may leave from another side: its ends are the route's.
  const { start, end } = routeEnds(geom, offsetTerminal(startTerm, ox, oy), offsetTerminal(endTerm, ox, oy))
  const x1 = start.x
  const y1 = start.y
  const x2 = end.x
  const y2 = end.y
  const dotR = Math.max(6, strokeWidth * 2.15)
  const pathD = arrowPathD(geom, routing, bend, { x1, y1, x2, y2 }, { strokeWidth, dotR, arrowheadStart, arrowheadEnd })
  const dashArray = strokeDashArray(dash, strokeWidth)

  let svg = `<path d="${pathD}" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${dashArray ? ` stroke-dasharray="${dashArray}"` : ''}/>`

  const headSize = Math.max(8, strokeWidth * 4.5) * 1.2
  svg += capSvgFragment(arrowheadEnd, x2, y2, geom.et.dx, geom.et.dy, color, strokeWidth, headSize, dotR)
  svg += capSvgFragment(arrowheadStart, x1, y1, -geom.st.dx, -geom.st.dy, color, strokeWidth, headSize, dotR)

  if (label) svg += arrowLabelSvg(shape, label, geom.mid)

  return svg
}

function serializeDraw(shape, ox, oy) {
  const points = shape.props?.points ?? []
  const tool = shape.props?.tool ?? 'draw'
  const color = shape.props?.color ?? '#1a1a1a'
  if (!points.length) return ''

  const local = points.map(p => [p.x, p.y, p.pressure ?? 0.5])
  const options = getStrokeOptions(tool, true, shape.props?.size, {
    simulatePressure: shape.props?.simulatePressure,
    usesRealPressure: shape.props?.simulatePressure === false || points.some((p) => {
      const pr = p.pressure
      return typeof pr === 'number' && pr > 0 && pr < 1 && Math.abs(pr - 0.5) > 0.02
    }),
  })
  const outlinePoints = computeStrokeOutline(local, options)
  const pathD = getSvgPathFromStroke(outlinePoints)
  if (!pathD) return ''

  const isHighlight = tool === 'highlight'
  const x = shape.x - ox
  const y = shape.y - oy

  return `<g transform="translate(${x}, ${y})">
    <path d="${pathD}" fill="${isHighlight ? '#FFD600' : color}" opacity="${isHighlight ? 0.35 : 0.88}" stroke="none"/>
  </g>`
}

/**
 * What a frame draws inside its clip: its children, and through any group
 * among them, that group's members (a group draws nothing itself). A nested
 * frame stops the walk; it draws its own contents.
 */
function frameContents(shapes, frameId) {
  const out = []
  const seen = new Set([frameId])
  const walk = (parentId) => {
    for (const s of Object.values(shapes)) {
      if (s.parentId !== parentId || seen.has(s.id)) continue
      seen.add(s.id)
      if (isGroup(s)) walk(s.id)
      else out.push(s)
    }
  }
  walk(frameId)
  return out.sort((a, b) => a.zIndex - b.zIndex)
}

/** The frame a shape draws inside, through any groups around it; null when none. */
function enclosingFrameId(shape, shapes) {
  const seen = new Set()
  let parent = shapes[shape?.parentId]
  while (isGroup(parent) && !seen.has(parent.id)) {
    seen.add(parent.id)
    parent = shapes[parent.parentId]
  }
  return parent?.type === 'frame' ? parent.id : null
}

function frameStrokeAttr(shape, label) {
  const { stroke, strokeWidth } = shape.props
  if (typeof stroke === 'string' && stroke && stroke !== 'none' && stroke !== 'transparent') {
    return `stroke="${escapeHtml(stroke)}" stroke-width="${Number(strokeWidth) || 1}"`
  }
  const isLayoutBox = Boolean(shape.props?.layout?.mode) || shape.meta?.role === 'layout-box'
  if (shape.parentId && isLayoutBox && !label) return 'stroke="none"'
  return 'stroke="rgba(0,0,0,0.12)" stroke-width="1"'
}

function frameRectPaint(shape, label) {
  const bg = shape.props.background ?? '#ffffff'
  const { borderRadius } = shape.props
  const rx = Number.isFinite(borderRadius) ? Math.min(borderRadius, shape.w / 2, shape.h / 2) : 4
  return {
    fill: bg === 'transparent' ? 'none' : bg,
    edge: frameStrokeAttr(shape, label),
    rx,
  }
}

function serializeFrame(shape, ox, oy, shapes) {
  const x = shape.x - ox
  const y = shape.y - oy
  const label = shape.props.label ?? ''

  let svg = ''

  // Label above the frame
  if (label) {
    svg += `<text x="${x + 4}" y="${y - 6}" font-size="11" font-weight="600" font-family="'Inter', system-ui, sans-serif" fill="rgba(0,0,0,0.45)">${escapeHtml(label)}</text>`
  }

  // Frame background. Nested label-less layout frames are borderless unless given an explicit stroke.
  const { fill, edge, rx } = frameRectPaint(shape, label)
  svg += `<rect x="${x}" y="${y}" width="${shape.w}" height="${shape.h}" fill="${fill}" ${edge} rx="${rx}"/>`

  // Clip children
  const clipId = `frame-clip-${shape.id}`
  svg += `<defs><clipPath id="${clipId}"><rect x="${x}" y="${y}" width="${shape.w}" height="${shape.h}" rx="${rx}"/></clipPath></defs>`
  svg += `<g clip-path="url(#${clipId})">`

  // Serialize frame children (group members included; groups draw nothing)
  const children = frameContents(shapes, shape.id)

  const childIds = new Set(children.map(s => s.id))
  const inferredArrows = Object.values(shapes)
    .filter(s => (
      s.type === 'arrow'
      && !childIds.has(s.id)
      && inferArrowParentId(s, shapes) === shape.id
    ))
    .sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0))
  const arrowsInFrame = [
    ...children.filter(s => s.type === 'arrow'),
    ...inferredArrows,
  ]
  const nonArrowChildren = children.filter(s => s.type !== 'arrow')

  // Arrows first (above the fill), then mind-map edges, then nodes — so
  // a frame's opaque background cannot hide connectors the way the live
  // canvas used to when ArrowLayer painted behind ShapeLayer.
  for (const arrow of arrowsInFrame) {
    svg += serializeShape(arrow, ox, oy, shapes)
  }

  // Mind-map edges between this frame's nodes — above the frame background,
  // behind the nodes, clipped with them.
  svg += serializeMindEdges(children, shapes, ox, oy)

  for (const child of nonArrowChildren) {
    svg += serializeShape(child, ox, oy, shapes)
  }

  svg += '</g>'
  return svg
}

function serializePortal(shape, ox, oy) {
  const x = shape.x - ox
  const y = shape.y - oy
  const label = shape.props.label || 'Open canvas'

  return `<foreignObject x="${x}" y="${y}" width="${shape.w}" height="${shape.h}">
    <div xmlns="${XHTML_NS}" style="
      width: ${shape.w}px; height: ${shape.h}px;
      background: white; border: 1px solid rgba(0,0,0,0.1);
      border-radius: 8px; padding: 12px 16px;
      box-sizing: border-box; display: flex; align-items: center; gap: 8px;
      font-family: 'Inter', system-ui, sans-serif; font-size: 13px;
      color: rgba(0,0,0,0.7);
    ">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" xmlns="${SVG_NS}">
        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
        <polyline points="15 3 21 3 21 9"/>
        <line x1="10" y1="14" x2="21" y2="3"/>
      </svg>
      ${escapeHtml(label)}
    </div>
  </foreignObject>`
}

function serializeComputed(shape, ox, oy) {
  const x = shape.x - ox
  const y = shape.y - oy
  const svg = shape.props.lastGoodOutput || ''
  if (!svg) {
    return `<rect x="${x}" y="${y}" width="${shape.w}" height="${shape.h}" fill="#FFFEF9" stroke="rgba(0,0,0,0.12)" stroke-width="1"/>`
  }
  const href = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  return `<image x="${x}" y="${y}" width="${shape.w}" height="${shape.h}" href="${escapeAttr(href)}" preserveAspectRatio="xMidYMid meet"/>`
}

// Mind-map node — mirrors the .nce-mindnode DOM styling (canvas-engine.css):
// white rounded pill, hairline border, Inter 14/500 label. Unaccepted
// ghost suggestions keep their styling (dashed violet, tinted bg).
function serializeMindnode(shape, ox, oy) {
  const x = shape.x - ox
  const y = shape.y - oy
  const { w, h } = shape
  const meta = mm(shape) ?? {}
  const isGhost = !!meta.ghost

  const fill = shape.props?.fill || (isGhost ? '#FBF9FE' : '#FFFFFF')
  const stroke = isGhost ? '#B39ED6' : 'rgba(0,0,0,0.12)'
  const dashAttr = isGhost ? ' stroke-dasharray="4,3"' : ''

  let svg = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="1"${dashAttr}/>`

  const label = String(shape.props?.content ?? '').trim()
  if (label) {
    const fg = typeof fill === 'string' && fill.startsWith('#')
      ? textColorForBackground(fill)
      : '#2A2928'
    svg += `<text x="${x + 14}" y="${y + h / 2}" dominant-baseline="central" font-family="'Inter', system-ui, sans-serif" font-size="14" font-weight="500" fill="${fg}">${escapeHtml(label)}</text>`
  }

  return isGhost ? `<g opacity="0.6">${svg}</g>` : svg
}

/**
 * Mind-map edges are a projection of `meta.mindmap.parentId` (MindEdgeLayer),
 * never shapes — re-derive them here for every node in `nodes` whose parent is
 * also in `nodes`. Same visibility rule as the live layer: edges into a
 * collapsed subtree are hidden. `skipEdge(parent, child)` lets a caller carve
 * out pairs another pass already draws (frame-contained edges are drawn inside
 * the frame's clip group by serializeFrame).
 */
function serializeMindEdges(nodes, shapes, ox, oy, skipEdge) {
  const edges = collectMindEdges(shapes, nodes, {
    parentIds: new Set(nodes.map(s => s.id)),
    skipEdge,
  })
  if (!edges.length) return ''
  const paths = edges.map(edge => {
    const attrs = Object.entries(mindEdgeStrokeAttrs(edge)).map(([k, v]) => ` ${k}="${v}"`).join('')
    return `<path d="${edge.d}" fill="none"${attrs}/>`
  }).join('')
  // Edge paths are in page coordinates; shift into export space here.
  return `<g transform="translate(${-ox}, ${-oy})">${paths}</g>`
}

// ── Shape dispatcher ────────────────────────────────────────────────────────

/** Each shape type's SVG writer. A group has no look of its own (no fill, border or clip): its members export on their own at their canvas coordinates, so it is not here. */
const SHAPE_SERIALIZERS = new Map([
  ['note', serializeNote],
  ['text', serializeText],
  ['document', serializeDocument],
  ['image', serializeImage],
  ['primitive', serializePrimitive],
  ['arrow', serializeArrow],
  ['line', serializeLine],
  ['draw', serializeDraw],
  ['frame', serializeFrame],
  ['portal', serializePortal],
  // Same visibility rule as ShapeLayer: collapsed ancestors hide the subtree.
  ['mindnode', (shape, ox, oy, shapes) => (isHidden(shapes, shape.id) ? '' : serializeMindnode(shape, ox, oy))],
  ['computed', serializeComputed],
])

export function serializeShape(shape, ox, oy, shapes) {
  const rotation = shape.rotation
    ? ` transform="rotate(${shape.rotation}, ${shape.x - ox + shape.w / 2}, ${shape.y - oy + shape.h / 2})"`
    : ''

  const serialize = SHAPE_SERIALIZERS.get(shape.type)
  const inner = serialize ? serialize(shape, ox, oy, shapes) : ''
  if (!inner) return ''
  return rotation ? `<g${rotation}>${inner}</g>` : inner
}

// Primitive geometry helpers (same as PrimitiveShape)
function hexPoints(w, h, pad = 2) {
  const cx = w / 2, cy = h / 2, rx = w / 2 - pad, ry = h / 2 - pad
  const pts = []
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i - Math.PI / 6
    pts.push(`${(cx + rx * Math.cos(a)).toFixed(2)},${(cy + ry * Math.sin(a)).toFixed(2)}`)
  }
  return pts.join(' ')
}

function starPoints(w, h, points = 5, pad = 2) {
  const cx = w / 2, cy = h / 2
  const outerR = Math.min(w, h) / 2 - pad, innerR = outerR * 0.4
  const step = Math.PI / points
  const path = []
  for (let i = 0; i < 2 * points; i++) {
    const angle = i * step - Math.PI / 2
    const r = i % 2 === 0 ? outerR : innerR
    path.push(`${(cx + r * Math.cos(angle)).toFixed(2)},${(cy + r * Math.sin(angle)).toFixed(2)}`)
  }
  return path.join(' ')
}

// ── Utility ─────────────────────────────────────────────────────────────────

function isPaperNote(bg) {
  const hex = String(bg || '').trim().toLowerCase()
  if (hex === '#fff' || hex === '#ffffff' || hex === 'white') return true
  const m = hex.match(/^#([0-9a-f]{6})$/)
  if (!m) return false
  const n = parseInt(m[1], 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  return r > 245 && g > 245 && b > 245
}

/** Explicit non-white highlight tint on a <mark> tag (data-color or inline background-color). */
function explicitMarkBackground(attrs) {
  const dataColor = /\bdata-color\s*=\s*(['"])([^'"]+)\1/i.exec(attrs)?.[2]?.trim()
  if (dataColor && !isLegacyWhiteHighlight(dataColor)) return dataColor
  const styleVal = /\bstyle\s*=\s*(['"])([\s\S]*?)\1/i.exec(attrs)?.[2]
  const inlineBg = styleVal ? /\bbackground-color\s*:\s*([^;]+)/i.exec(styleVal)?.[1]?.trim() : null
  if (inlineBg && !isLegacyWhiteHighlight(inlineBg)) return inlineBg
  return null
}

/**
 * html2canvas and foreignObject ignore the canvas stylesheet. Text highlights
 * are authored as bare or white <mark> (contrast on colored notes) and restyled
 * yellow on text shapes in CSS. Bake the visible color into the markup, while
 * preserving explicit multicolor <mark data-color="..."> tints.
 */
export function paintExportMarks(html, { background, color }) {
  if (!html || !/<mark\b/i.test(html)) return html
  return html.replace(/<mark\b([^>]*)>/gi, (full, attrs) => {
    const explicit = explicitMarkBackground(attrs)
    const bg = explicit || background
    const fg = explicit ? highlightInkColor(explicit) : color
    const style = `background-color:${bg};color:${fg};border-radius:2px;`
    if (/style\s*=/i.test(attrs)) {
      return full.replace(/style\s*=\s*(['"])([\s\S]*?)\1/i, (_, q, v) => {
        const cleaned = String(v)
          .replace(/background-color\s*:[^;"]*;?/gi, '')
          .replace(/(^|;)\s*color\s*:[^;"]*;?/gi, '$1')
        return `style=${q}${style}${cleaned}${q}`
      })
    }
    return `<mark${attrs} style="${style}">`
  })
}

function escapeHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function escapeAttr(str) {
  return str.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

const VOID_HTML_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
])

const TAG_RE = /<([a-zA-Z][-a-zA-Z0-9]*)([^<>]*)>/g
const ATTR_RE = /(\s+)([^\s"'>/=]+)(\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g

function xmlAttribute(match, space, attr, value) {
  if (!value) return `${space}${attr}="${attr}"`
  const raw = value.replace(/^\s*=\s*/, '')
  return /^["']/.test(raw) ? match : `${space}${attr}="${raw}"`
}

/** `<input checked>` → `<input checked="checked">`, `href=/x` → `href="/x"`: XML quotes every attribute. */
function closeBooleanAttributes(html) {
  return html.replace(TAG_RE, (_tag, name, attrs) => `<${name}${attrs.replace(ATTR_RE, xmlAttribute)}>`)
}

/**
 * Normalize author HTML so it is well-formed XHTML inside SVG <foreignObject>.
 *
 * `captureShapesAsPngDataUrl` loads the SVG via `new Image()` / blob URL. Browsers
 * parse that as strict XML, so HTML void tags (`<br>`), bare `&`, and HTML-only
 * entities (`&nbsp;`) make the entire capture fail — which is exactly what broke
 * `review_layout` on magazine layouts with rich multi-line body HTML.
 *
 * Prefer DOM re-serialization when available (browser + Vitest/jsdom). Fall back
 * to a conservative string rewrite for Node-only callers.
 */
export function toXhtmlFragment(html) {
  if (html == null) return ''
  const raw = String(html)
  if (!raw) return ''

  if (typeof document !== 'undefined' && typeof XMLSerializer !== 'undefined') {
    try {
      const doc = document.implementation.createHTMLDocument('')
      const container = doc.createElement('div')
      container.innerHTML = raw
      const serializer = new XMLSerializer()
      return Array.from(container.childNodes)
        .map((node) => serializer.serializeToString(node))
        .join('')
    } catch {
      // Fall through to the string path.
    }
  }

  return closeBooleanAttributes(raw)
    .replace(/&nbsp;/gi, '&#160;')
    .replace(/&ensp;/gi, '&#8194;')
    .replace(/&emsp;/gi, '&#8195;')
    .replace(/&mdash;/gi, '&#8212;')
    .replace(/&ndash;/gi, '&#8211;')
    .replace(/&hellip;/gi, '&#8230;')
    .replace(/&laquo;/gi, '&#171;')
    .replace(/&raquo;/gi, '&#187;')
    .replace(/&(?!(?:#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);)/g, '&amp;')
    .replace(
      /<(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)(\s[^>/]*)?\/?>/gi,
      (match, tag, attrs = '') => {
        if (/\/>\s*$/.test(match)) return match
        const name = String(tag).toLowerCase()
        if (!VOID_HTML_TAGS.has(name)) return match
        return `<${name}${attrs || ''}/>`
      },
    )
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Serialize selected shapes to an SVG string.
 *
 * @param {Set|Array} selectedIds
 * @returns {string} Complete SVG document as a string
 */
export function serializeSelectionAsSvg(selectedIds, opts = {}) {
  const { includeBackground = true } = opts
  const ids = selectedIds instanceof Set ? [...selectedIds] : selectedIds
  if (!ids.length) return ''

  const { shapeIds, shapes, bounds } = resolveExportSet(ids)
  if (!bounds) return ''

  const padding = EXPORT_PADDING
  const w = bounds.w + padding * 2
  const h = bounds.h + padding * 2
  const ox = bounds.x - padding
  const oy = bounds.y - padding

  // Sort shapes by zIndex for correct layering
  // Skip frame children (also through groups) — they're serialized inside
  // serializeFrame. Groups draw nothing; their members draw on their own.
  const drawnByFrame = s => shapeIds.includes(enclosingFrameId(s, shapes))
  const exportShapes = shapeIds
    .map(id => shapes[id])
    .filter(s => s && !isGroup(s) && !drawnByFrame(s))
    .sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0))

  // Unparented arrows only — in-frame arrows are drawn inside serializeFrame
  // so the frame fill cannot cover them. Lines stay in zIndex order with the
  // shapes, matching the live canvas.
  const connectors = exportShapes.filter(s => {
    if (s.type !== 'arrow') return false
    const frameId = inferArrowParentId(s, shapes)
    return !(frameId && shapeIds.includes(frameId))
  })
  const nonConnectors = exportShapes.filter(s => s.type !== 'arrow')

  // Mind-map edges follow the live stacking (ArrowLayer < MindEdgeLayer <
  // ShapeLayer): above connectors, behind nodes. Built from the full export
  // set — frame-contained nodes are excluded from exportShapes but still have
  // edges. Pairs inside one exported frame are skipped here; serializeFrame
  // draws those within the frame's clip group.
  const allExported = shapeIds.map(id => shapes[id]).filter(Boolean)
  const inSameExportedFrame = (parent, child) => {
    const frameId = enclosingFrameId(child, shapes)
    return !!frameId && frameId === enclosingFrameId(parent, shapes) && shapeIds.includes(frameId)
  }

  let body = ''
  for (const shape of connectors) body += serializeShape(shape, ox, oy, shapes)
  body += serializeMindEdges(allExported, shapes, ox, oy, inSameExportedFrame)
  for (const shape of nonConnectors) body += serializeShape(shape, ox, oy, shapes)

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="${SVG_NS}" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  ${includeBackground ? `<rect width="${w}" height="${h}" fill="white"/>` : ''}
  ${body}
</svg>`
}

// ── Standalone computed SVG ────────────────────────────────────────────────

const VIEWBOX_ATTR_RE = /\sviewBox\s*=\s*("([^"]*)"|'([^']*)')/i

function formatSvgNumber(n) {
  return String(Math.round(Number(n) * 1000) / 1000)
}

/** min-x, min-y, width, height of the root viewBox, or null. */
function readRootViewBox(tag) {
  const match = tag.match(VIEWBOX_ATTR_RE)
  if (!match) return null
  const parts = String(match[2] ?? match[3]).trim().split(/[\s,]+/).map(Number)
  return parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0 ? parts : null
}

/** Explicit width/height replace any max-width cap (Mermaid writes one on the root). */
function stripRootMaxWidth(tag) {
  return tag.replace(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i, (_match, dq, sq) => {
    const quote = dq != null ? '"' : "'"
    const css = String(dq ?? sq).replace(/(?:^|;)\s*max-width\s*:[^;]*/gi, '').replace(/^\s*;\s*/, '').trim()
    return css ? ` style=${quote}${css}${quote}` : ''
  })
}

/**
 * Root <svg> at the shape's current size. The viewBox stays as drawn (or is
 * added from the natural size) so a resized graphic scales instead of crops.
 */
function resizeRootSvgTag(tag, shape, viewBox) {
  let next = stripRootMaxWidth(tag).replace(/\s(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
  if (!VIEWBOX_ATTR_RE.test(next)) next = next.replace(/^<svg\b/i, `<svg viewBox="${viewBox.map(formatSvgNumber).join(' ')}"`)
  return next.replace(/^<svg\b/i, `<svg width="${formatSvgNumber(shape.w)}" height="${formatSvgNumber(shape.h)}"`)
}

/** Width and height of the box a w×h rectangle fills once rotated by `degrees`. */
function rotatedBounds(w, h, degrees) {
  const rad = (Number(degrees) * Math.PI) / 180
  const cos = Math.abs(Math.cos(rad))
  const sin = Math.abs(Math.sin(rad))
  return { w: w * cos + h * sin, h: w * sin + h * cos }
}

/**
 * A rotated shape exports as the canvas draws it: the outer document grows to
 * the rotated bounding box so no corner is clipped, and the shape-sized SVG
 * sits centred inside it, turned about its own centre.
 */
function rotateStandaloneSvg(svg, shape) {
  if (!shape.rotation) return svg
  const bounds = rotatedBounds(shape.w, shape.h, shape.rotation)
  const [outerW, outerH] = [bounds.w, bounds.h].map(formatSvgNumber)
  const x = formatSvgNumber((bounds.w - shape.w) / 2)
  const y = formatSvgNumber((bounds.h - shape.h) / 2)
  const turn = `rotate(${formatSvgNumber(shape.rotation)}, ${formatSvgNumber(bounds.w / 2)}, ${formatSvgNumber(bounds.h / 2)})`
  const inner = svg.replace(/^<svg\b/, `<svg x="${x}" y="${y}"`)
  return `<svg xmlns="${SVG_NAMESPACE}" width="${outerW}" height="${outerH}" viewBox="0 0 ${outerW} ${outerH}"><g transform="${turn}">${inner}</g></svg>`
}

function computedShapeViewBox(tag, svg) {
  const viewBox = readRootViewBox(tag)
  if (viewBox) return viewBox
  const natural = getSvgNaturalSize(svg)
  return natural ? [0, 0, natural.w, natural.h] : null
}

/**
 * One computed shape copied as its own editable vector SVG: the sanitized
 * renderer output at the shape's current size, with no white backdrop, no
 * export padding and no <image> wrapper, so a Figma paste lands as real paths.
 * Returns '' when the shape has no usable SVG output.
 */
export function extractStandaloneComputedSvg(shape) {
  if (shape?.type !== 'computed' || !(shape.w > 0) || !(shape.h > 0)) return ''
  const svg = sanitizeSvg(shape.props?.lastGoodOutput || '')
  const tag = svg ? (svg.match(/^<svg\b[^>]*>/i) || [])[0] : null
  if (!tag) return ''
  const viewBox = computedShapeViewBox(tag, svg)
  if (!viewBox) return ''
  const closeAt = svg.search(/<\/svg>\s*$/i)
  const body = svg.slice(tag.length, closeAt)
  return rotateStandaloneSvg(`${resizeRootSvgTag(tag, shape, viewBox)}${body}</svg>`, shape)
}

function singleComputedShape(selectedIds) {
  const ids = selectedIds instanceof Set ? [...selectedIds] : (selectedIds || [])
  if (ids.length !== 1) return null
  const { shapeIds, shapes } = resolveExportSet(ids)
  const shape = shapeIds.length === 1 ? shapes[shapeIds[0]] : null
  return shape?.type === 'computed' ? shape : null
}

/**
 * SVG for copy/download: a lone computed shape exports as its own vector
 * document; any other selection uses the padded multi-shape serializer.
 */
export function serializeSelectionForSvgExport(selectedIds, opts = {}) {
  const computed = singleComputedShape(selectedIds)
  const standalone = computed ? extractStandaloneComputedSvg(computed) : ''
  return standalone || serializeSelectionAsSvg(selectedIds, opts)
}

/**
 * Copy selected shapes as SVG to clipboard.
 */
export async function copySelectionAsSvg(selectedIds) {
  const svg = serializeSelectionForSvgExport(selectedIds)
  if (!svg) {
    showExportToast('Nothing to copy')
    return false
  }
  const ok = await writeSvgToClipboard(svg)
  showExportToast(ok ? 'Copied as SVG' : 'Failed to copy SVG')
  return ok
}

/**
 * The SVG file a download writes: a lone computed graphic as its own vector
 * document, anything else drawn exactly as the canvas shows it (fonts and
 * images embedded; see exportRender.js).
 */
export async function renderSelectionForSvgDownload(selectedIds) {
  const computed = singleComputedShape(selectedIds)
  const standalone = computed ? extractStandaloneComputedSvg(computed) : ''
  if (standalone) return standalone
  try {
    return await renderSelectionAsSvg(selectedIds)
  } catch (err) {
    // Keep the download working: the per-shape serializer is close, if not exact.
    console.warn('[SVG export] canvas render failed, using the shape serializer:', err?.message || err)
    return serializeSelectionAsSvg(selectedIds)
  }
}

/**
 * Download selected shapes as SVG file.
 */
export async function downloadSelectionAsSvg(selectedIds, filename = 'a6-export.svg') {
  const svg = await renderSelectionForSvgDownload(selectedIds)
  if (!svg) {
    showExportToast('Nothing to export')
    return
  }
  downloadSvg(svg, filename)
  showExportToast('SVG downloaded')
}
