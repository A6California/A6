/**
 * Create-op target resolution and compilation for change_board.
 */

import { SIZE_DEFAULTS } from './sizeDefaults.js'
import { normalizeSide } from '../placement/findLandingSpot.js'
import { defaultPrimitiveSize, normalizePrimitiveGeo } from '../../../../src/canvas-engine/utils/primitiveGeo.js'
import { COMPUTED_SIZE_DEFAULTS, MERMAID_RENDERER_VERSION, SVG_RENDERER_ID, SVG_RENDERER_VERSION, fitComputedSizeToOutput, validateComputedSource } from '../../../../src/canvas-engine/computed/computedObject.js'
import { hasMarkdownTable } from '../../../../src/canvas-engine/utils/markdownToSafeHtml.js'
import { defaultNoteBox, siblingLook, textBoxSize } from '../changeBoardLook.js'
import { parseAutoLayout, parseLayoutItem } from '../changeBoardLayout.js'
import {
  CREATE_KEYS,
  DIAGRAM_TYPES,
  KEEPS_PLANNED_SIZE,
  SHAPE_GEOS,
  STYLE_KEYS,
  SVG_SIZE_DEFAULTS,
  addToFrame,
  documentBody,
  finite,
  intoOf,
  lookOf,
  optionalInsertIndex,
  stripFence,
  wordsOf,
} from './constants.js'

const SVG_SOURCE_ERROR = 'a new svg item needs "source": complete <svg xmlns="http://www.w3.org/2000/svg" viewBox="...">...</svg> markup.'
const SVG_ROUTED_TYPES = new Set(['diagram', 'computed', 'flowchart'])

/** A new document: its title and its body as HTML. */
function documentTarget(change) {
  const body = [change.text, change.content].find((value) => typeof value === 'string' && value.trim()) ?? ''
  return { type: 'document', size: SIZE_DEFAULTS.document, config: { title: change.title || '', content: documentBody(body) } }
}

/** A create of a written type (note, card, text, document, frame), or null for any other type. */
function writtenTarget(change, type, text) {
  // A table needs a card: a sticky keeps marks only, and would show the pipes as text.
  if ((type === 'note' || type === 'sticky') && hasMarkdownTable(text)) type = 'card'
  if (type === 'note' || type === 'sticky') return { type: 'note', size: SIZE_DEFAULTS.note, config: { variant: 'sticky', content: text } }
  if (type === 'card') return { type: 'note', size: SIZE_DEFAULTS.card, config: { variant: 'card', content: text, w: SIZE_DEFAULTS.card.w, h: SIZE_DEFAULTS.card.h } }
  if (type === 'text') {
    // A title is as wide as its words; the box is sent, so it never wraps.
    const size = textBoxSize(text, change, SIZE_DEFAULTS.text)
    return { type: 'text', size, config: { content: text, w: size.w, h: size.h } }
  }
  if (type === 'document') return documentTarget(change)
  if (type === 'frame') {
    const label = change.label !== undefined
      ? String(change.label)
      : intoOf(change) ? '' : (change.title || text || 'Frame')
    return { type: 'frame', size: SIZE_DEFAULTS.frame, config: { label } }
  }
  return null
}

/** A new shape: its geo, default size, icon and label. */
function shapeTarget(change, type, text) {
  const { geo, borderRadius } = normalizePrimitiveGeo(SHAPE_GEOS.has(type) ? type : change.geo || 'rectangle')
  const size = geo === 'pill' || geo === 'icon' ? defaultPrimitiveSize(geo) : { w: 160, h: 100 }
  return {
    type: 'primitive',
    size,
    config: {
      geo,
      ...(borderRadius != null ? { borderRadius } : {}),
      ...(geo === 'icon' ? { icon: change.icon || 'lightbulb' } : {}),
      ...(change.label || text ? { label: change.label || text } : {}),
    },
  }
}

