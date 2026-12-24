/**
 * Style patch building, application evidence, look-word auditing, and style action execution.
 *
 * Board core: no store and no page. The caller passes in how a patch is
 * written and who is told about Em's edits (`effects`). The board engine
 * (boardEngine.js) runs these steps.
 */
import { resolveNoteVariantForRichness } from '../utils/stickyRichness.js'
import { isShadowableShapeType, normalizeShadowProp } from '../utils/noteShadow.js'
import { getMindnodeFillUpdate, hasMindnodeColorIntent } from './emColorMapping.js'
import { AGENT_BUILT, COLOR_PROP_BY_TYPE, COLOR_WORDS_BY_PROP, colorPatchForType, hasColorWord } from '../utils/shapeColor.js'
import { lookProp, sortLookWords } from '../shapes/shapeLook.js'
import {
  applyComputedSourceEdit,
  createDefaultComputedMeta,
} from '../computed/computedObject.js'
import { planTextEdit, readShapeTextBody } from '../../utils/textEditTransform.js'
import { keepRichBlocks, styleTextIntent, textContentPropsFromConfig } from './richTextContent.js'

const MINDNODE_IGNORED_STYLE_KEYS = new Set(['color', 'fill', 'fillHex', 'w', 'h', 'width', 'height'])
const TEXT_CONTENT_KEYS = new Set(['content', 'text', 'htmlContent'])

function computedStylePatch(params, shape) {
  const patch = {}
  if (params.x != null) patch.x = params.x
  if (params.y != null) patch.y = params.y
  const w = params.w ?? params.width
  if (w != null) patch.w = w
  const h = params.h ?? params.height
  if (h != null) patch.h = h
  if (Object.prototype.hasOwnProperty.call(params, 'source')) {
    patch.props = applyComputedSourceEdit(shape.props, { source: params.source })
    patch.meta = createDefaultComputedMeta({
      ...shape.meta,
      computed: {
        ...(shape.meta?.computed || {}),
        lastSourceEditBy: 'muse',
        lastSourceEditedAt: new Date().toISOString(),
      },
    })
  }
  return patch
}

function normalizeStyleParams(params) {
  const normalized = { ...params }
  if (normalized.fontFamily == null && normalized.font != null) normalized.fontFamily = normalized.font
  if (normalized.fontSize == null && normalized.size != null) normalized.fontSize = normalized.size
  delete normalized.font
  delete normalized.size
  return normalized
}

function resolveStyleContentPatch(normalizedParams, shape) {
  const shapeType = shape?.type
  if (shapeType !== 'text' && shapeType !== 'note') return {}
  const noteVariant = shapeType === 'text'
    ? 'card'
    : resolveNoteVariantForRichness({
        explicitVariant: normalizedParams.variant,
        existingProps: shape?.props,
      })
  return textContentPropsFromConfig({
    ...keepRichBlocks(normalizedParams, shape?.props, noteVariant),
    // Text → rich. Existing notes without variant → card (UI contract), not
    // Em-create sticky — otherwise style text patches strip headings (A6-343).
    variant: noteVariant,
  })
}

function applyStyleGeometryKey(patch, key, value) {
  if (key === 'parentId') {
    patch.parentId = value ?? null
    return true
  }
  if (key === 'x' || key === 'y' || key === 'w' || key === 'h') {
    patch[key] = value
    return true
  }
  if (key === 'width') {
    patch.w = value
    return true
  }
  if (key === 'height') {
    patch.h = value
    return true
  }
  return false
}

function assignStyleShadow(props, value, shapeType) {
  const shadow = normalizeShadowProp(value)
  if (shadow !== undefined && (shapeType == null || isShadowableShapeType(shapeType))) {
    props.shadow = shadow
  }
}

function applyStylePropKey(props, key, value, { shapeType, normalizedParams, contentPatch }) {
  if (TEXT_CONTENT_KEYS.has(key) && (shapeType === 'text' || shapeType === 'note')) {
    Object.assign(props, contentPatch)
  } else if (key === 'color' && shapeType === 'primitive' && normalizedParams.fill === undefined) {
    props.fill = value
  } else if (key === 'shadow') {
    assignStyleShadow(props, value, shapeType)
  } else if (key === 'fontSize' && shapeType === 'primitive') {
    // Primitives paint labels from labelFontSize (A6-360). Em style often
    // sends the shared fontSize key used for notes/text.
    props.labelFontSize = value
  } else {
    props[key] = value
  }
}

