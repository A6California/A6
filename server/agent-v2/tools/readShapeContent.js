/**
 * read_shape_content — Retrieve full text/html content from a canvas shape.
 *
 * Purpose:
 * - Scene previews are intentionally compressed for token budget.
 * - This tool gives the model full-fidelity shape content on demand.
 * - Supports pagination for very large documents.
 */
import { isHtmlBody, shownLines } from '../../../src/utils/shownText.js'
import { isUnstartedJournal, readUnstartedJournal, targetId } from './boardJournal.js'
import { richCardMarkdownForShape } from '../../../src/canvas-engine/utils/richCardMarkdown.js'

const DEFAULT_LIMIT = 6000
const MAX_LIMIT = 20000

export const schema = {
  type: 'function',
  function: {
    name: 'read_shape_content',
    description: 'Read full content from a document, note, text, mind-map node, or computed object on the board. Use this when contentPreview is truncated or when the user asks about exact wording or source in a specific artifact. If shapeId is omitted, reads from the currently selected item.',
    parameters: {
      type: 'object',
      properties: {
        shapeId: {
          type: 'string',
          description: 'Internal ID of the item to read (from scene graph). Optional when the user is clearly referring to selected/pointed-at content.',
        },
        offset: {
          type: 'number',
          description: 'Character offset for pagination (default: 0).',
        },
        limit: {
          type: 'number',
          description: `Max characters to return per call (default: ${DEFAULT_LIMIT}, max: ${MAX_LIMIT}).`,
        },
      },
    },
  },
}

export async function handler(args, ctx) {
  const state = ctx.getStoreState?.()
  if (!state?.shapes) return { error: 'No canvas state available' }

  const selectedIds = Array.isArray(state.selectedIds) ? state.selectedIds : []
  const selectedFromSet = state.selectedIds instanceof Set ? Array.from(state.selectedIds) : []
  const allSelectedIds = selectedIds.length ? selectedIds : selectedFromSet

  const requestedShapeId = args?.shapeId || allSelectedIds[0]
  if (!requestedShapeId) {
    return { error: 'No shapeId provided and no selected shape available' }
  }

  if (isUnstartedJournal(state.shapes, requestedShapeId)) return { shapeId: requestedShapeId, ...await readUnstartedJournal(ctx) }

  const shape = state.shapes[targetId(state.shapes, requestedShapeId)]
  if (!shape) return { error: `Shape ${requestedShapeId} not found on the canvas` }

  const read = readShapeText(shape, args || {})
  if (read.error) return read
  return {
    ...read,
    ...(shape.meta?.gridAddress ? { gridRef: shape.meta.gridAddress } : {}),
    ...(allSelectedIds.length > 1 && !args?.shapeId
      ? { note: `Multiple shapes selected. Returned first selected shape: ${requestedShapeId}.` }
      : {}),
  }
}

/** Item types whose full text can be read (and paged). */
export const READABLE_TYPES = Object.freeze(['document', 'note', 'text', 'text-document', 'mindnode', 'computed'])

/**
 * The stored rich body, or with `shown` (lean) the words as shown: the view
 * change_board searches and canvas_bash shows (src/utils/shownText.js).
 */
function readBody(shape, shown) {
  const props = shape.props || {}
  const stored = typeof props.htmlContent === 'string' && props.htmlContent
    ? props.htmlContent
    : (shape.type === 'document' && typeof props.content === 'string' ? props.content : '')
  if (!shown || !isHtmlBody(stored)) return { html: stored, shownText: '' }
  const cardMarkdown = richCardMarkdownForShape(shape)
  return { html: '', shownText: cardMarkdown || shownLines(stored).join('\n') }
}

/**
 * One item's full text, paged by offset and limit. observe_canvas with
 * shapeIds (the lean profiles' one way to read) uses the same reading.
 */
export function readShapeText(shape, { offset: rawOffset, limit: rawLimit, shown = false } = {}) {
  if (!READABLE_TYPES.includes(shape.type)) {
    return {
      error: `Shape ${shape.id} is type "${shape.type}". read_shape_content only supports document/note/text/mindnode/computed.`,
    }
  }

  const offset = clampInt(rawOffset, 0, Number.MAX_SAFE_INTEGER, 0)
  const limit = clampInt(rawLimit, 1, MAX_LIMIT, DEFAULT_LIMIT)
  const props = shape.props || {}

  const { html, shownText } = readBody(shape, shown)
  const computedSource = shape.type === 'computed' ? String(props.source || '') : ''
  const plainText = html
    ? stripHtml(html)
    : (shownText || computedSource || String(props.content || ''))
  const sourceLength = html ? html.length : plainText.length
  const source = html || plainText
  const chunk = source.slice(offset, offset + limit)
  const nextOffset = offset + chunk.length
  const hasMore = nextOffset < source.length

  return {
    shapeId: shape.id,
    type: shape.type,
    title: shape.type === 'document' ? (props.title || null) : null,
    format: html ? 'html' : 'text',
    totalChars: sourceLength,
    offset,
    returnedChars: chunk.length,
    hasMore,
    nextOffset: hasMore ? nextOffset : null,
    content: chunk,
    ...(shape.type === 'computed' ? {
      renderer: props.renderer || null,
      rendererVersion: props.rendererVersion || null,
      hasOutput: Boolean(props.lastGoodOutput || props.lastGoodOutputHash),
      outputAvailable: Boolean(props.lastGoodOutput),
      sourceRevision: props.sourceRevision ?? (props.source ? 1 : 0),
      renderedRevision: props.renderedRevision ?? null,
      outputHash: props.lastGoodOutputHash || null,
      renderError: props.renderError || null,
    } : {}),
  }
}

function stripHtml(html) {
  if (!html) return ''
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.floor(n)))
}
