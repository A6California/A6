/**
 * Scene Contract
 *
 * Builds the canonical scene graph that every agent turn receives.
 * This is the structured perception layer — the model's primary
 * way of "seeing" the canvas.
 *
 * The contract includes:
 * 1. Shape instances (id, type, geometry, gridRef, key props)
 * 2. Per-type semantic catalog (sent once, ~800 tokens)
 * 3. Camera state (pan, zoom)
 * 4. Page info (current page, page list)
 * 5. Optional cluster summaries
 * 6. connectorGraph — directed edges between shape IDs (arrows), optional semanticType/confidence from shape meta
 * 7. regionGraph — frames with member shape IDs and optional role from shape meta
 *
 * Screenshots are NOT part of this contract — they are a separate
 * verification tool the agent can invoke via observe_canvas.
 */

import { VISUAL_SUMMARY_DETAILED_SCENE_CHARS, detailedCaptionForReading } from '../../../shared/imagePayloadBudgets.js'
import { getTypeCatalog, enrichShapeWithSemantics } from './shapeSemantics.js'
import { shadowIsOn } from '../../../src/canvas-engine/utils/noteShadow.js'
import { richCardMarkdownForShape } from '../../../src/canvas-engine/utils/richCardMarkdown.js'
import { flowOrder } from '../../../src/canvas-engine/layout/flowLayout.js'
import { buildSpatialSemantics } from './spatialSemantics.js'

/**
 * Build the scene graph from native canvas store state.
 *
 * @param {Object} storeState - Zustand store snapshot (shapes, camera, pages, etc.)
 * @param {Object} options
 * @param {boolean} options.includeSemantics - Inline per-instance semantics (vs catalog-only)
 * @param {string} options.budget - 'compact' | 'standard' | 'full'
 * @returns {Object} Canonical scene graph
 */
export function buildSceneGraph(storeState, options = {}) {
  const {
    includeSemantics = false,
    budget = 'standard',
  } = options

  const {
    shapes = {},
    camera = { x: 0, y: 0, zoom: 1 },
    currentPageId,
    pages = {},
    selectedIds = [],
  } = storeState

  const shapeArray = Object.values(shapes)
  const currentPageShapes = shapesOnPage(shapeArray, currentPageId)
  const resolvedSelected = resolveSelectedShapes(storeState, shapes, selectedIds)

  const scene = {
    typeCatalog: getTypeCatalog(),
    camera: roundCamera(camera),
    page: pageInfo(pages, currentPageId),
    selection: selectedIds.length > 0 ? selectedIds : undefined,
    selectedShapes: resolvedSelected?.length
      ? resolvedSelected.map(s => serializeShape(s, 'standard', false))
      : undefined,
    shapes: currentPageShapes.map(shape => serializeShape(shape, budget, includeSemantics)),
    shapeCount: currentPageShapes.length,
    totalShapeCount: shapeArray.length,
    connectorGraph: buildConnectorGraph(currentPageShapes),
    regionGraph: buildRegionGraph(currentPageShapes),
    spatialGraph: buildSpatialSemantics(currentPageShapes),
  }

  addInkRegions(scene, storeState)
  compactIfTooLarge(scene, currentPageShapes, budget)
  return scene
}

function shapesOnPage(shapeArray, currentPageId) {
  return currentPageId
    ? shapeArray.filter(s => !s.pageId || s.pageId === currentPageId)
    : shapeArray
}

/**
 * Rich selected shapes: prefer client-provided selectedShapes, fall back to
 * resolving selectedIds against the shapes map.
 */
function resolveSelectedShapes(storeState, shapes, selectedIds) {
  const { selectedShapes: rawSelectedShapes = [] } = storeState
  if (rawSelectedShapes.length > 0) return rawSelectedShapes
  if (selectedIds.length > 0) return selectedIds.map(id => shapes[id]).filter(Boolean)
  return undefined
}

function roundCamera(camera) {
  return {
    x: Math.round(camera.x),
    y: Math.round(camera.y),
    zoom: Math.round(camera.zoom * 100) / 100,
  }
}