/** A new image from its URL, or the error when no URL was given. */
function imageTarget(change) {
  const src = typeof change.src === 'string' ? change.src.trim() : ''
  return src ? { type: 'image', size: { w: 400, h: 300 }, config: { src, ...(change.alt ? { alt: String(change.alt) } : {}) } } : { error: 'a new image needs "src", the picture\'s URL. To make a new picture, use create_canvas_image.' }
}

/** A new Mermaid diagram from its code, or the error when the code is missing or not valid. */
function diagramTarget(change) {
  const source = [change.source, change.text, change.content].find((value) => typeof value === 'string' && value.trim())
  if (!source) return { error: 'a new mermaid diagram needs "source": its Mermaid code, e.g. "flowchart LR\\n  A --> B".' }
  const valid = validateComputedSource(source)
  if (!valid.ok) return { error: valid.error }
  return { type: 'computed', size: { ...COMPUTED_SIZE_DEFAULTS }, render: true, config: { renderer: 'mermaid', rendererVersion: MERMAID_RENDERER_VERSION, source: stripFence(source) } }
}

/** Code without a fence, an XML prolog or a doctype. */
function withoutProlog(raw) {
  return stripFence(raw).replace(/^<\?xml[^>]*>\s*/i, '').replace(/^<!DOCTYPE[^>]*>\s*/i, '')
}

/** True when code opens an <svg> element. XML is case-sensitive, so only lowercase counts. */
function looksLikeSvg(raw) {
  return /^<svg[\s>]/.test(withoutProlog(raw))
}

/** SVG markup without a fence or an XML prolog, or null when it is not one whole lowercase <svg> element. */
function svgMarkup(raw) {
  const source = withoutProlog(raw)
  return /^<svg[\s>]/.test(source) && /<\/svg>$/.test(source) ? source : null
}

/** True when the create gave both w and h, so the graphic keeps that box. */
function hasExplicitBox(change) {
  return finite(change.w) !== undefined && finite(change.h) !== undefined
}

/** A new SVG graphic's size: the w and h given, else the size A6 renders it at, else the default. */
function svgSize(change, source) {
  if (hasExplicitBox(change)) return { w: finite(change.w), h: finite(change.h) }
  return fitComputedSizeToOutput(source, { renderer: SVG_RENDERER_ID }) ?? { ...SVG_SIZE_DEFAULTS }
}

/** A new SVG graphic from its markup, or the error when the markup is missing or not one <svg> element. */
function svgTarget(change) {
  const raw = [change.source, change.svg, change.content, change.text].find((value) => typeof value === 'string' && value.trim())
  if (!raw) return { error: SVG_SOURCE_ERROR }
  const valid = validateComputedSource(raw)
  if (!valid.ok) return { error: valid.error }
  const source = svgMarkup(raw)
  if (!source) return { error: SVG_SOURCE_ERROR }
  // An explicit w and h stay that box: the render does not refit it to the viewBox.
  const fit = hasExplicitBox(change) ? { fit: false } : {}
  return { type: 'computed', size: svgSize(change, source), render: true, ...fit, config: { renderer: SVG_RENDERER_ID, rendererVersion: SVG_RENDERER_VERSION, source } }
}

/** SVG markup sent as a diagram, computed item or flowchart: drawn as SVG, never handed to Mermaid. */
function isSvgMarkupDiagram(type, change) {
  if (!SVG_ROUTED_TYPES.has(type)) return false
  const raw = [change.source, change.svg, change.content, change.text].find((value) => typeof value === 'string' && value.trim())
  return Boolean(raw) && looksLikeSvg(raw)
}

const isSvgCreate = (type, change) => type === 'svg' || (type === 'computed' && change.renderer === SVG_RENDERER_ID) || isSvgMarkupDiagram(type, change)

/** A create of a drawn type (shape, image, diagram, SVG graphic), or null for any other type. */
function drawnTarget(change, type, text) {
  if (SHAPE_GEOS.has(type) || type === 'shape' || type === 'primitive') return shapeTarget(change, type, text)
  if (type === 'image') return imageTarget(change)
  if (isSvgCreate(type, change)) return svgTarget(change)
  if (DIAGRAM_TYPES.has(type)) return diagramTarget(change)
  return null
}

