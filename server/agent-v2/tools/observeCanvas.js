/**
 * observe_canvas — Re-read the scene graph after mutations.
 *
 * The scene graph is injected at turn start, but it becomes stale
 * after create/update/delete operations. Call this to get fresh state.
 *
 * When { verify: true }, requests a live fingerprint from the client canvas
 * and compares against the server mirror to detect divergence.
 */

import { buildSceneGraph } from '../scene/sceneContract.js'
import {
  partitionShapesByViewport,
  visibilityTagForShape,
} from '../scene/viewportVisibility.js'
import {
  getShapeVerificationStyle,
  hashShapeVerificationPayload,
  shapeVerificationPayload,
} from '../../../src/utils/museShapeFingerprint.js'
import { READABLE_TYPES, readShapeText } from './readShapeContent.js'
import { isUnstartedJournal, readUnstartedJournal, targetId } from './boardJournal.js'
import { HIDDEN_PAGE_ID } from '../../../src/canvas-engine/utils/writtenShapes.js'
import { CANVAS_ICON_VIEWBOX, canvasIconSvgInner } from '../../../src/canvas-engine/icons/canvasIconSet.js'
import { flowOrder } from '../../../src/canvas-engine/layout/flowLayout.js'
import { compactLayoutConfig, compactLayoutItem } from './changeBoardLayout.js'

export const schema = {
  type: 'function',
  function: {
    name: 'observe_canvas',
    description: 'Get a fresh view of the canvas after making changes. Returns all artifacts (notes, documents, images, etc.) with types, positions, content, and spatial relationships. Built parts carry role (page, heading, title, …) and name when they have one; a frame shows fill (its colour, when it has one) and layout (stack, row or grid: an item given that frame as parentId takes its place in the flow); a group shows its label, memberCount and memberIds (its items move together). Call after create/update/delete to verify your work. When `verify: true`, performs a live check against the actual client canvas to confirm mutations landed. NOTE: The canvas scene is already in your system prompt at turn start — do NOT call this just to read the canvas for a conversational response. Only call it to refresh state after mutations or when the system prompt scene was truncated.',
    parameters: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Why you are observing (helps with debugging)' },
        within: { type: 'string', description: 'A page, box or group (its name or id). Returns just its outline: the parts inside it in reading order, nested, with name, role, text, fill and layout and no positions. Much smaller than the whole board; use it to read one page before editing it.' },
        verify: { type: 'boolean', description: 'If true, requests a live fingerprint from the client canvas to confirm mutations actually landed. Use after confirmed: false results.' },
      },
    },
  },
}

/** Items one look can read in full. */
export const MAX_READ_IDS = 10

/**
 * observe_canvas as the lean profiles offer it (src/runtime/em-profiles.js):
 * their one tool for reading the board. It also reads chosen items in full
 * (shapeIds), which read_shape_content does for classic.
 */
export const readSchema = Object.freeze({
  type: 'function',
  function: {
    name: 'observe_canvas',
    description: 'Read the board in words: what the person has on it, how it is arranged, what is on screen and what they selected. The scene in your prompt is this at the start of the turn, so look only when that is not enough or after a change. No arguments: the whole board fresh, with positions, types, role, name, fill and layout, which items are on screen and which are selected; a group lists its label and memberIds. `within`: one page, box or group as an outline. `shapeIds`: those items in full, with text that the scene cuts short (a doc, note or text; `offset` pages through one long item when `hasMore` is true), the whole source of a diagram or SVG graphic, and the SVG of an icon stamp (iconSvg). `verify: true` after a change: a live check that it landed. Asking for the same look again before anything changes returns nothing new.',
    parameters: {
      type: 'object',
      properties: {
        ...schema.function.parameters.properties,
        shapeIds: { type: 'array', items: { type: 'string' }, description: `Up to ${MAX_READ_IDS} item ids to read in full: their whole text, a page or box's outline, any other item's details.` },
        offset: { type: 'number', description: 'With one id in shapeIds: where to start reading a long item (the nextOffset from the last read).' },
      },
    },
  },
})

const OUTLINE_KEYS = ['id', 'name', 'type', 'role', 'fill', 'layout', 'memberCount']
/** Member ids a group row lists; a bigger group says how many it holds. */
export const MAX_GROUP_MEMBER_IDS = 40