function pageInfo(pages, currentPageId) {
  return {
    id: currentPageId,
    name: pages[currentPageId]?.name || 'Page 1',
    totalPages: Object.keys(pages).length || 1,
  }
}

// Inject ink region summaries if available (from client vision pipeline)
function addInkRegions(scene, storeState) {
  if (!storeState.inkRegionSummaries?.length) return
  scene.inkRegions = storeState.inkRegionSummaries.map(r => ({
    bounds: r.bounds,
    strokeCount: r.strokeCount,
    summary: r.summary,
    contextShapeIds: r.contextShapeIds,
  }))
}

// Token safety valve: estimate JSON size and auto-compact if too large
function compactIfTooLarge(scene, currentPageShapes, budget) {
  const serialized = JSON.stringify(scene.shapes)
  const estimatedTokens = Math.ceil(serialized.length / 4)
  const TOKEN_CEILING = 12000

  if (estimatedTokens > TOKEN_CEILING && budget !== 'compact') {
    scene.shapes = currentPageShapes.map(shape => serializeShape(shape, 'compact', false))
    scene._compacted = true
    scene._originalTokenEstimate = estimatedTokens
  }
}

/** A handler from a by-type table; own keys only, so a type named like an Object method finds none. */
function handlerFor(table, type) {
  return Object.hasOwn(table, type) ? table[type] : null
}

/**
 * Serialize a single shape for the scene graph.
 * Budget controls how much prop detail is included.
 */
function serializeShape(shape, budget, includeSemantics) {
  const base = baseFields(shape)
  Object.assign(base, budget === 'compact' ? compactFields(shape) : getKeyProps(shape, budget))
  // Look settings stay visible after the token ceiling compacts the row.
  Object.assign(base, lookFields(shape))
  // A6-585 phase 3: what a part is, not just where it is. Kept in compact rows
  // too, so the agent can find "the travel legs" without guessing by position.
  Object.assign(base, meaningFields(shape))
  dropRepeatedLabels(shape, base)
  if (shadowOff(shape)) base.shadow = false
  return includeSemantics ? enrichShapeWithSemantics(base) : base
}

function baseFields(shape) {
  const base = {
    id: shape.id,
    type: shape.type,
    x: Math.round(shape.x),
    y: Math.round(shape.y),
    w: Math.round(shape.w),
    h: Math.round(shape.h),
  }
  if (shape.rotation) base.rotation = shape.rotation
  if (shape.parentId) base.parentId = shape.parentId
  if (shape.locked) base.locked = true
  addMetaRefs(base, shape.meta)
  return base
}

function addMetaRefs(base, meta) {
  if (meta?.gridAddress) base.gridRef = meta.gridAddress
  if (meta?.clusterId) base.clusterId = meta.clusterId
  const recipeId = recipeIdOf(meta)
  if (recipeId !== null) {
    base.automation = {
      kind: 'recipe',
      recipeId,
      note: 'Placed by a scheduled or preview recipe briefing — not hand-drawn by the user.',
    }
  }
}

function recipeIdOf(meta) {
  if (typeof meta?.source !== 'string' || !meta.source.startsWith('recipe:')) return null
  return meta.source.slice('recipe:'.length)
}

function compactFields(shape) {
  const out = { summary: getShapeSummary(shape) }
  // Keep a short cached caption on compact image rows so Tier-0 clustering
  // still has semantics after the token-ceiling compact pass (A6-303).
  const caption = compactCaption(shape)
  if (caption) out.visualSummary = caption.slice(0, 160)
  if (shape.type === 'image' && typeof shape.meta?.page?.url === 'string' && shape.meta.page.url.trim()) {
    out.sourceUrl = compactSourceUrl(shape.meta.page.url)
  }
  return out
}

function compactCaption(shape) {
  if (shape.type !== 'image' || typeof shape.meta?.visualSummary !== 'string') return ''
  return shape.meta.visualSummary.replace(/\s+/g, ' ').trim()
}