/** What a create's type means on the board: the shape type, its default size, type-specific words. */
function createTarget(change) {
  const type = String(change.type || change.geo || 'note').toLowerCase()
  const text = wordsOf(change)
  return writtenTarget(change, type, text) ?? drawnTarget(change, type, text)
}

/** What a create makes, or null after naming the problem. */
function createTargetFor(s, change, n, what) {
  const target = createTarget(change)
  if (!target) {
    s.problem(n, what, `unknown type "${change.type}". Use note, card, text, document, frame, image, mermaid, svg, or a shape such as rectangle or pill.`)
    return null
  }
  if (target.error) {
    s.problem(n, what, target.error)
    return null
  }
  if (['note', 'text'].includes(target.type) && !wordsOf(change)) {
    s.problem(n, what, `a new ${change.type || 'note'} needs "text".`)
    return null
  }
  return target
}

/** Where a new item goes: beside/anchored to an item, into a frame, or a place given by hand. Names what is not on the board. */
export function createPlace(s, change, n, what) {
  const rawAnchor = change.beside ?? change.anchor
  const beside = rawAnchor ? s.resolve(rawAnchor) : null
  if (beside && !s.known(beside)) s.problem(n, what, `${change.beside ? 'beside' : 'anchor'} "${beside}" is not on the board: ${s.hint(beside)}.`, { missing: beside })
  const into = intoOf(change) ? s.resolve(intoOf(change)) : null
  if (into && !s.known(into)) s.problem(n, what, `into "${into}" is not on the board: ${s.hint(into)}.`, { missing: into })
  else if (into && !s.isHost(into)) s.problem(n, what, `into "${into}" is a ${s.typeOf(into)}, not a frame. Create a frame first, or use beside.`)
  const side = normalizeSide(change.side)
  const placed = !beside && !side && finite(change.x) !== undefined && finite(change.y) !== undefined
  return { beside, side, into, placed }
}

function createConfig(change, target, id, { into, placed }) {
  return {
    id,
    ...target.config,
    ...lookOf(change, [...CREATE_KEYS].filter((key) => !(key in target.config))),
    ...(placed ? { x: change.x, y: change.y } : {}),
    // A document, frame or shape lands at the size it was planned at; with
    // no w/h the board falls back to 200×100, a sticky-sized scrap.
    ...(KEEPS_PLANNED_SIZE.has(target.type) ? { w: target.size.w, h: target.size.h } : {}),
    ...(finite(change.w) !== undefined && target.type !== 'text' ? { w: change.w } : {}),
    ...(finite(change.h) !== undefined && target.type !== 'text' ? { h: change.h } : {}),
    ...(into ? { parentId: into } : {}),
  }
}

/** What the answer says about a new diagram or SVG graphic drawn from its code. */
function renderNote(target, id) {
  if (target.config.renderer === SVG_RENDERER_ID) return `The SVG graphic (${id}) is drawn on the board from that markup. To change it, update its source with the whole new <svg>…</svg>.`
  return `The Mermaid diagram (${id}) is drawn on the board from that code. It is the finished diagram: to change it, update its source. Do not rebuild it from shapes and arrows.`
}

/** The steps a create needs once the item exists: look words a create does not take, and a diagram's drawing. */
function emitCreateExtras(s, change, n, what, id, target) {
  // Words a create does not take (textColor, fontWeight…) land as a style edit on the new item.
  const after = { ...target.style, ...lookOf(change, STYLE_KEYS.filter((key) => !CREATE_KEYS.has(key))) }
  if (Object.keys(after).length) s.emit({ id: `change-${n}-look`, actionType: 'manipulate', params: { operation: 'style', targets: [id], params: after } }, n, what)
  if (!target.render) return
  s.notes.push(renderNote(target, id))
  const keepBox = target.fit === false ? { params: { fit: false } } : {}
  s.emit({ id: `change-${n}-render`, actionType: 'manipulate', params: { operation: 'render', targets: [id], ...keepBox } }, n, `render diagram "${change.ref || id}"`)
}