/**
 * Group rows say what they hold: their label and the ids of the items in them
 * (direct members, reading order), so Em can name, move, show or ungroup an
 * existing group by its id. The scene rows of other types pass unchanged.
 */
export function withGroupDetails(rows = [], state = null) {
  if (!rows.some((row) => row?.type === 'group')) return rows
  return rows.map((row) => {
    if (row?.type !== 'group') return row
    const members = rows.filter((other) => other?.parentId === row.id).sort((a, b) => (a.y - b.y) || (a.x - b.x))
    const label = state?.shapes?.[row.id]?.props?.label
    return {
      ...row,
      ...(typeof label === 'string' && label.trim() && !row.label ? { label: label.trim() } : {}),
      memberCount: members.length,
      memberIds: members.slice(0, MAX_GROUP_MEMBER_IDS).map((member) => member.id),
      ...(members.length > MAX_GROUP_MEMBER_IDS ? { memberIdsTruncated: true } : {}),
    }
  })
}
export const OUTLINE_TEXT_CHARS = 80

/**
 * One scene row in the outline's words: id, name, type, role, fill, layout
 * and short text. Edit receipts (Em's and over MCP) use the same fields
 * (server/agent-v2/scene/editResult.js), so there is one vocabulary for a part.
 */
export function outlineFields(shape) {
  const out = {}
  for (const key of OUTLINE_KEYS) if (shape[key] != null && shape[key] !== '') out[key] = shape[key]
  const text = String(shape.content ?? shape.label ?? '').replace(/\s+/g, ' ').trim()
  if (text && text !== out.name && !(shape.type === 'frame' && text === 'Frame')) {
    out.text = text.length > OUTLINE_TEXT_CHARS ? `${text.slice(0, OUTLINE_TEXT_CHARS - 1)}…` : text
  }
  return out
}

/**
 * One page or box as a nested outline (A6-585 phase 3c): what is in it, in
 * reading/flow order, by meaning only. Positions and type styling are left out;
 * observe_canvas without `within` still has them. When `rawShapes` is passed,
 * layout frames carry their compact `layoutConfig` and flow children carry
 * non-default `layoutItem` fields.
 */
export function attachOutlineLayout(out, raw) {
  if (!raw?.props) return
  if (raw.type === 'frame' && raw.props.layout) {
    const cfg = compactLayoutConfig(raw.props.layout)
    if (cfg) out.layoutConfig = cfg
  }
  if (raw.props.layoutItem) {
    const item = compactLayoutItem(raw.props.layoutItem)
    if (item) out.layoutItem = item
  }
}

function orderedOutlineChildren(direct, rawList, raw, shapeId) {
  if (rawList && raw?.type === 'frame' && raw.props?.layout) {
    const orderedIds = (flowOrder(rawList, shapeId) || []).map((s) => s.id)
    if (orderedIds.length) {
      return [
        ...orderedIds.map((id) => direct.find((k) => k.id === id)).filter(Boolean),
        ...direct.filter((k) => !orderedIds.includes(k.id)),
      ]
    }
  }
  return [...direct].sort((a, b) => (a.y - b.y) || (a.x - b.x))
}

function outlineOf(shapes, rootId, rawShapes = null) {
  const byParent = new Map()
  for (const shape of shapes) {
    if (!shape.parentId) continue
    if (!byParent.has(shape.parentId)) byParent.set(shape.parentId, [])
    byParent.get(shape.parentId).push(shape)
  }
  const rawList = rawShapes ? Object.values(rawShapes) : null
  let count = 0
  const node = (shape) => {
    count += 1
    const out = outlineFields(shape)
    const raw = rawShapes?.[shape.id]
    attachOutlineLayout(out, raw)
    const kids = orderedOutlineChildren(byParent.get(shape.id) || [], rawList, raw, shape.id)
    if (kids.length) out.children = kids.map(node)
    return out
  }
  const root = shapes.find(shape => shape.id === rootId)
  if (!root) return null
  const tree = node(root)
  return { outline: tree, count }
}

/**
 * An item that is not on the page in view: the board journal (kept off the
 * canvas, on a hidden page) or an item on another page. Its text reads the
 * same; anything else says where it is instead of "not on the board".
 */
