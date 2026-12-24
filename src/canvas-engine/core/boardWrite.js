/**
 * How a shape an agent sends becomes a shape the board stores, and how an
 * agent's update becomes the change the board applies. No store and no page in
 * here: the window's adapter (adapters/canvasActionsAdapter.js) and the board
 * engine (boardEngine.js) both call these. Moved unchanged from the adapter.
 */
import { nanoid } from '../utils/nanoid.js'
import { AGENT_BUILT, AGENT_BUILT_LINE, TLDRAW_COLORS, colorPatchForType, resolveEditColor, roleColor } from '../utils/shapeColor.js'
import { contrastRatio, minimumContrastForPrimitiveLabel } from '../utils/colorContrast.js'
import { CATEGORY } from '../layout/boardTokens.js'
import { normalizeLayout } from '../layout/flowLayout.js'
import { CONNECTOR_ROUTING_DEFAULT } from '../utils/connectorRouting.js'
import { getGridAddress } from './boardRules.js'
import {
  normalizeBinding,
  withResolvedArrowBox,
  pagePointsToLineShape,
  tldrawLinePointsToAbsolute,
} from '../utils/connectorGeometry.js'
import { normalizeRichHtml } from '../utils/normalizeRichHtml.js'
import { normalizePrimitiveGeo } from '../utils/primitiveGeo.js'
import { MATTE_PADDING } from '../utils/imageFill.js'
import { isShadowableShapeType, normalizeShadowProp } from '../utils/noteShadow.js'
import {
  isDocumentType,
  normalizeBool,
  normalizeDash,
  normalizeOpacity,
  normalizeRotation,
  normalizeTextAlign,
  normalizeVerticalAlign,
} from '../utils/shapeLook.js'
import {
  applyComputedSourceEdit,
  createDefaultComputedProps,
  pickComputedProps,
} from '../computed/computedObject.js'

function resolveColor(color) {
  if (!color) return '#2A2929'
  if (color.startsWith('#') || color.startsWith('rgb')) return color
  // A role word ("emphasis") names the same brick on a line or a letter (A6-589).
  return roleColor(color) ?? TLDRAW_COLORS[color] ?? '#2A2929'
}

/**
 * A shape's label follows its fill (A6-589): a label colour that no longer
 * reads on the new fill is cleared, so the renderer picks a readable one.
 */