/** Apply autoLayout and layoutItem fields to a create config; returns false on validation error. */
function applyCreateLayoutFields(s, change, target, id, place, config, n, what) {
  if (Object.prototype.hasOwnProperty.call(change, 'autoLayout')) {
    if (target.type !== 'frame') {
      s.problem(n, what, `autoLayout is only for frames, not ${target.type}.`)
      return false
    }
    const parsed = parseAutoLayout(change.autoLayout)
    if (parsed.error) { s.problem(n, what, parsed.error); return false }
    if (parsed.layout) {
      config.layout = parsed.layout
      s.frameLayouts.set(id, parsed.layout)
      if (place.into && !config.background && !config.color && !config.fill) {
        config.background = 'transparent'
      }
    }
  }
  if (Object.prototype.hasOwnProperty.call(change, 'layoutItem')) {
    const parsed = parseLayoutItem(change.layoutItem)
    if (parsed.error) { s.problem(n, what, parsed.error); return false }
    if (parsed.item) config.layoutItem = parsed.item
  }
  return true
}

/** Remembers a new item so it is given a place once the whole list is read. */
function queueForPlacing(s, change, target, operation, { beside, side, into, placed }) {
  const id = operation.params.config.id
  const size = { w: finite(change.w) ?? target.size.w, h: finite(change.h) ?? target.size.h }
  const entry = { operation, size, beside, side }
  // A note given a box taller than its words need is cut to fit (snugNoteBoxes).
  if (target.type === 'note' && finite(change.h) !== undefined) {
    entry.snug = { text: wordsOf(change), variant: target.config.variant, fontSize: target.config.fontSize ?? finite(change.fontSize) }
    s.newNotes.push(entry)
  }
  if (target.type === 'frame') s.createdFrames.set(id, { ...entry, sized: finite(change.w) !== undefined, placed, into })
  if (into && !placed) addToFrame(s, into, { id, size, operation, ...optionalInsertIndex(change.index) })
  else if (!placed && !into) s.unplaced.push(entry)
  else if (placed && !into && change.overlay !== true) s.handPlaced.push(entry)
}

/**
 * A new note in a column, or beside a note, looks like the notes around it:
 * its kind, type, alignment and size. What the model said itself stays.
 */
function withSiblingLook(s, change, target, place) {
  if (target.type !== 'note') return target
  const point = place.placed ? { x: change.x, y: change.y } : null
  const look = siblingLook(s.shapes, { into: place.into, beside: place.beside, deleted: s.deleted, viewport: s.viewport, point }, change)
  if (!look) return target
  const variant = look.variant ?? target.config.variant
  const resized = Boolean(look.size || look.variant)
  const size = look.size ?? (look.variant ? defaultNoteBox(variant) : target.size)
  return {
    ...target,
    size,
    style: look.style,
    config: { ...target.config, variant, ...(resized ? { w: size.w, h: size.h } : {}), ...look.config },
  }
}

export function compileCreate(s, change, n, what) {
  const planned = createTargetFor(s, change, n, what)
  if (!planned) return
  const id = s.newId()
  if (change.ref) s.refs.set(String(change.ref), id)
  s.createdIds.add(id)
  const place = createPlace(s, change, n, what)
  const target = withSiblingLook(s, change, planned, place)
  const config = createConfig(change, target, id, place)
  if (!applyCreateLayoutFields(s, change, target, id, place, config, n, what)) return
  const operation = { id: `change-${n}`, actionType: 'create', params: { type: target.type, config } }
  s.emit(operation, n, what)
  emitCreateExtras(s, change, n, what, id, target)
  s.createdTypes.set(id, target.type)
  s.created.push({ id, ...(change.ref ? { ref: String(change.ref) } : {}), type: String(change.type || 'note'), ...(place.into ? { into: place.into } : {}) })
  queueForPlacing(s, change, target, operation, place)
  s.counts.create += 1
}