function readOffPage(id, shape, paged) {
  const where = shape.pageId === HIDDEN_PAGE_ID ? 'kept off the canvas' : 'on another page'
  if (!READABLE_TYPES.includes(shape.type)) return { id, type: shape.type, where, error: `${id} is ${where}; only its text can be read from here` }
  const { shapeId: _id, ...text } = readShapeText(shape, { ...paged, shown: true })
  const title = typeof shape.props?.title === 'string' && shape.props.title.trim() ? { title: shape.props.title.trim() } : {}
  return { id, type: shape.type, where, ...title, ...text }
}

const roundedSide = (value, fallback) => Math.round(Number.isFinite(value) ? value : fallback)
const attr = (value) => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** A computed item's renderer (Mermaid or SVG), size and render error, beside its full source. */
function computedFields(shape) {
  if (shape.type !== 'computed') return {}
  const props = shape.props || {}
  return {
    renderer: props.renderer || 'mermaid',
    w: roundedSide(shape.w, 0),
    h: roundedSide(shape.h, 0),
    ...(props.renderError ? { renderError: String(props.renderError) } : {}),
  }
}

const isIconStamp = (shape) => shape.type === 'primitive' && shape.props?.geo === 'icon'

/**
 * The colour an icon stamp is drawn in, picked as PrimitiveShape.jsx picks it:
 * only a missing fill takes the default blue; null, '', 'none' or
 * 'transparent' means no fill, so the stroke (else ink) colours the icon.
 */
function iconColorOf(props) {
  const fill = props.fill === undefined ? '#6E9AC9' : props.fill
  const stroke = props.stroke || 'none'
  const noFill = !fill || fill === 'none' || fill === 'transparent'
  if (!noFill) return fill
  return stroke !== 'none' && stroke !== 'transparent' ? stroke : '#2A2928'
}

/** PrimitiveShape.jsx draws a stamp's icon at 0.78 of its short side, centred. */
const ICON_STAMP_SCALE = 0.78
const ICON_STAMP_SIDE = Number((CANVAS_ICON_VIEWBOX / ICON_STAMP_SCALE).toFixed(2))
const ICON_STAMP_PAD = Number(((ICON_STAMP_SIDE - CANVAS_ICON_VIEWBOX) / 2).toFixed(2))
/** The Lucide 24×24 grid padded so the graphic draws as large as the stamp did. */
const ICON_STAMP_VIEWBOX = `${-ICON_STAMP_PAD} ${-ICON_STAMP_PAD} ${ICON_STAMP_SIDE} ${ICON_STAMP_SIDE}`

/**
 * An icon stamp as ready-to-edit SVG markup: the exact Lucide paths it draws,
 * so Em can start an "svg" item from it and change the paths. The paths keep
 * Lucide's 24×24 coordinates; the padded viewBox keeps the stamp's visual size.
 */
