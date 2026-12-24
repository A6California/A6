/**
 * Shape update config builders, look receipts, and the update step.
 *
 * Board core: no store and no page. The caller passes in how a note is fitted
 * to its text, how the update is written and who is told about refused words
 * (`effects`). The board engine (boardEngine.js) runs this step.
 */
import { normalizeConnectorRouting } from '../utils/connectorRouting.js'
import { resolveNoteVariantForRichness } from '../utils/stickyRichness.js'
import {
  normalizeBool,
  normalizeRotation,
  normalizeTextAlign,
  normalizeVerticalAlign,
} from '../utils/shapeLook.js'
import { AGENT_BUILT, colorPatchForType } from '../utils/shapeColor.js'
import { LOOK, hasLook, sortLookWords } from '../shapes/shapeLook.js'
import {
  applyComputedSourceEdit,
  createDefaultComputedMeta,
} from '../computed/computedObject.js'
import {
  assignShadow,
  copyPresentKeys,
  emptyUpdateRefusal,
  keepRichBlocks,
  textContentPropsFromConfig,
} from './richTextContent.js'

const COLOUR_WORDS = new Set(['fill', 'color', 'background'])

/**
 * A6-585 phase 2: the update and batch paths speak the same look words as
 * the style path. Each word lands on the prop this type draws (shapeLook.js);
 * the type's own branch above wins where it already wrote a prop.
 */
function lookPropsFromConfig(type, config = {}, already = {}) {
  if (!hasLook(type)) return {}
  const { params } = sortLookWords(type, config)
  const out = {}
  const colour = colorPatchForType(type, params, AGENT_BUILT)
  Object.assign(out, colour)
  for (const [word, prop] of Object.entries(LOOK[type])) {
    if (COLOUR_WORDS.has(word) || prop in colour) continue
    if (params[prop] !== undefined && already[prop] === undefined && out[prop] === undefined) out[prop] = params[prop]
  }
  return out
}

/** Look words in an update the type does not draw, as receipt rows. */
function lookRefusalsForUpdate(id, type, config = {}) {
  if (!hasLook(type)) return []
  return sortLookWords(type, config).refused.map(item => ({ id, ...item }))
}

/** Receipt fields for an update: words refused, and never "done" if any were. */
export function updateReceipt(id, type, config, recordIgnored) {
  const refused = lookRefusalsForUpdate(id, type, config)
  if (!refused.length) return {}
  recordIgnored(refused, () => type)
  const summary = refused.map(item => `${item.word} on ${id}: ${item.reason}`).join(' ')
  return { ignored: refused, looks: refused, confirmed: false, partial: true, error: `Not applied. ${summary}` }
}

/** Where the shape sits, how big it is and what holds it. */
function setPlacementUpdates(updates, config) {
  copyPresentKeys(updates, config, ['x', 'y', 'w', 'h'])
  if (Object.prototype.hasOwnProperty.call(config, 'parentId')) {
    updates.parentId = config.parentId ?? null
  }
}

/** True when the config carries new text for a note or text shape. */
function hasTextRewrite(config) {
  return config.content != null || config.text != null || config.htmlContent != null
}

/** The content props for rewritten text, at the richness the shape's variant allows. */
function rewrittenTextProps(type, config, existingShape) {
  // Prefer explicit variant on the update, then the live shape's UI default
  // (missing → card). Never fall back to Em-create sticky here — that
  // strips headings/lists from legacy card notes (A6-343).
  const variantForRichness = type === 'text'
    ? 'card'
    : resolveNoteVariantForRichness({
        explicitVariant: config.variant,
        existingProps: existingShape?.props,
      })
  return textContentPropsFromConfig({ ...keepRichBlocks(config, existingShape?.props, variantForRichness), variant: variantForRichness })
}

const TEXT_STYLE_KEYS = [
  'fontSize', 'fontFamily', 'fontWeight', 'fontStyle', 'lineHeight',
  'textAlign', 'letterSpacing', 'textTransform', 'color',
]

/** The parts only a note has: its shadow and where its text sits top to bottom. */
function setNoteOnlyProps(props, config) {
  if (config.shadow !== undefined) assignShadow(props, config.shadow)
  if (config.verticalAlign != null) {
    const verticalAlign = normalizeVerticalAlign(config.verticalAlign)
    if (verticalAlign) props.verticalAlign = verticalAlign
  }
}

/** Text, type style and variant for a text shape or a note. */
function setTextProps(props, type, config, existingShape) {
  if (hasTextRewrite(config)) Object.assign(props, rewrittenTextProps(type, config, existingShape))
  copyPresentKeys(props, config, TEXT_STYLE_KEYS)
  if (config.fixedHeight != null) props.fixedHeight = config.fixedHeight === true
  if (config.variant != null) props.variant = config.variant
  if (type === 'note') setNoteOnlyProps(props, config)
  if (config.textAlign != null) {
    const textAlign = normalizeTextAlign(config.textAlign)
    if (textAlign) props.textAlign = textAlign
  }
}