function shapePatchFromStyleParams(params = {}, shape = null) {
  if (shape?.type === 'computed') return computedStylePatch(params, shape)
  const patch = {}
  const props = {}
  const normalizedParams = normalizeStyleParams(params)
  const shapeType = shape?.type
  const contentPatch = resolveStyleContentPatch(normalizedParams, shape)
  // Mind-map nodes: color/fill map to a normalized background fill (palette
  // names → hex, 'none' resets). Nodes auto-size to their label, so explicit
  // w/h from a style op is ignored for them.
  const mindnodeFill = shapeType === 'mindnode' ? getMindnodeFillUpdate(normalizedParams) : null
  const propContext = { shapeType, normalizedParams, contentPatch }
  for (const [key, value] of Object.entries(normalizedParams)) {
    if (value === undefined) continue
    if (shapeType === 'mindnode' && MINDNODE_IGNORED_STYLE_KEYS.has(key)) continue
    if (!applyStyleGeometryKey(patch, key, value)) {
      applyStylePropKey(props, key, value, propContext)
    }
  }
  if (mindnodeFill) Object.assign(props, mindnodeFill)
  if (Object.keys(props).length) patch.props = props
  return patch
}

const STYLE_RECEIPT_KEYS = [
  'fontFamily', 'fontSize', 'labelFontSize', 'fontWeight', 'fontStyle', 'textAlign', 'verticalAlign',
  'lineHeight', 'letterSpacing', 'textTransform', 'color', 'fill', 'opacity', 'shadow',
  'background', 'stroke', 'dash', 'geo', 'matteFrame', 'hairlineBorder', 'title',
]

function readDimension(pageBounds, shape, short, long) {
  return pageBounds?.[short] ?? pageBounds?.[long] ?? shape[short] ?? shape.props?.[short]
}

function resolveEvidenceBounds(editor, id, shape) {
  const pageBounds = editor.getShapePageBounds?.(id)
  const x = pageBounds?.x ?? shape.x
  const y = pageBounds?.y ?? shape.y
  const w = readDimension(pageBounds, shape, 'w', 'width')
  const h = readDimension(pageBounds, shape, 'h', 'height')
  const right = Number.isFinite(x) && Number.isFinite(w) ? x + w : null
  const bottom = Number.isFinite(y) && Number.isFinite(h) ? y + h : null
  return { x, y, w, h, right, bottom }
}

function normalizeRequestedStyles(shape, requested) {
  const normalized = {
    ...requested,
    ...(requested.font != null && requested.fontFamily == null ? { fontFamily: requested.font } : {}),
    ...(requested.size != null && requested.fontSize == null ? { fontSize: requested.size } : {}),
  }
  if (normalized.labelFontSize == null && normalized.fontSize != null && lookProp(shape.type, 'fontSize') === 'labelFontSize') {
    normalized.labelFontSize = normalized.fontSize
  }
  return normalized
}

function collectAppliedStyles(shape, requested) {
  const styles = {}
  const normalizedRequested = normalizeRequestedStyles(shape, requested)
  for (const key of STYLE_RECEIPT_KEYS) {
    if (normalizedRequested[key] != null && shape.props?.[key] != null) styles[key] = shape.props[key]
  }
  return styles
}

function styleApplicationEvidence(editor, id, requested = {}) {
  const shape = editor.getShape?.(id)
  if (!shape) return { id, verified: false }
  const bounds = resolveEvidenceBounds(editor, id, shape)
  const styles = collectAppliedStyles(shape, requested)
  return {
    id,
    type: shape.type,
    verified: true,
    bounds,
    ...(Object.keys(styles).length ? { styles } : {}),
  }
}

/**
 * Build the style-params patch for a planned text edit.
 * Documents keep HTML in `props.content` (not note-style `htmlContent`), so a
 * search/replace on a document clears any legacy `htmlContent` instead of
 * creating a shadow copy that would hide later `content`-only updates.
 */
function buildStyleTextParams(opParams, shape, planned) {
  const isDoc = shape?.type === 'document' || shape?.type === 'text-document'
  const next = { ...opParams, content: planned.after }
  delete next.search
  delete next.replace
  if (isDoc) {
    delete next.text
    if (shape?.props?.htmlContent) next.htmlContent = ''
    return next
  }
  next.text = planned.after
  if (planned.mode === 'search-replace' && /<[a-z][\s\S]*?>/i.test(planned.after)) {
    next.htmlContent = planned.after
  }
  return next
}

// Words a style edit can carry that are not checked here: body text has its
// own edit planner and receipts, colour words are checked as one group, and
// geometry lives outside props.
const STYLE_UNCHECKED_KEYS = new Set(['content', 'text', 'htmlContent', 'richText', 'w', 'h', 'rotation', 'background', 'fill', 'fillHex', 'color'])
const STYLE_PASSTHROUGH_TYPES = new Set(['computed'])
const FALLBACK_COLOR_WORDS = ['fill', 'color', 'background', 'fillHex']