function dropRepeatedLabels(shape, base) {
  // A built box has no label; its role says more than the placeholder.
  if (shape.type === 'frame' && base.label === 'Frame' && (base.role || base.name || base.layout)) delete base.label
  // A page named after its label says it once.
  if (base.name && base.name === base.label) delete base.name
}

function shadowOff(shape) {
  return (shape.type === 'note' || shape.type === 'document') && !shadowIsOn(shape.props?.shadow)
}

/** Look settings by shape type. */
const LOOK_FIELDS = {
  note(props, out) {
    if (props.verticalAlign) out.verticalAlign = props.verticalAlign
    if (props.textAlign) out.textAlign = props.textAlign
  },
  text(props, out) {
    if (props.textAlign) out.textAlign = props.textAlign
  },
  document(props, out) {
    if (props.background) out.background = props.background
  },
  image(props, out) {
    if (props.matteFrame) out.matteFrame = true
    if (props.hairlineBorder) out.hairlineBorder = true
  },
  primitive(props, out) {
    if (props.dash && props.dash !== 'solid') out.dash = props.dash
    if (props.opacity != null && props.opacity !== 1) out.opacity = props.opacity
    if (props.stroke) out.stroke = props.stroke
    if (props.geo) out.geo = props.geo
  },
}

/**
 * Extract key props based on shape type and budget.
 */
function lookFields(shape) {
  const out = {}
  handlerFor(LOOK_FIELDS, shape.type)?.(shape.props || {}, out)
  return out
}

const NO_FILL = new Set(['', 'transparent', 'none'])
const QUIET_ROLES = new Set(['layout-box', 'body', 'shape'])

/**
 * Name, role, frame colour and layout kind. Names come from meta.name (set
 * when a part is built), roles from meta.role (composeLayout) or the older
 * meta.regionRole. Each field appears only when it says something.
 */
function meaningFields(shape) {
  const meta = shape.meta || {}
  const out = {}
  const name = meaningName(meta.name)
  if (name) out.name = name
  // Default roles say nothing new: "layout-box" is what layout already says,
  // and "body" is plain text. Leaving them out keeps the scene small.
  const role = meaningRole(meta.role ?? meta.regionRole)
  if (role) out.role = role
  if (shape.type === 'frame') Object.assign(out, frameMeaning(shape.props || {}))
  return out
}

function meaningName(name) {
  return typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : ''
}

function meaningRole(role) {
  if (typeof role !== 'string' || !role.trim() || QUIET_ROLES.has(role.trim())) return ''
  return role.trim().slice(0, 48)
}

function frameMeaning(props) {
  const out = {}
  const fill = typeof props.background === 'string' ? props.background.trim() : ''
  if (!NO_FILL.has(fill.toLowerCase())) out.fill = fill
  const layout = props.layout
  if (layout && typeof layout === 'object') out.layout = layoutKind(layout)
  return out
}

function layoutKind(layout) {
  if (layout.mode === 'grid' || layout.mode === 'multiples') return layout.mode
  return layout.direction === 'row' ? 'row' : 'stack'
}

function noteReadContent(shape) {
  const props = shape?.props || {}
  return richCardMarkdownForShape(shape) || props.content || props.htmlContent
}

function getKeyProps(shape, budget) {
  const keyProps = handlerFor(KEY_PROPS, shape.type)
  return keyProps ? keyProps(shape, shape.props || {}, budget) : {}
}