/** True when the config asks for a width or height in any of the spellings it accepts. */
function hasExplicitNoteSize(config) {
  return config.w != null || config.h != null
    || config.width != null || config.height != null
    || config.size?.w != null || config.size?.h != null
}

/** One side of the note to fit: the asked size if any was given, else the live one. */
function noteFitSide(sizeExplicit, config, existingShape, short, long) {
  return sizeExplicit
    ? (config[short] ?? config[long] ?? config.size?.[short] ?? existingShape?.[short])
    : existingShape?.[short]
}

/** The note as it would be after this update, for the fit to measure. */
function noteFitDraft(props, config, existingShape, sizeExplicit) {
  const mergedProps = {
    ...(existingShape?.props || {}),
    ...props,
  }
  return {
    w: noteFitSide(sizeExplicit, config, existingShape, 'w', 'width'),
    h: noteFitSide(sizeExplicit, config, existingShape, 'h', 'height'),
    props: mergedProps,
    meta: { ...(existingShape?.meta || {}), ...(config.meta || {}) },
  }
}

/** How the fit may behave: from the config, then its meta, then the live shape. */
function noteFitOptions(config, existingShape, sizeExplicit) {
  return {
    fitPolicy: config.fitPolicy ?? config.meta?.fitPolicy ?? existingShape?.meta?.fitPolicy,
    lockSize: config.lockSize ?? config.meta?.lockSize ?? existingShape?.meta?.lockSize,
    explicitSize: sizeExplicit,
  }
}

/** Write the fitted box, font size and fit record onto the update. */
function writeNoteFit(updates, props, fitted, existingShape) {
  // Fit never shrinks below the requested floor — always take the fitted box
  // so a stale 150×150 (or an enlarge that still overflows) can grow.
  updates.w = fitted.w
  updates.h = fitted.h
  props.fontSize = props.fontSize ?? fitted.props.fontSize
  updates.meta = {
    ...(updates.meta || existingShape?.meta || {}),
    contentFit: fitted.record,
  }
}

/**
 * When Em rewrites note text without an intentional size, re-fit the box
 * so longer copy doesn't stay trapped in a 150×150 sticky (A6-321).
 */
function refitNoteToRewrittenText(updates, props, config, existingShape, fitNote) {
  const sizeExplicit = hasExplicitNoteSize(config)
  const draft = noteFitDraft(props, config, existingShape, sizeExplicit)
  const fitted = fitNote(draft, noteFitOptions(config, existingShape, sizeExplicit))
  if (fitted) writeNoteFit(updates, props, fitted, existingShape)
}

const PRIMITIVE_KEYS = ['label', 'geo', 'fill', 'stroke', 'strokeWidth', 'borderRadius', 'opacity', 'dash']

/** Label, geometry and drawing style for a primitive. */
function setPrimitiveProps(props, config) {
  copyPresentKeys(props, config, PRIMITIVE_KEYS)
  if (config.labelFontSize != null) props.labelFontSize = config.labelFontSize
  else if (config.fontSize != null) props.labelFontSize = config.fontSize
  if (config.icon != null) props.icon = config.icon
}

/** Title, body, background and shadow for a document. */
function setDocumentProps(props, config) {
  copyPresentKeys(props, config, ['title', 'content'])
  // A rewrite clears an older rich copy: the document shows htmlContent first.
  if (config.htmlContent === '') props.htmlContent = ''
  if (config.background != null) props.background = config.background
  if (config.shadow !== undefined) assignShadow(props, config.shadow)
}

/** Source, alt text, fit, frame options and rotation for an image. */
function setImageProps(updates, props, config) {
  if (config.src != null) props.src = config.src
  if (config.alt != null) props.alt = String(config.alt)
  if (config.fit === 'contain' || config.fit === 'cover') props.fit = config.fit
  const matte = normalizeBool(config.matteFrame)
  const hairline = normalizeBool(config.hairlineBorder)
  if (matte !== undefined) props.matteFrame = matte
  if (hairline !== undefined) props.hairlineBorder = hairline
  const rotation = normalizeRotation(config.rotation)
  if (rotation !== undefined) updates.rotation = rotation
}

/** A new source for a computed object, with a record of who edited it and when. */
function setComputedSourceUpdates(updates, config, existingShape) {
  updates.props = applyComputedSourceEdit(existingShape?.props, { source: config.source })
  updates.meta = createDefaultComputedMeta({
    ...(existingShape?.meta || {}),
    computed: {
      ...(existingShape?.meta?.computed || {}),
      lastSourceEditBy: 'muse',
      lastSourceEditedAt: new Date().toISOString(),
    },
  })
}