export function iconSvgOf(shape) {
  const props = shape.props || {}
  const inner = canvasIconSvgInner(props.icon)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${roundedSide(shape.w, 80)}" height="${roundedSide(shape.h, 80)}" viewBox="${ICON_STAMP_VIEWBOX}" fill="none" stroke="${attr(iconColorOf(props))}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`
}

/** Items in full, where `journal` names the board's journal, started or not. */
async function readNamedItems(named, args, state, scene, ctx) {
  const shapes = state?.shapes
  const answer = readItems(named.map((id) => targetId(shapes, id)), args, state, scene)
  const at = answer.items.findIndex((item) => isUnstartedJournal(shapes, item.id))
  if (at >= 0) answer.items[at] = { id: answer.items[at].id, ...await readUnstartedJournal(ctx) }
  return answer
}

/** Items in full: text items read like read_shape_content, pages and boxes as outlines. */
function readItems(ids, args, state, scene) {
  const all = scene.shapes || []
  const paged = ids.length === 1 ? { offset: args.offset, limit: args.limit } : {}
  const items = ids.slice(0, MAX_READ_IDS).map((id) => {
    const shape = state?.shapes?.[id]
    const row = all.find((s) => s.id === id)
    if (shape && !row) return readOffPage(id, shape, paged)
    if (!shape) return { id, error: 'not on the board' }
    if (shape.type === 'frame' || shape.type === 'group') return { id, ...outlineOf(all, id, state?.shapes) }
    if (READABLE_TYPES.includes(shape.type)) {
      const { shapeId: _id, ...text } = readShapeText(shape, { ...paged, shown: true })
      return { id, ...outlineFields(row), ...text, ...computedFields(shape) }
    }
    if (isIconStamp(shape)) return { ...row, iconSvg: iconSvgOf(shape) }
    return row
  })
  return {
    items,
    ...(ids.length > MAX_READ_IDS ? { note: `Read the first ${MAX_READ_IDS} of ${ids.length}; ask again for the rest.` } : {}),
  }
}

function readWithinContainer(withinId, scene, state) {
  const all = scene.shapes || []
  const target = all.find(shape => shape.id === withinId)
  if (!target) return { error: `Nothing on the board is named "${withinId}". Call observe_canvas without within to see the board.`, code: 'not_found' }
  if (target.type !== 'frame' && target.type !== 'group') return { error: `"${withinId}" is a ${target.type}, not a page, box or group. Its details are in observe_canvas without within.`, code: 'not_a_container' }
  return { within: target.id, ...outlineOf(all, target.id, state?.shapes) }
}

export async function handler(args = {}, ctx) {
  args = args || {}
  const state = ctx.getStoreState ? ctx.getStoreState() : null
  const scene = state ? buildSceneGraph(state) : null
  if (!scene) return { error: 'No canvas state available' }
  scene.shapes = withGroupDetails(scene.shapes, state)

  // One id sent as a plain string is read like a list of one.
  const ids = [args.shapeIds].flat().filter((id) => typeof id === 'string' && id)
  if (ids.length) return readNamedItems(ids, args, state, scene, ctx)

  if (typeof args.within === 'string' && args.within.trim()) {
    return readWithinContainer(args.within, scene, state)
  }

  const shapes = scene.shapes || []
  const viewport = ctx.viewport || null
  const visibility = viewport
    ? (() => {
      const { onScreen, offScreen } = partitionShapesByViewport(shapes, viewport)
      return {
        onScreenIds: onScreen.map((s) => s.id).filter(Boolean),
        offScreenIds: offScreen.map((s) => s.id).filter(Boolean),
        shapes: shapes.map((s) => ({
          id: s.id,
          visibility: visibilityTagForShape(s, viewport),
        })),
      }
    })()
    : null

  const baseResult = {
    shapeCount: scene.shapeCount,
    page: scene.page?.name,
    shapes,
    ...(scene.selection?.length ? { selected: scene.selection } : {}),
    ...(visibility ? { viewportVisibility: visibility } : {}),
  }

  if (!args.verify || !ctx.requestFingerprint) {
    return baseResult
  }

  // Live verification: request fingerprints from client for modified shapes
  const modifiedIds = ctx.getModifiedShapeIds?.() || []
  if (modifiedIds.length === 0) {
    return { ...baseResult, verification: { status: 'no_mutations_tracked' } }
  }

  try {
    const clientFingerprints = await ctx.requestFingerprint(modifiedIds)
    if (!clientFingerprints) {
      return { ...baseResult, verification: { status: 'client_unavailable' } }
    }

    // Compare client fingerprints against server mirror
    const state = ctx.getStoreState()
    const verified = []
    const diverged = []
    const differences = []
    const missing = []

    for (const cf of clientFingerprints) {
      const mirrorShape = state?.shapes?.[cf.id]
      if (!mirrorShape) {
        // Shape exists on client but not in mirror (unexpected)
        verified.push(cf.id)
        continue
      }
      const mirrorHash = hashShapeKey(mirrorShape)
      if (cf.h === mirrorHash) {
        verified.push(cf.id)
      } else {
        diverged.push(cf.id)
        differences.push({
          id: cf.id,
          expectedStyle: getShapeVerificationStyle(mirrorShape),
          actualStyle: cf.style || {},
        })
      }
    }

    // Check for shapes in modifiedIds that client didn't report
    const clientIds = new Set(clientFingerprints.map(f => f.id))
    for (const id of modifiedIds) {
      if (!clientIds.has(id)) {
        missing.push(id)
      }
    }

    return {
      ...baseResult,
      verification: {
        status: diverged.length === 0 && missing.length === 0 ? 'all_confirmed' : 'divergence_detected',
        verified,
        diverged,
        missing,
        differences,
      },
    }
  } catch (err) {
    console.error('[observe_canvas] Verification failed:', err.message)
    return { ...baseResult, verification: { status: 'error', message: err.message } }
  }
}

/**
 * Compute a fast content hash for a shape's key semantic properties.
 * Used both server-side (mirror comparison) and should match the client's algorithm.
 */
export function hashShapeKey(shape) {
  return hashShapeVerificationPayload(shapeVerificationPayload(shape))
}