/** Key props by shape type: (shape, props, budget) => fields, in the order Em reads them. */
const KEY_PROPS = {
  note(shape, props, budget) {
    const result = { content: truncate(noteReadContent(shape), budget) }
    if (props.color) result.color = props.color
    if (props.variant && props.variant !== 'card') result.variant = props.variant
    if (props.verticalAlign) result.verticalAlign = props.verticalAlign
    if (props.textAlign) result.textAlign = props.textAlign
    return result
  },

  text(shape, props, budget) {
    const result = { content: truncate(props.content || props.htmlContent, budget) }
    if (props.fontSize && props.fontSize !== 18) result.fontSize = props.fontSize
    if (props.color) result.color = props.color
    if (props.textAlign) result.textAlign = props.textAlign
    return result
  },

  document(shape, props, budget) {
    const result = {
      title: props.title || null,
      contentPreview: truncateDocument(stripHtml(props.content), budget),
    }
    if (props.tags?.length) result.tags = props.tags
    if (props.background) result.background = props.background
    return result
  },

  primitive(shape, props) {
    const result = { geo: props.geo || 'rectangle' }
    if (props.label) result.label = props.label
    if (props.fill) result.fill = props.fill
    if (props.stroke) result.stroke = props.stroke
    if (props.dash && props.dash !== 'solid') result.dash = props.dash
    if (props.opacity != null && props.opacity !== 1) result.opacity = props.opacity
    return result
  },

  image(shape, props) {
    const result = { alt: props.alt || null, hasSrc: !!props.src }
    Object.assign(result, imageSize(shape))
    if (props.src) {
      const ext = imageFormat(props.src)
      if (ext) result.format = ext
    }
    Object.assign(result, imageCaptions(shape.meta))
    Object.assign(result, imageProvenance(shape.meta))
    if (props.matteFrame) result.matteFrame = true
    if (props.hairlineBorder) result.hairlineBorder = true
    return result
  },

  arrow(shape, props) {
    const { from: startId, to: endId } = arrowBindingIds(props)
    const result = {}
    if (startId) result.startBound = startId
    if (endId) result.endBound = endId
    if (props.label) result.label = props.label
    result.routing = props.routing || 'curved'
    Object.assign(result, arrowStyle(props))
    result.fromPt = offsetPoint(shape, props.startX, props.startY)
    result.toPt = offsetPoint(shape, props.endX, props.endY)
    return result
  },

  line(shape, props, budget) {
    const result = {
      pointCount: props.points?.length ?? 0,
      spline: props.spline || 'line',
    }
    if (props.dash && props.dash !== 'solid') result.dash = props.dash
    if (props.color) result.color = props.color
    if (budget !== 'compact' && props.points?.length >= 2) {
      result.points = props.points.map(p => offsetPoint(shape, p.x, p.y))
    }
    return result
  },

  draw(shape, props) {
    const result = { pointCount: props.points?.length ?? 0 }
    if (props.tool) result.tool = props.tool
    return result
  },

  frame(shape, props) {
    return props.label ? { label: props.label } : {}
  },

  portal(shape, props) {
    return {
      label: props.label || 'Portal',
      href: props.href,
      portalType: props.type,
    }
  },

  computed(shape, props, budget) {
    const result = { renderer: props.renderer || 'mermaid' }
    if (props.rendererVersion) result.rendererVersion = props.rendererVersion
    result.sourcePreview = truncate(props.source || '', budget)
    result.hasOutput = Boolean(props.lastGoodOutput || props.lastGoodOutputHash)
    result.outputAvailable = Boolean(props.lastGoodOutput)
    result.sourceRevision = props.sourceRevision ?? (props.source ? 1 : 0)
    result.renderedRevision = props.renderedRevision ?? null
    result.status = computedStatus(props, result)
    if (props.renderError) result.renderError = String(props.renderError).slice(0, 160)
    return result
  },

  mindnode(shape, props, budget) {
    // Label lives in props.content (same prop as note/text). Tree structure
    // lives in meta.mindmap — surface it so the model can read the map
    // without a dedicated tool.
    const result = { content: truncate(props.content, budget) }
    if (props.fill) result.fill = props.fill
    const mindmap = shape.meta?.mindmap
    if (mindmap) Object.assign(result, mindmapFields(mindmap))
    return result
  },
}

function imageSize(shape) {
  const w = shape.w || 0
  const h = shape.h || 0
  if (!w || !h) return {}
  return {
    dimensions: `${Math.round(w)}×${Math.round(h)}`,
    orientation: w > h * 1.2 ? 'landscape' : h > w * 1.2 ? 'portrait' : 'square',
  }
}

function imageCaptions(meta) {
  const out = {}
  if (meta?.visualSummary) out.visualSummary = meta.visualSummary
  if (meta?.visualSummaryDetailed) {
    out.visualSummaryDetailed = detailedCaptionForReading(meta.visualSummaryDetailed, VISUAL_SUMMARY_DETAILED_SCENE_CHARS)
  }
  return out
}

