/**
 * Shape creation builders and refusal guards.
 *
 * Board core: no store and no page. The caller passes in how a note is fitted
 * to its text (`fitNote`): measured in the window
 * (services/canvas-actions/createShape.js), estimated without one.
 */
import { EM_CREATE_NOTE_VARIANT } from '../utils/stickyRichness.js'
import {
  normalizeBool,
  normalizeOpacity,
  normalizeRotation,
  normalizeTextAlign,
  normalizeVerticalAlign,
} from '../utils/shapeLook.js'
import { normalizePrimitiveGeo } from '../utils/primitiveGeo.js'
import { imageSrcProblem, missingGroupReason } from '../utils/imageSrcProblem.js'
import { AGENT_BUILT, colorPatchForType, isFillColorType } from '../utils/shapeColor.js'
import {
  createDefaultComputedMeta,
  createDefaultComputedProps,
} from '../computed/computedObject.js'
import { assignShadow, copyPresentKeys, copyTruthyKeys, textContentPropsFromConfig } from './richTextContent.js'

/** A6-232 — raw mindnode must use mind_map / create_map (atomic withHistory). */
export const MINDNODE_GENERIC_CREATE_ERROR =
  'Do not create type "mindnode" via generic create/create_shape. Use mind_map actions (create_map, create_nodes, rename_node) so undo is atomic.'

export function isRawMindnodeCreateType(type) {
  return String(type || '').toLowerCase() === 'mindnode'
}

export function imageCreateRefusal(editor, type, config) {
  if (String(type || '').toLowerCase() !== 'image') return null
  const problem = imageSrcProblem(config?.src || config?.props?.src || '')
  // A small png, jpeg, webp, or gif data URL paints on the board. create_shape
  // stores one as a vault file when it has the vault. The batch path (styled
  // spots, a pasted picture) must still render. Wrong types and files over
  // 1.5 MB still stop, with a reason.
  if (problem && problem.code !== 'data-url') return problem.message
  const parentId = config?.parentId
  if (parentId && !editor?.getShape?.(parentId)) return missingGroupReason(parentId)
  return null
}

/** Why a line cannot be made, or null. */
function lineCreateRefusal(type, config) {
  if (type !== 'line') return null
  return Array.isArray(config.points) && config.points.length >= 2 ? null : 'A line needs at least 2 points.'
}

/** Why the board's create cannot make this item, or null. */
export function createRefusal(editor, type, config) {
  return imageCreateRefusal(editor, type, config) || lineCreateRefusal(type, config)
}

function applyNoteTypographyDefaults(shape, config, noteVariant) {
  if (config.fontSize != null) {
    const parsed = Number.parseFloat(String(config.fontSize).replace(/pt$/i, ''))
    if (Number.isFinite(parsed)) shape.props.fontSize = Math.round(parsed)
  }
  // Sticky design defaults — adapter used to fall back to 15px and made
  // Em stickies look unlike human 36px Post-its.
  if (noteVariant === 'sticky') {
    if (shape.props.fontSize == null) shape.props.fontSize = 36
    if (shape.props.fontFamily == null) shape.props.fontFamily = 'serif'
    if (shape.props.textAlign == null) shape.props.textAlign = 'center'
  } else if (shape.props.fontSize == null) {
    shape.props.fontSize = 14
  }
}

function hasExplicitCreateSize(config) {
  return config.w != null || config.h != null
    || config.size?.w != null || config.size?.h != null
    || config.width != null || config.height != null
}

function applyNoteCreateFit(shape, config, fitNote) {
  // Grow box / shrink font so Em text is readable (see noteContentFit.js).
  // Grids / locked layouts can opt out with meta.fitPolicy: 'fixed'.
  const fitted = fitNote(shape, {
    fitPolicy: config.fitPolicy ?? config.meta?.fitPolicy,
    lockSize: config.lockSize ?? config.meta?.lockSize,
    explicitSize: hasExplicitCreateSize(config),
  })
  if (!fitted) return
  shape.w = fitted.w
  shape.h = fitted.h
  Object.assign(shape.props, fitted.props)
  shape.meta = {
    ...(shape.meta || {}),
    contentFit: fitted.record,
  }
}

function applyNoteCreateProps(shape, config, fitNote) {
  // Create-only default: new Em notes are stickies unless the model asks
  // for card. Do not use defaultNoteVariant here — that is the update/UI path.
  const noteVariant = config.variant ?? EM_CREATE_NOTE_VARIANT
  Object.assign(shape.props, textContentPropsFromConfig({ ...config, variant: noteVariant }))
  if (config.color) shape.props.color = config.color
  shape.props.variant = noteVariant
  assignShadow(shape.props, config.shadow)
  const textAlign = normalizeTextAlign(config.textAlign)
  if (textAlign) shape.props.textAlign = textAlign
  const verticalAlign = normalizeVerticalAlign(config.verticalAlign)
  if (verticalAlign) shape.props.verticalAlign = verticalAlign
  applyNoteTypographyDefaults(shape, config, noteVariant)
  applyNoteCreateFit(shape, config, fitNote)
}