function labelColorAfterFill(existing, fill, props) {
  const label = existing.props?.labelColor
  if (!label || typeof fill !== 'string' || !/^(#|rgb)/i.test(fill)) return undefined
  if (props.labelColor !== undefined || props.textColor !== undefined) return undefined
  const size = props.labelFontSize ?? existing.props?.labelFontSize ?? 14
  const weight = props.labelFontWeight ?? existing.props?.labelFontWeight ?? 500
  return contrastRatio(label, fill) >= minimumContrastForPrimitiveLabel(size, weight) ? undefined : ''
}

/**
 * A fill this adapter writes is agent-built (Em, or an outside agent over
 * MCP): colour words take the soft category set (A6-587), a hex is kept as
 * given, and no colour at all gives the soft yellow sticky. A word A6 cannot
 * read is passed on as written, as before.
 */
function resolveAgentFill(color, fallback = CATEGORY.yellow) {
  if (color == null || color === '') return fallback
  if (typeof color !== 'string') return fallback
  return resolveEditColor(color, AGENT_BUILT) ?? color
}


function alignProps(type, props) {
  const out = {}
  if (type === 'note') {
    const verticalAlign = normalizeVerticalAlign(props.verticalAlign)
    if (verticalAlign) out.verticalAlign = verticalAlign
  }
  if (type === 'note' || type === 'text') {
    const textAlign = normalizeTextAlign(props.textAlign)
    if (textAlign) out.textAlign = textAlign
  }
  return out
}

function imageChromeProps(props) {
  const out = {}
  const matte = normalizeBool(props.matteFrame)
  const hairline = normalizeBool(props.hairlineBorder)
  if (matte !== undefined) out.matteFrame = matte
  if (hairline !== undefined) out.hairlineBorder = hairline
  return out
}

// Extract plain text from Tldraw's richText format
function richTextToPlain(rt) {
  if (!rt) return ''
  if (typeof rt === 'string') return rt
  if (rt.type === 'doc' && rt.content) {
    return rt.content
      .map(node => {
        if (node.type === 'paragraph' && node.content) {
          return node.content.map(n => n.text || '').join('')
        }
        return ''
      })
      .join('\n')
  }
  return ''
}

function stripHtmlToPlain(value) {
  return String(value || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// Normalise props from Tldraw shape format to native engine format
// assets — optional map of assetId → asset record (from adapter._assets) for resolving image src
function shadowProp(props) {
  const shadow = normalizeShadowProp(props?.shadow)
  return shadow === undefined ? {} : { shadow }
}

function normalizeTldrawShape(tldrawShape, assets) {
  const { id, type, x = 0, y = 0, props = {}, meta = {} } = tldrawShape

  // Map Tldraw shape types to native types. A builder may move the shape
  // (lines) or remap its type (an invalid raw mindnode becomes a note, and
  // must not resurface as mindnode via meta).
  const build = INCOMING_SHAPES.get(type) || unknownIncomingShape
  const made = {
    type,
    props: {},
    x,
    y,
    w: null,
    h: null,
    typeForMeta: type,
    ...build(props, { tldrawShape, assets, type, x, y, meta }),
  }
  const nativeType = made.type
  const nativeProps = made.props
  addFlowLayout(nativeType, nativeProps, props)

  const w = made.w ?? props.w ?? tldrawShape.w ?? 200
  const h = made.h ?? props.h ?? tldrawShape.h ?? 100

  return {
    id: id || `${nativeType}-${nanoid()}`,
    type: nativeType,
    x: made.x, y: made.y, w, h,
    ...incomingPlacement(tldrawShape),
    props: nativeProps,
    meta: incomingMeta(meta, made),
  }
}

// Flow layout (layout/flowLayout.js): a frame's stack/grid rules and a
// child's place in its parent's flow ride along on any type.
function addFlowLayout(nativeType, nativeProps, props) {
  if (nativeType === 'frame' && props.layout && typeof props.layout === 'object') nativeProps.layout = props.layout
  if (props.layoutItem && typeof props.layoutItem === 'object') nativeProps.layoutItem = props.layoutItem
}

function incomingPlacement(tldrawShape) {
  return {
    rotation: tldrawShape.rotation || 0,
    locked: tldrawShape.isLocked || false,
    // Preserve parentId so frame-contained shapes (e.g. research artifact children) are
    // correctly clipped inside their parent frame by ShapeLayer.
    parentId: tldrawShape.parentId ?? null,
  }
}

function incomingMeta(meta, made) {
  return {
    ...(meta || {}),
    gridAddress: getGridAddress(made.x, made.y),
    originalTldrawType: made.typeForMeta,
    // Preserve zIndexHint so the store z-index logic applies correctly
    zIndexHint: meta?.zIndexHint || (made.type === 'frame' ? 'background' : undefined),
  }
}

// ── Incoming shape builders, one per Tldraw type ──────────────────────────────
// Each takes the shape's props (and the whole shape where it needs more) and
// returns { type, props } plus, for lines, the box the points resolve to.

/** The text of a note or text block: richText, then content, then HTML, then text. */
function incomingText(props) {
  // props.content is the field set by buildShapeFromConfig (Em-created shapes);
  // richText/text are the Tldraw-native fields for user-created shapes.
  return richTextToPlain(props.richText) || props.content || (props.htmlContent ? stripHtmlToPlain(props.htmlContent) : props.text || '')
}

// Aggressive normalize on agent/import ingest so render can stay faithful (A6-332).
function richHtmlProp(props) {
  return props.htmlContent ? { htmlContent: normalizeRichHtml(props.htmlContent) } : {}
}

/** The listed props that are set (truthy), in the order listed. */
function setProps(props, keys) {
  const out = {}
  for (const key of keys) if (props[key]) out[key] = props[key]
  return out
}

/** The listed props that are not null or undefined, in the order listed. */
function givenProps(props, keys) {
  const out = {}
  for (const key of keys) if (props[key] != null) out[key] = props[key]
  return out
}

function sketchProp(props) {
  return props.sketch === true ? { sketch: true } : {}
}

function incomingNote(props) {
  return {
    type: 'note',
    props: {
      content: incomingText(props),
      color: resolveAgentFill(props.color),
      fontSize: props.fontSize || 15,
      // Tldraw notes are sticky-like; keep sticky when variant is absent on
      // this import path. Native UI / Em updates use defaultNoteVariant
      // (card) for missing variant — do not unify those defaults (A6-343).
      variant: props.variant || 'sticky',
      ...richHtmlProp(props),
      ...alignProps('note', props),
      ...shadowProp(props),
    },
  }
}

function incomingTextBlock(props) {
  return {
    type: 'text',
    props: {
      content: incomingText(props),
      color: resolveColor(props.color) || '#2A2929',
      // Support explicit fontSize (from Em-created shapes) or legacy Tldraw scale factor
      fontSize: props.fontSize || (props.scale ? 18 * props.scale : 18),
      // Pass font styling through for Em-created header text blocks
      ...setProps(props, ['fontFamily', 'fontWeight', 'fontStyle', 'lineHeight']),
      ...alignProps('text', props),
      ...givenProps(props, ['letterSpacing']),
      ...setProps(props, ['textTransform']),
      ...(props.fixedHeight === true ? { fixedHeight: true } : {}),
      ...richHtmlProp(props),
    },
  }
}

function incomingGeo(props) {
  const normalized = normalizePrimitiveGeo(props.geo)
  return {
    type: 'primitive',
    props: {
      geo: normalized.geo,
      fill: resolveAgentFill(props.color),
      stroke: resolveColor(props.color) || '#2A2929',
      strokeWidth: 1.5,
      borderRadius: props.borderRadius ?? normalized.borderRadius ?? 0,
      ...(normalized.geo === 'icon' ? { icon: props.icon || 'lightbulb' } : {}),
    },
  }
}

// Resolve src: prefer explicit props.src/dataUrl, then look up via assetId
function incomingImageSrc(props, assets) {
  const direct = props.src || props.dataUrl || ''
  if (direct || !props.assetId || !assets) return direct
  const asset = assets[props.assetId]
  return asset?.props?.src || asset?.props?.dataUrl || ''
}

function incomingImage(props, { assets }) {
  return {
    type: 'image',
    props: {
      src: incomingImageSrc(props, assets),
      alt: props.alt || '',
      fit: props.fit === 'contain' ? 'contain' : 'cover',
      ...imageChromeProps(props),
    },
  }
}

/** One arrow end coordinate: the flat prop, then the end point, then the fallback. */
function arrowCoord(flat, point, axis, fallback) {
  return flat ?? point?.[axis] ?? fallback
}

function arrowBend(bend) {
  if (bend == null) return 0
  return Math.abs(bend) > 3 ? bend / 100 : bend
}

function arrowLabelStyle(props) {
  return {
    ...givenProps(props, ['labelFontSize']),
    ...setProps(props, ['labelFontFamily', 'labelColor', 'labelBackground']),
    ...sketchProp(props),
  }
}

function incomingArrow(props, { tldrawShape }) {
  return {
    type: 'arrow',
    props: {
      startX: arrowCoord(props.startX, props.start, 'x', 0),
      startY: arrowCoord(props.startY, props.start, 'y', 0),
      endX: arrowCoord(props.endX, props.end, 'x', tldrawShape.w || 100),
      endY: arrowCoord(props.endY, props.end, 'y', 0),
      startBinding: normalizeBinding(props.startBinding || props.start),
      endBinding: normalizeBinding(props.endBinding || props.end),
      color: resolveColor(props.color) || '#2A2929',
      strokeWidth: props.strokeWidth ?? 4,
      dash: props.dash || 'solid',
      arrowheadStart: props.arrowheadStart || 'none',
      arrowheadEnd: props.arrowheadEnd || 'arrow',
      routing: props.routing || CONNECTOR_ROUTING_DEFAULT,
      elbowAxis: props.elbowAxis || 'auto',
      bend: arrowBend(props.bend),
      label: props.label || richTextToPlain(props.richText) || '',
      ...arrowLabelStyle(props),
    },
  }
}

function linePoint(p) {
  return { x: p.x ?? 0, y: p.y ?? 0 }
}

function incomingLine(props, { x, y }) {
  const absPoints = Array.isArray(props.points)
    ? props.points.map(linePoint)
    : tldrawLinePointsToAbsolute(props.points, x, y)
  const lineData = pagePointsToLineShape(absPoints, {
    spline: props.spline || 'line',
    color: resolveColor(props.color),
    dash: props.dash || 'solid',
    strokeWidth: props.strokeWidth ?? 4,
  })
  // No drawable line: the shape keeps its type and no props, as before.
  if (!lineData) return { type: 'line', props: {} }
  return { type: 'line', props: lineData.props, x: lineData.x, y: lineData.y, w: lineData.w, h: lineData.h }
}

function documentTitle(props) {
  return props.title != null && String(props.title).trim() !== ''
    ? String(props.title).trim()
    : extractTitle(props.content) ?? null
}

function incomingDocument(props) {
  return {
    type: 'document',
    props: {
      title: documentTitle(props),
      content: props.content || '',
      // Warm paper background from buildResearchArtifact (#FAFAF5)
      ...setProps(props, ['background']),
      ...shadowProp(props),
    },
  }
}

function incomingColoredTextBox(props) {
  return {
    type: 'note',
    props: {
      content: props.text || '',
      color: resolveAgentFill(props.color),
      fontSize: props.fontSize || 15,
    },
  }
}

function primitiveIcon(normalized, props) {
  if (normalized.geo === 'icon') return { icon: props.icon || 'lightbulb' }
  return props.icon ? { icon: props.icon } : {}
}

// A caller laying out a set of tiles (the staging tray) sizes their
// labels together; without this the shape would re-fit each one alone.
// Em often sends shared `fontSize` — map to the primitive label prop (A6-360).
function primitiveLabelSize(props) {
  return (props.labelFontSize ?? props.fontSize) != null
    ? { labelFontSize: props.labelFontSize ?? props.fontSize }
    : {}
}

function primitiveLine(props) {
  return {
    ...(normalizeDash(props.dash) ? { dash: normalizeDash(props.dash) } : {}),
    ...(normalizeOpacity(props.opacity) !== undefined ? { opacity: normalizeOpacity(props.opacity) } : {}),
  }
}

// Styled diagram nodes: label type from the style card, pyramid
// tier taper, and hand-drawn line character.
function styledNodeProps(props) {
  return {
    ...setProps(props, ['labelFontFamily']),
    ...givenProps(props, ['labelFontWeight']),
    ...setProps(props, ['labelColor']),
    ...givenProps(props, ['taper']),
    ...setProps(props, ['labelIcon']),
    ...sketchProp(props),
  }
}

function incomingPrimitive(props) {
  const normalized = normalizePrimitiveGeo(props.geo)
  return {
    type: 'primitive',
    props: {
      geo: normalized.geo,
      fill: resolveAgentFill(props.fill || props.fillHex || props.color),
      stroke: props.stroke || props.strokeHex || resolveColor(props.strokeColor) || 'rgba(0,0,0,0.15)',
      strokeWidth: props.strokeWidth || 1.5,
      borderRadius: props.borderRadius ?? normalized.borderRadius ?? 0,
      ...setProps(props, ['label']),
      ...primitiveLabelSize(props),
      ...primitiveIcon(normalized, props),
      ...primitiveLine(props),
      ...styledNodeProps(props),
    },
  }
}

function incomingPortal(props) {
  return {
    type: 'portal',
    props: {
      label: props.label || props.title || 'Open canvas',
      href: props.href || props.url || '',
      type: props.type || 'url',
    },
  }
}

function incomingFrame(props, { tldrawShape }) {
  return { type: 'frame', props: buildFrameCreateProps(tldrawShape, props) }
}

function incomingComputed(props) {
  return { type: 'computed', props: createDefaultComputedProps(props) }
}

// Real mindnodes carry mindmap graph meta from graph.js / create_map.
// Raw Em create_shape type=mindnode previously fell through to default
// and became a note with content "[mindnode]" + originalTldrawType mindnode
// — A6-232 orphan shells after partial undo.
function incomingMindnode(props, { meta }) {
  if (meta?.mindmap?.mapId) return { type: 'mindnode', props: { ...props } }
  return {
    type: 'note',
    props: {
      content: props.content || props.text || props.label || '',
      color: resolveColor(props.color) || '#D4D0CB',
      variant: props.variant || 'sticky',
    },
    // Do not resurface as type mindnode via originalTldrawType.
    typeForMeta: 'note',
  }
}

// Unknown type — render as a note with the type name
function unknownIncomingShape(props, { type }) {
  return {
    type: 'note',
    props: {
      content: `[${type}]`,
      color: '#D4D0CB',
    },
  }
}

const INCOMING_SHAPES = new Map([
  ['note', incomingNote],
  ['text', incomingTextBlock],
  ['geo', incomingGeo],
  ['image', incomingImage],
  ['arrow', incomingArrow],
  ['line', incomingLine],
  ['document', incomingDocument],
  ['text-document', incomingDocument],
  ['colored-text-box', incomingColoredTextBox],
  ['solid-primitive', incomingPrimitive],
  ['primitive', incomingPrimitive],
  ['portal', incomingPortal],
  ['frame', incomingFrame],
  ['computed', incomingComputed],
  ['mindnode', incomingMindnode],
])

/**
 * A group Em creates: no look of its own, just a box (refit by the store from
 * its members once they join) and an optional label. Kept out of
 * normalizeTldrawShape so that switch does not grow.
 */
function normalizeGroupShape(tldrawShape) {
  const { id, x = 0, y = 0, props = {}, meta = {} } = tldrawShape
  const w = props.w ?? tldrawShape.w ?? 1
  const h = props.h ?? tldrawShape.h ?? 1
  const label = props.label || props.name || ''
  return {
    id: id || `group-${nanoid()}`,
    type: 'group',
    x, y, w, h,
    rotation: 0,
    locked: false,
    parentId: tldrawShape.parentId ?? null,
    props: label ? { label } : {},
    meta: { ...(meta || {}), gridAddress: getGridAddress(x, y), originalTldrawType: 'group' },
  }
}

/** Any incoming shape (Em, import, sync) to the native shape the store holds. */
export function toNativeShape(tldrawShape, assets) {
  if (tldrawShape?.type === 'group') return normalizeGroupShape(tldrawShape)
  return normalizeTldrawShape(tldrawShape, assets)
}

function extractTitle(html) {
  if (!html) return null
  const m = html.match(/<h[12][^>]*>([^<]+)<\/h[12]>/i)
  return m ? m[1].trim() : null
}

/**
 * An arrow Em binds to shapes arrives with placeholder geometry (0,0 → 200,200).
 * Store the box its bound ends resolve to, as the arrow tool does, so files,
 * culling and fit all agree with what is drawn.
 */
export function withAgentArrowBox(native, shapes) {
  if (native?.type !== 'arrow') return native
  const { startBinding, endBinding } = native.props || {}
  const bound = [startBinding, endBinding].some((b) => b?.shapeId && shapes[b.shapeId])
  return bound ? withResolvedArrowBox(native, shapes) : native
}

function mergeLayoutItemPatch(existingItem, rawItem) {
  if (rawItem === null || rawItem === false) return null
  if (!rawItem || typeof rawItem !== 'object') return undefined
  const merged = { ...(existingItem && typeof existingItem === 'object' ? existingItem : {}) }
  for (const [key, value] of Object.entries(rawItem)) {
    if (value === null || value === undefined || (key === 'ignore' && value === false)) delete merged[key]
    else merged[key] = value
  }
  return Object.keys(merged).length ? merged : null
}

function resolveFrameStrokeColor(stroke, fallbackRaw = false) {
  if (typeof stroke !== 'string' || !stroke) return null
  if (stroke === 'none' || stroke === 'transparent') return stroke
  const resolved = resolveEditColor(stroke, AGENT_BUILT_LINE) ?? resolveEditColor(stroke, AGENT_BUILT)
  return resolved ?? (fallbackRaw ? stroke : null)
}

function buildFrameCreateProps(tldrawShape, props) {
  const frameColor = colorPatchForType('frame', props, AGENT_BUILT)
  const nestedAuto = Boolean(tldrawShape.parentId && props.layout && typeof props.layout === 'object')
  const frameStroke = resolveFrameStrokeColor(props.stroke, true)
  const out = {
    label: props.name || props.label || '',
    colorTint: props.colorTint || 'rgba(0,0,0,0)',
  }
  if (frameColor.background !== undefined) {
    out.background = frameColor.background === 'none' ? 'transparent' : frameColor.background
  } else if (nestedAuto) {
    out.background = 'transparent'
  }
  const stroke = frameStroke || frameColor.stroke
  if (stroke) out.stroke = stroke
  const strokeWidth = props.strokeWidth ?? frameColor.strokeWidth
  if (strokeWidth != null) out.strokeWidth = strokeWidth
  if (props.borderRadius != null) out.borderRadius = props.borderRadius
  return out
}

function applyFrameLayoutPatch(props, nativeProps) {
  if (Object.prototype.hasOwnProperty.call(props, 'layout')) {
    if (props.layout === null || props.layout === false) nativeProps.layout = null
    else if (props.layout && typeof props.layout === 'object') nativeProps.layout = normalizeLayout(props.layout)
  }
  if (props.stroke !== undefined) {
    const stroke = resolveFrameStrokeColor(props.stroke, false)
    if (stroke) nativeProps.stroke = stroke
  }
  if (nativeProps.background === 'none') nativeProps.background = 'transparent'
}

function applyLayoutUpdateProps(existing, props, nativeProps) {
  if (existing.type === 'frame') applyFrameLayoutPatch(props, nativeProps)
  if (Object.prototype.hasOwnProperty.call(props, 'layoutItem')) {
    const merged = mergeLayoutItemPatch(existing.props?.layoutItem, props.layoutItem)
    if (merged !== undefined) nativeProps.layoutItem = merged
  }
}

/** Adds what an update's props change to `patch`, by the existing shape's type. */
export function applyPropsUpdate(existing, props, patch) {
  if (existing.type === 'arrow' || existing.type === 'line') {
    patch.props = lineUpdateProps(existing, props)
    return
  }
  if (existing.type === 'computed') {
    const computed = computedUpdateProps(existing, props)
    if (computed) patch.props = computed
    return
  }
  if (props?.w !== undefined) patch.w = props.w
  if (props?.h !== undefined) patch.h = props.h
  const nativeProps = nativeUpdateProps(existing, props, patch)
  if (Object.keys(nativeProps).length) patch.props = nativeProps
}

function lineUpdateProps(existing, props) {
  const next = { ...existing.props, ...props }
  if (props.color !== undefined) {
    // A colour A6 cannot draw keeps the old one; the receipt reports it.
    const color = resolveEditColor(props.color, AGENT_BUILT_LINE)
    if (color === undefined) next.color = existing.props?.color
    else next.color = color
  }
  return next
}

function computedUpdateProps(existing, props) {
  const computedProps = pickComputedProps(props)
  if (!Object.keys(computedProps).length) return undefined
  if (
    computedProps.source !== undefined
    && computedProps.source !== createDefaultComputedProps(existing.props).source
  ) {
    // Revisions and render receipts are contract-owned. A generic
    // update may change source plus renderer identity, but cannot make
    // new source look rendered by supplying matching revision fields.
    const sourceBase = createDefaultComputedProps({
      ...existing.props,
      ...(computedProps.renderer !== undefined ? { renderer: computedProps.renderer } : {}),
      ...(computedProps.rendererVersion !== undefined ? { rendererVersion: computedProps.rendererVersion } : {}),
      ...(computedProps.outputKind !== undefined ? { outputKind: computedProps.outputKind } : {}),
    })
    return applyComputedSourceEdit(sourceBase, { source: computedProps.source })
  }
  return createDefaultComputedProps({ ...existing.props, ...computedProps })
}

/**
 * The native props an update sets on a shape that is not a line or a
 * computed shape. The order of the steps is the order of the keys in the
 * result. Image matte and rotation also write to `patch`.
 */
function nativeUpdateProps(existing, props, patch) {
  const nativeProps = {}
  addContentUpdate(props, nativeProps)
  addFontUpdate(existing, props, nativeProps)
  // Colour: every colour word lands on the prop this type paints from.
  Object.assign(nativeProps, colorPatchForType(existing.type, props, AGENT_BUILT))
  addStrokeAndGeoUpdate(existing, props, nativeProps)
  addLabelUpdate(existing, props, nativeProps)
  addStyleUpdate(existing, props, nativeProps)
  if (existing.type === 'primitive') addPrimitiveOutlineUpdate(props, nativeProps)
  if (existing.type === 'image') addImageChromeUpdate(existing, props, nativeProps, patch)
  // Rotation lives on the shape, not in its props, for every type the
  // board draws turned (ShapeLayer); a style edit sends it in props.
  if (props.rotation !== undefined && existing.type !== 'arrow' && existing.type !== 'line') {
    const rotation = normalizeRotation(props.rotation)
    if (rotation !== undefined) patch.rotation = rotation
  }
  if (props.src !== undefined) nativeProps.src = props.src
  if (props.alt !== undefined) nativeProps.alt = props.alt
  applyLayoutUpdateProps(existing, props, nativeProps)
  return nativeProps
}

function addContentUpdate(props, nativeProps) {
  if (props.richText !== undefined) nativeProps.content = richTextToPlain(props.richText)
  else if (props.text !== undefined) nativeProps.content = props.text
  else if (props.content !== undefined) nativeProps.content = props.content
  if (props.htmlContent !== undefined) nativeProps.htmlContent = props.htmlContent
}

function addFontUpdate(existing, props, nativeProps) {
  const fontFamily = props.fontFamily ?? props.font
  const fontSize = props.fontSize ?? props.size
  if (fontFamily !== undefined) nativeProps.fontFamily = fontFamily
  if (fontSize !== undefined) {
    if (existing.type === 'primitive') {
      // Shared Em fontSize key → primitive label size (A6-360).
      if (props.labelFontSize === undefined) nativeProps.labelFontSize = fontSize
    } else {
      nativeProps.fontSize = fontSize
    }
  }
  for (const key of ['fontWeight', 'fontStyle', 'textAlign', 'lineHeight', 'letterSpacing', 'textTransform']) {
    if (props[key] !== undefined) nativeProps[key] = props[key]
  }
}

function addStrokeAndGeoUpdate(existing, props, nativeProps) {
  // Solid-primitive / geo properties
  if (props.strokeHex !== undefined) nativeProps.stroke = props.strokeHex
  if (props.strokeWidth !== undefined) nativeProps.strokeWidth = props.strokeWidth
  if (props.strokeColor !== undefined) nativeProps.strokeColor = props.strokeColor
  if (props.borderRadius !== undefined) nativeProps.borderRadius = props.borderRadius
  if (props.geo !== undefined && existing.type === 'primitive') {
    const normalized = normalizePrimitiveGeo(props.geo)
    nativeProps.geo = normalized.geo
    if (props.borderRadius === undefined && normalized.borderRadius != null) {
      nativeProps.borderRadius = normalized.borderRadius
    }
    if (normalized.geo === 'icon' && props.icon === undefined) nativeProps.icon = 'lightbulb'
  }
}

function addLabelUpdate(existing, props, nativeProps) {
  if (props.label !== undefined) nativeProps.label = props.label
  if (props.labelFontSize !== undefined) nativeProps.labelFontSize = props.labelFontSize
  if (existing.type !== 'primitive') return
  if (props.labelFontWeight !== undefined) nativeProps.labelFontWeight = props.labelFontWeight
  if (props.labelColor !== undefined) {
    const labelColor = resolveEditColor(props.labelColor, AGENT_BUILT_LINE)
    if (labelColor !== undefined) nativeProps.labelColor = labelColor
  } else if (nativeProps.fill !== undefined) {
    const followed = labelColorAfterFill(existing, nativeProps.fill, props)
    if (followed !== undefined) nativeProps.labelColor = followed
  }
}

function addStyleUpdate(existing, props, nativeProps) {
  if (props.variant !== undefined) nativeProps.variant = props.variant
  if (props.shadow !== undefined && isShadowableShapeType(existing.type)) {
    const shadow = normalizeShadowProp(props.shadow)
    if (shadow !== undefined) nativeProps.shadow = shadow
  }
  if (props.textAlign !== undefined && (existing.type === 'note' || existing.type === 'text')) {
    const textAlign = normalizeTextAlign(props.textAlign)
    if (textAlign) nativeProps.textAlign = textAlign
    else delete nativeProps.textAlign
  }
  if (props.verticalAlign !== undefined && existing.type === 'note') {
    const verticalAlign = normalizeVerticalAlign(props.verticalAlign)
    if (verticalAlign) nativeProps.verticalAlign = verticalAlign
  }
  if (isDocumentType(existing.type)) {
    if (props.title !== undefined) nativeProps.title = String(props.title)
  }
}

function addPrimitiveOutlineUpdate(props, nativeProps) {
  if (props.stroke !== undefined) {
    // An outline takes the line colours, then the soft set ("pink" has
    // no line colour). A word A6 cannot read leaves the outline as it
    // was, so the edit is reported as not applied instead of turning
    // the outline near-black.
    const stroke = props.stroke === 'none'
      ? 'none'
      : resolveEditColor(props.stroke, AGENT_BUILT_LINE) ?? resolveEditColor(props.stroke, AGENT_BUILT)
    if (stroke) nativeProps.stroke = stroke
  }
  if (props.dash !== undefined) {
    const dash = normalizeDash(props.dash)
    if (dash) nativeProps.dash = dash
  }
  if (props.opacity !== undefined) {
    const opacity = normalizeOpacity(props.opacity)
    if (opacity !== undefined) nativeProps.opacity = opacity
  }
}

function addImageChromeUpdate(existing, props, nativeProps, patch) {
  const chrome = imageChromeProps(props)
  Object.assign(nativeProps, chrome)
  if (chrome.matteFrame !== undefined && chrome.matteFrame !== !!existing.props?.matteFrame
    && props.w === undefined && props.h === undefined && props.width === undefined && props.height === undefined) {
    const dw = MATTE_PADDING.sides * 2
    const dh = MATTE_PADDING.top + MATTE_PADDING.bottom
    const sign = chrome.matteFrame ? 1 : -1
    patch.w = Math.max(1, (existing.w || 0) + sign * dw)
    patch.h = Math.max(1, (existing.h || 0) + sign * dh)
  }
}