function compactSourceUrl(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  return s.split(/[?#]/)[0].slice(0, 160)
}

function boundedImageUrl(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (s.length <= 240) return s
  const stripped = s.split(/[?#]/)[0]
  return stripped.slice(0, 240)
}

function imageProvenance(meta) {
  const page = meta?.page
  if (!page || typeof page !== 'object') return {}
  const out = {}
  if (typeof page.url === 'string' && page.url.trim()) out.sourceUrl = page.url.trim().slice(0, 240)
  if (typeof page.imageUrl === 'string' && page.imageUrl.trim()) out.imageUrl = boundedImageUrl(page.imageUrl)
  if (typeof page.kind === 'string' && page.kind.trim()) out.captureKind = page.kind.trim()
  return out
}

function arrowStyle(props) {
  const out = {}
  if (props.routing === 'direct' && props.bend) out.bend = props.bend
  if (props.elbowAxis && props.elbowAxis !== 'auto') out.elbowAxis = props.elbowAxis
  if (props.dash && props.dash !== 'solid') out.dash = props.dash
  return out
}

function offsetPoint(shape, dx, dy) {
  return {
    x: Math.round(shape.x + (dx ?? 0)),
    y: Math.round(shape.y + (dy ?? 0)),
  }
}

function computedStatus(props, result) {
  if (props.renderError) return 'error'
  if (result.sourceRevision !== result.renderedRevision) return 'dirty'
  return result.hasOutput ? 'ready' : 'unrendered'
}

function mindmapFields(mindmap) {
  const out = { mapId: mindmap.mapId }
  if (mindmap.parentId) out.parentNodeId = mindmap.parentId
  else out.mapRoot = true
  if (mindmap.collapsed) out.collapsed = true
  if (mindmap.author === 'muse') out.author = 'muse'
  if (mindmap.ghost) out.ghost = true
  return out
}

/**
 * One-line summary for compact budget.
 */
function getShapeSummary(shape) {
  const summary = handlerFor(SUMMARIES, shape.type)
  return summary ? summary(shape, shape.props || {}) : shape.type
}

function textSummary(shape, props) {
  return truncate(props.content || props.htmlContent || '', 'compact')
}

/** Compact one-liners by shape type: (shape, props) => text. */
const SUMMARIES = {
  note: textSummary,
  text: textSummary,
  document: (shape, props) => documentSummary(props),
  primitive(shape, props) {
    return props.label
      ? `${props.geo || 'rectangle'}: "${props.label}"`
      : (props.geo || 'rectangle')
  },
  image(shape, props) {
    const caption = typeof shape.meta?.visualSummary === 'string'
      ? shape.meta.visualSummary.replace(/\s+/g, ' ').trim()
      : ''
    if (caption) return caption.slice(0, 80)
    return props.alt || 'image'
  },
  arrow(shape, props) {
    const { from, to } = arrowBindingIds(props)
    return props.label || (from && to ? '→' : 'arrow')
  },
  line: (shape, props) => (props.spline === 'cubic' ? 'spline' : 'line'),
  frame(shape, props) {
    if (shape.meta?.source?.startsWith('recipe:')) {
      return `Recipe briefing (${shape.meta.source.replace('recipe:', '')})`
    }
    return props.label || 'frame'
  },
  portal: (shape, props) => props.label || 'portal',
  mindnode: (shape, props) => truncate(props.content || '', 'compact') || 'mind-map node',
  computed(shape, props) {
    return props.renderer
      ? `computed (${props.renderer})`
      : 'computed'
  },
}

/**
 * A document by its title, else by its first line: a document with no title
 * that reads "Meeting notes" is "Meeting notes", not "Untitled document"
 * (test run 2026-11-21, B5).
 */
function documentSummary(props) {
  const title = String(props.title || '').trim()
  if (title && title !== 'Untitled') return title
  const body = String(props.content || props.htmlContent || '')
    .replace(/<\/(p|h[1-6]|li|div)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ')
  const firstLine = body.split('\n').map(line => line.replace(/^[#>*\-\s]+/, '').replace(/\s+/g, ' ').trim()).find(Boolean)
  return firstLine ? truncate(firstLine, 'compact') : 'Untitled document'
}

function truncate(text, budget) {
  if (!text) return ''
  const limit = budget === 'compact' ? 80 : budget === 'standard' ? 500 : 2000
  if (text.length <= limit) return text
  return text.slice(0, limit - 1) + '\u2026'
}

function truncateDocument(text, budget) {
  if (!text) return ''
  const limit = budget === 'compact' ? 120 : budget === 'standard' ? 2000 : 8000
  if (text.length <= limit) return text
  return text.slice(0, limit - 1) + '\u2026'
}

function stripHtml(html) {
  if (!html) return ''
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

function pickEdgeSemanticsFromMeta(shape) {
  const meta = shape.meta || {}
  const out = {}
  const semanticType = meta.semanticEdgeType ?? meta.semanticEdge?.type
  if (semanticType != null && String(semanticType).trim()) {
    out.semanticType = String(semanticType).trim().slice(0, 96)
  }
  const rawConf = meta.semanticEdgeConfidence ?? meta.semanticEdge?.confidence
  if (typeof rawConf === 'number' && Number.isFinite(rawConf)) {
    out.confidence = Math.max(0, Math.min(1, rawConf))
  }
  return out
}

function arrowBindingIds(props) {
  const p = props || {}
  const from = p.startBinding?.shapeId ?? p.start?.boundShapeId ?? null
  const to = p.endBinding?.shapeId ?? p.end?.boundShapeId ?? null
  return { from, to }
}

function buildConnectorGraph(shapes) {
  const edges = []
  for (const s of shapes) {
    if (s.type !== 'arrow') continue
    const props = s.props || {}
    const { from, to } = arrowBindingIds(props)
    const edge = {
      id: s.id,
      kind: 'arrow',
      from,
      to,
      label: props.label || null,
    }
    Object.assign(edge, pickEdgeSemanticsFromMeta(s))
    edges.push(edge)
  }
  return edges.length ? { edges } : undefined
}

const MAX_REGION_MEMBERS = 80

function regionMembersOf(shapes, frameId) {
  const ordered = flowOrder(shapes, frameId)
  if (ordered) {
    return [...ordered, ...shapes.filter(s => s.parentId === frameId && !ordered.includes(s))]
  }
  return shapes
    .filter(s => s.parentId === frameId)
    .sort((a, b) => ((a.y ?? 0) - (b.y ?? 0)) || ((a.x ?? 0) - (b.x ?? 0)))
}

function buildRegionGraph(shapes) {
  const frames = shapes.filter(s => s.type === 'frame')
  if (!frames.length) return undefined

  const regions = []
  for (const f of frames) {
    const fprops = f.props || {}
    const meta = f.meta || {}
    const members = regionMembersOf(shapes, f.id)
    const fullCount = members.length
    const truncated = fullCount > MAX_REGION_MEMBERS
    const memberIds = members.slice(0, MAX_REGION_MEMBERS).map(s => s.id)
    const region = {
      id: f.id,
      title: fprops.label || fprops.name || null,
      memberCount: fullCount,
      memberIds,
    }
    if (truncated) region.memberIdsTruncated = true
    const role = meta.regionRole ?? meta.semanticRegion?.role ?? (QUIET_ROLES.has(meta.role) ? null : meta.role)
    if (role != null && String(role).trim()) {
      region.role = String(role).trim().slice(0, 96)
    }
    regions.push(region)
  }
  return { regions }
}

/** A picture's kind from its source: "png" from a data: URL's type or a file name's ending. Never the source itself. */
function imageFormat(src) {
  const data = /^data:image\/([a-z0-9+.-]+)/i.exec(src)
  const ext = data ? data[1] : src.split(/[?#]/)[0].split('.').pop()
  return /^[a-z0-9+]{1,8}$/i.test(ext || '') ? ext.toLowerCase() : ''
}