const TEXT_CREATE_TRUTHY_KEYS = [
  'fontSize', 'fontFamily', 'fontWeight', 'fontStyle',
  'lineHeight', 'textAlign', 'textTransform', 'color',
]

function applyTextCreateProps(shape, config) {
  // Text shapes are always the rich tier (headings/lists allowed).
  Object.assign(shape.props, textContentPropsFromConfig({ ...config, variant: 'card' }))
  copyTruthyKeys(shape.props, config, TEXT_CREATE_TRUTHY_KEYS)
  if (config.letterSpacing != null) shape.props.letterSpacing = config.letterSpacing
  if (config.fixedHeight === true) shape.props.fixedHeight = true
}

function applyDocumentCreateProps(shape, config) {
  // TLDraw registers this as `text-document`; native adapter maps it to engine `document`.
  shape.type = 'text-document'
  shape.props.title = config.title || ''
  shape.props.content = config.content || ''
  if (config.background) shape.props.background = config.background
  assignShadow(shape.props, config.shadow)
}

function applyPrimitiveGeometry(shape, config) {
  const rawGeo = config.geo || config.shapeType || config.shape || 'rectangle'
  const normalized = normalizePrimitiveGeo(rawGeo)
  shape.props.geo = normalized.geo
  if (config.borderRadius != null) shape.props.borderRadius = config.borderRadius
  else if (normalized.borderRadius != null) shape.props.borderRadius = normalized.borderRadius
  if (config.icon) shape.props.icon = config.icon
  if (shape.props.geo === 'icon' && !shape.props.icon) shape.props.icon = 'lightbulb'
}

function applyPrimitiveAppearance(shape, config) {
  copyTruthyKeys(shape.props, config, ['fill', 'stroke', 'dash'])
  if (config.color && !config.fill) shape.props.fill = config.color
  copyPresentKeys(shape.props, config, ['strokeWidth', 'taper'])
  if (config.opacity != null) {
    const opacity = normalizeOpacity(config.opacity)
    if (opacity !== undefined) shape.props.opacity = opacity
  }
  if (config.sketch === true) shape.props.sketch = true
}

function applyPrimitiveLabel(shape, config) {
  if (config.labelFontSize != null) shape.props.labelFontSize = config.labelFontSize
  else if (config.fontSize != null) shape.props.labelFontSize = config.fontSize
  if (config.label) shape.props.label = config.label
  else if (config.text) shape.props.label = config.text
  // Styled diagram nodes carry their label type and hand-drawn line.
  copyTruthyKeys(shape.props, config, ['labelFontFamily', 'labelColor'])
  if (config.labelFontWeight != null) shape.props.labelFontWeight = config.labelFontWeight
  if (config.labelIcon) shape.props.labelIcon = String(config.labelIcon)
}

function applyPrimitiveCreateProps(shape, config) {
  applyPrimitiveGeometry(shape, config)
  applyPrimitiveAppearance(shape, config)
  applyPrimitiveLabel(shape, config)
}

function applyImageCreateProps(shape, config) {
  shape.props.src = config.src || ''
  if (config.alt) shape.props.alt = String(config.alt)
  if (config.fit === 'contain' || config.fit === 'cover') shape.props.fit = config.fit
  const matte = normalizeBool(config.matteFrame)
  const hairline = normalizeBool(config.hairlineBorder)
  if (matte !== undefined) shape.props.matteFrame = matte
  if (hairline !== undefined) shape.props.hairlineBorder = hairline
  // The line under a matte (a reference hunt's why line) stays put when a
  // vision summary lands later.
  if (config.matteCaption) shape.props.matteCaption = String(config.matteCaption).slice(0, 200)
  const rotation = normalizeRotation(config.rotation)
  if (rotation !== undefined) shape.rotation = rotation
}

const ARROW_CREATE_STYLE_KEYS = [
  'color', 'strokeWidth', 'dash', 'arrowheadStart', 'arrowheadEnd',
  'routing', 'elbowAxis', 'bend', 'labelFontSize', 'labelFontFamily',
  'labelColor', 'labelBackground',
]