function sameValue(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

function ignoredColorWord(requested, after, type) {
  if (!hasColorWord(requested)) return null
  const prop = COLOR_PROP_BY_TYPE[type]
  const words = (prop && COLOR_WORDS_BY_PROP[prop]) || FALLBACK_COLOR_WORDS
  const word = words.find(key => requested[key] !== undefined)
  const expected = colorPatchForType(type, requested, AGENT_BUILT)
  if (!prop) return { word, state: 'not_supported', reason: `A ${type} has no colour to set.` }
  if (!(prop in expected)) {
    return { word, state: 'ignored', reason: `"${requested[word]}" is not a colour A6 can draw. Use a hex value such as "#A8DAFF" or a colour name (yellow, orange, red, pink, violet, blue, teal, green, gray, black, white) or the role "emphasis".` }
  }
  if (!sameValue(after[prop], expected[prop])) {
    return { word, state: 'ignored', reason: `The ${type} did not take the colour.` }
  }
  return null
}

/**
 * What a style edit asked for that the board did not take. A word counts as
 * applied when the shape now holds the requested value or the value changed.
 * Colour words are checked on the one prop the type paints from, so a frame
 * `fill` that landed in an undrawn prop is reported, not counted (A6-585).
 */
function ignoredStyleWords({ requested = {}, patchProps = {}, before = {}, after = {}, type }) {
  if (STYLE_PASSTHROUGH_TYPES.has(type) || type === 'mindnode') return []
  const ignored = []
  const colorIssue = ignoredColorWord(requested, after, type)
  if (colorIssue) ignored.push(colorIssue)
  for (const [key, want] of Object.entries(patchProps)) {
    if (STYLE_UNCHECKED_KEYS.has(key)) continue
    if (sameValue(after[key], want) || !sameValue(after[key], before[key])) continue
    ignored.push({ word: key, state: 'ignored', reason: `A ${type} does not use "${key}".` })
  }
  return ignored
}

function resolveStyleTextForShape(id, shape, opParams, state) {
  const textIntent = styleTextIntent(opParams)
  if (!textIntent || !shape) return { ok: true, params: opParams }
  const planned = planTextEdit({
    current: readShapeTextBody(shape),
    ...textIntent,
  })
  if (!planned.ok) {
    state.failedIds.push(id)
    state.refused.push({ id, error: planned.error, refused: planned.refused === true, before: planned.before })
    return { ok: false, params: opParams }
  }
  state.edits.push({ id, mode: planned.mode, beforeLength: planned.before.length, afterLength: planned.after.length })
  return { ok: true, params: buildStyleTextParams(opParams, shape, planned) }
}

function auditStyledShape(editor, id, shape, paramsForShape, patch, beforeProps, look, state) {
  if (!shape) return
  const words = ignoredStyleWords({
    requested: paramsForShape,
    patchProps: patch.props || {},
    before: beforeProps,
    after: editor.getShape?.(id)?.props || {},
    type: shape.type,
  })
  for (const item of words) state.ignored.push({ id, ...item })
  const missed = new Set(words.map(item => item.word))
  for (const { word, prop } of look?.words || []) {
    if (missed.has(word) || missed.has(prop)) continue
    state.looks.push({ id, word, prop, state: 'applied' })
  }
}

function isUnresolvableMindnodeColor(shape, opParams) {
  return shape?.type === 'mindnode' && hasMindnodeColorIntent(opParams) && !getMindnodeFillUpdate(opParams)
}

function filterShapeLookParams(id, shape, params, state) {
  // A6-585: words this type does not draw are refused here, before any
  // writer can store them where nothing reads (canvas-engine/shapes/shapeLook.js).
  const look = shape ? sortLookWords(shape.type, params) : null
  if (!look) return { look: null, params }
  for (const item of look.refused) state.ignored.push({ id, ...item })
  return { look, params: look.params }
}

function writeStylePatch(editor, id, shape, patch, effects) {
  effects.write(editor, id, patch)
  if (patch.props) {
    effects.markEdit(id, Object.keys(patch.props).map(key => (shape && lookProp(shape.type, key)) || key))
  }
}

function applyStyleToSingleShape(editor, id, opParams, { hasContainmentIntent, requestedParentId, effects }, state) {
  const shape = editor.getShape?.(id)
  if (isUnresolvableMindnodeColor(shape, opParams)) {
    state.failedIds.push(id)
    return
  }
  const textStep = resolveStyleTextForShape(id, shape, opParams, state)
  if (!textStep.ok) return
  const normalizedParams = normalizeStyleParams(textStep.params)
  const { look, params: paramsForShape } = filterShapeLookParams(id, shape, normalizedParams, state)
  const patch = shapePatchFromStyleParams(paramsForShape, shape)
  const beforeProps = { ...(shape?.props || {}) }
  writeStylePatch(editor, id, shape, patch, effects)
  auditStyledShape(editor, id, shape, paramsForShape, patch, beforeProps, look, state)
  if (hasContainmentIntent && editor.getShape?.(id)?.parentId !== requestedParentId) {
    state.failedIds.push(id)
    return
  }
  state.manipulatedIds.push(id)
}

function buildStyleFailureResult(state, hasContainmentIntent, pushUndo) {
  const { failedIds, refused } = state
  const emptyRefusal = refused.find(item => item.refused)
  const fallbackError = hasContainmentIntent
    ? `Could not verify frame containment for: ${failedIds.join(', ')}`
    : `Could not resolve mindnode fill color for: ${failedIds.join(', ')}`
  return {
    action: 'style',
    count: 0,
    manipulatedIds: [],
    failedIds,
    ...(refused.length ? { refused } : {}),
    success: false,
    error: emptyRefusal?.error || refused[0]?.error || fallbackError,
    ...(pushUndo ? { undo: { available: false } } : {}),
  }
}

function hasLiveLayoutShape(editor, manipulatedIds) {
  return manipulatedIds.some((id) => {
    const shape = editor.getShape?.(id)
    const parent = shape?.parentId ? editor.getShape?.(shape.parentId) : null
    return Boolean(shape?.props?.layout || parent?.props?.layout)
  })
}

function attachStyleIgnoredSummary(editor, result, ignored, effects) {
  if (!ignored.length) return
  effects.recordIgnored(ignored, shapeId => editor.getShape?.(shapeId)?.type)
  // Something asked for is not on the board. Never report that as done.
  result.ignored = ignored
  result.confirmed = false
  result.partial = true
  const summary = ignored.map(item => `${item.word} on ${item.id}: ${item.reason}`).join(' ')
  result.error = result.error ? `${result.error} ${summary}` : `Not applied. ${summary}`
}

function buildStyleSuccessResult(editor, targets, opParams, state, { hasContainmentIntent, requestedParentId, pushUndo, effects }) {
  const { manipulatedIds, failedIds, edits, refused, ignored, looks } = state
  const result = {
    action: 'style',
    count: manipulatedIds.length,
    manipulatedIds,
    success: true,
    evidence: manipulatedIds.map(id => styleApplicationEvidence(editor, id, opParams)),
    ...(edits.length ? { edits } : {}),
    ...(refused.length ? { refused, partial: true } : {}),
  }
  if (hasContainmentIntent) {
    result.containment = {
      requestedParentId,
      verifiedIds: [...manipulatedIds],
      failedIds: [...failedIds],
      verified: failedIds.length === 0 && manipulatedIds.length === targets.length,
    }
  }
  if (failedIds.length) {
    result.partial = true
    result.failedIds = failedIds
    result.error = hasContainmentIntent
      ? `Some frame containment updates could not be verified: ${failedIds.join(', ')}`
      : `Some mindnode fills could not be resolved: ${failedIds.join(', ')}`
  }
  // Per-word receipt: applied, ignored (the board did not take the value), or
  // not_supported (this type does not draw the word).
  if (looks.length || ignored.length) result.looks = [...looks, ...ignored]
  // A layout re-solves on the next frame, so a stored change inside a live
  // layout is not yet where the person will see it.
  result.settled = !hasLiveLayoutShape(editor, manipulatedIds)
  attachStyleIgnoredSummary(editor, result, ignored, effects)
  if (pushUndo) {
    result.undo = { available: pushUndo('Em style shapes') }
  }
  return result
}

/**
 * Apply style patches with mindnode color honesty: if the op carries an
 * explicit color/fill intent for a mindnode but mapping yields null, do not
 * report success (the silent "I colored it" footgun this PR exists to kill).
 *
 * `effects`: `write(editor, id, patch)` stores one patch, `markEdit(id, props)`
 * notes which props Em set, `recordIgnored(ignored, typeOfShape)` notes the
 * words the board did not take.
 */
export function applyStyleSteps(editor, targets, opParams, { pushUndo = null, effects }) {
  const state = {
    manipulatedIds: [],
    failedIds: [],
    edits: [],
    refused: [],
    ignored: [],
    looks: [],
  }
  const hasContainmentIntent = Object.prototype.hasOwnProperty.call(opParams || {}, 'parentId')
  const requestedParentId = opParams?.parentId ?? null
  for (const id of targets) {
    applyStyleToSingleShape(editor, id, opParams, { hasContainmentIntent, requestedParentId, effects }, state)
  }

  if (state.failedIds.length && state.manipulatedIds.length === 0) {
    return buildStyleFailureResult(state, hasContainmentIntent, pushUndo)
  }

  return buildStyleSuccessResult(editor, targets, opParams, state, {
    hasContainmentIntent,
    requestedParentId,
    pushUndo,
    effects,
  })
}