/** Label, background, border and auto-layout for a frame. */
function setFrameProps(props, config) {
  if (config.label != null) props.label = String(config.label)
  if (config.background != null && config.background !== '') props.background = config.background
  if (typeof config.stroke === 'string' && config.stroke) props.stroke = config.stroke
  if (config.strokeWidth != null) props.strokeWidth = config.strokeWidth
  if (config.borderRadius != null) props.borderRadius = config.borderRadius
  if (Object.prototype.hasOwnProperty.call(config, 'layout')) props.layout = config.layout
}

/** An arrow's line on update: how it runs, its ends, its label (change_board). */
function setArrowProps(props, config, existingShape) {
  if (config.routing != null || config.bend != null) {
    const route = normalizeConnectorRouting({
      routing: config.routing ?? existingShape?.props?.routing,
      bend: config.bend ?? existingShape?.props?.bend,
    })
    props.routing = route.routing
    props.bend = route.bend
  }
  copyPresentKeys(props, config, ['elbowAxis', 'arrowheadStart', 'arrowheadEnd', 'startBinding', 'endBinding'])
  if (config.label != null) props.label = String(config.label)
}

/** Fill in the parts each shape type owns, in the order the types are listed. */
function setPropsForType(updates, props, type, config, existingShape, fitNote) {
  if (type === 'text' || type === 'note') setTextProps(props, type, config, existingShape)
  if (type === 'note' && hasTextRewrite(config)) refitNoteToRewrittenText(updates, props, config, existingShape, fitNote)
  if (type === 'primitive') setPrimitiveProps(props, config)
  if (type === 'document' || type === 'text-document') setDocumentProps(props, config)
  if (type === 'image') setImageProps(updates, props, config)
  if (type === 'computed' && Object.prototype.hasOwnProperty.call(config, 'source')) {
    setComputedSourceUpdates(updates, config, existingShape)
  }
  if (type === 'frame') setFrameProps(props, config)
  if (type === 'arrow') setArrowProps(props, config, existingShape)
}

function mergeMetaUpdates(existingMeta, updatesMeta, configMeta) {
  const merged = {
    ...(existingMeta || {}),
    ...(updatesMeta || {}),
    ...configMeta,
  }
  if (updatesMeta?.computed) {
    merged.computed = {
      ...(configMeta.computed && typeof configMeta.computed === 'object' ? configMeta.computed : {}),
      ...updatesMeta.computed,
    }
  }
  if (updatesMeta?.contentFit) {
    merged.contentFit = updatesMeta.contentFit
  }
  return merged
}

/** `fitNote(draft, options)` fits a note's box to its text: measured in the window, estimated without one. */
export function shapeUpdatesFromConfig(type, config, existingShape, fitNote) {
  const updates = {}
  setPlacementUpdates(updates, config)

  const props = {}
  setPropsForType(updates, props, type, config, existingShape, fitNote)
  if (Object.prototype.hasOwnProperty.call(config, 'layoutItem')) props.layoutItem = config.layoutItem
  Object.assign(props, lookPropsFromConfig(type, config, props))

  if (Object.keys(props).length) updates.props = { ...(updates.props || {}), ...props }
  if (config.meta && typeof config.meta === 'object') {
    updates.meta = mergeMetaUpdates(existingShape?.meta, updates.meta, config.meta)
  }
  return updates
}

/** What an update acts on: the id, the config, the shape on the board and its type, or why it is refused. */
export function readUpdate(editor, params) {
  const id = params.id || params.config?.id
  const config = params.config || params
  const existing = id ? editor.getShape?.(id) : undefined
  // The board knows the type; a caller's guess drops type-specific words (A6-585).
  const type = existing?.type || params.type || params.config?.type || config.type || 'note'
  return { id, config, existing, type, refusal: id ? emptyUpdateRefusal(existing, config) : null }
}

/**
 * The batch's update step. `effects`: `fitNote` (see shapeUpdatesFromConfig),
 * `write(editor, id, updates)` stores the update and brings along what sits
 * inside a frame that moved, `recordIgnored(refused, typeOfShape)` notes the
 * words the type does not draw.
 */
export function applyUpdateStep(editor, params, effects) {
  const { id, config, existing, type, refusal } = readUpdate(editor, params)
  if (!id) return { action: 'update', success: false, error: 'Batch update missing shape id' }
  if (refusal) return { action: 'update', id, success: false, refused: true, error: refusal }
  effects.write(editor, id, shapeUpdatesFromConfig(type, config, existing, effects.fitNote))
  return { action: 'update', success: true, updatedIds: [id], id, ...updateReceipt(id, type, config, effects.recordIgnored) }
}