function applyArrowCreateProps(shape, config) {
  // ?? not ||: an end at 0 (an arrow drawn right to left or upward) stays at 0.
  shape.props.startX = config.startX ?? config.from_x ?? 0
  shape.props.startY = config.startY ?? config.from_y ?? 0
  shape.props.endX = config.endX ?? config.to_x ?? 200
  shape.props.endY = config.endY ?? config.to_y ?? 200
  if (config.label) shape.props.label = config.label
  // Batch connectors (styled diagrams, recipes) bind to shapes created
  // earlier in the same batch and carry their own line style.
  if (config.startBinding?.shapeId) shape.props.startBinding = config.startBinding
  if (config.endBinding?.shapeId) shape.props.endBinding = config.endBinding
  copyPresentKeys(shape.props, config, ARROW_CREATE_STYLE_KEYS)
  if (config.sketch === true) shape.props.sketch = true
}

/** A line on the board's ordinary create: page points, the line starting at the first (Em trim, step 2). */
function applyLineCreateProps(shape, config) {
  const points = (config.points || []).map(pt => ({ x: pt.x ?? 0, y: pt.y ?? 0 }))
  if (points.length) {
    shape.x = config.x ?? points[0].x
    shape.y = config.y ?? points[0].y
  }
  shape.props.points = points
  shape.props.spline = config.spline || 'line'
  shape.props.color = config.color || 'black'
  shape.props.dash = config.dash || 'solid'
}

function applyFrameCreateProps(shape, config) {
  // Explicit empty string hides the frame label; nested frames default to no label.
  if (config.label !== undefined) shape.props.label = String(config.label)
  else shape.props.label = config.parentId ? '' : 'Frame'
  const fill = config.background ?? config.fill ?? config.color
  if (fill !== undefined && fill !== '') shape.props.background = fill
  else if (config.parentId && config.layout) shape.props.background = 'transparent'
  if (config.layout && typeof config.layout === 'object') shape.props.layout = config.layout
  // A layout box's border and corners (composeLayout, A6-587).
  if (typeof config.stroke === 'string' && config.stroke) shape.props.stroke = config.stroke
  copyPresentKeys(shape.props, config, ['strokeWidth', 'borderRadius'])
}

function applyGroupCreateProps(shape, config) {
  if (typeof config.label === 'string' && config.label.trim()) shape.props.label = config.label.trim()
}

function applyPortalCreateProps(shape, config) {
  shape.props.label = config.label || 'Portal'
  shape.props.href = config.href || ''
}

function applyComputedCreateProps(shape, config) {
  shape.props = createDefaultComputedProps(config)
  shape.meta = createDefaultComputedMeta({
    ...(shape.meta || {}),
    computed: {
      ...(shape.meta?.computed || {}),
      createdBy: 'muse',
    },
  })
}

const SHAPE_CREATE_BUILDERS = Object.freeze({
  note: applyNoteCreateProps,
  text: applyTextCreateProps,
  document: applyDocumentCreateProps,
  primitive: applyPrimitiveCreateProps,
  image: applyImageCreateProps,
  arrow: applyArrowCreateProps,
  line: applyLineCreateProps,
  frame: applyFrameCreateProps,
  group: applyGroupCreateProps,
  portal: applyPortalCreateProps,
  computed: applyComputedCreateProps,
})

function initBaseShape(type, config) {
  // Allow callers (e.g. buildResearchArtifact) to supply an explicit stable ID
  // so that parent–child relationships (frame → children via parentId) are wired
  // up before the shapes are batched into the canvas store.
  const id = config.id || `${type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const shape = {
    id,
    type,
    x: config.x ?? 100,
    y: config.y ?? 100,
    props: {},
  }
  if (config.w) shape.w = config.w
  if (config.h) shape.h = config.h
  if (config.meta && typeof config.meta === 'object') shape.meta = config.meta
  // Preserve parentId for frame containment (Phase 2 artifact frames)
  if (config.parentId) shape.parentId = config.parentId
  // A child's place in a layout frame's flow (canvas-engine/layout/flowLayout.js).
  if (config.layoutItem && typeof config.layoutItem === 'object') shape.props.layoutItem = config.layoutItem
  return shape
}

/**
 * Build a shape object from a create config. `fitNote(shape, options)` fits a
 * new note's box to its text.
 */
export function buildShapeFromConfig(type, config, fitNote) {
  const shape = initBaseShape(type, config)
  const applyTypeProps = Object.hasOwn(SHAPE_CREATE_BUILDERS, type) ? SHAPE_CREATE_BUILDERS[type] : null
  if (applyTypeProps) applyTypeProps(shape, config, fitNote)

  // A6-587: a new fill takes the same colour words as an edit, from the soft
  // set agent-built work uses ("blue" on a new box is the blue a later
  // "make it blue" gives). A hex is kept as given.
  if (isFillColorType(type)) Object.assign(shape.props, colorPatchForType(type, config, AGENT_BUILT))

  return shape
}
