/**
 * find_text_anchors — Measure exact page-space coordinates for phrases inside a
 * rendered text, note, card, or document shape via the browser DOM (falling back
 * to deterministic text-offset estimates when no live DOM answers).
 *
 * Returns ready-to-use `leftAnchor`, `rightAnchor`, and `interiorAnchor` /
 * `interiorEndAnchor` objects for precision `change_board` `connect` callouts.
 */

import { estimateTextAnchors } from '../../../src/canvas-engine/utils/measureTextAnchors.js'

const TEXT_ANCHOR_TYPES = new Set(['text', 'note', 'document', 'text-document'])

export const schema = {
  type: 'function',
  function: {
    name: 'find_text_anchors',
    description: 'Measure exact page-space coordinates and ready-to-use typographic anchors (`wordAnchors: { left, right, lastLineRight, top, bottom }` plus box-edge `leftAnchor`/`rightAnchor`) for phrases inside a text, note, card, or document item. Call this before placing marginalia notes and leader lines/arrows so each pointer lands cleanly at the word edge without obstructing glyphs.',
    parameters: {
      type: 'object',
      properties: {
        shapeId: { type: 'string', description: 'ID of the text, note, card, or document item.' },
        phrases: {
          type: 'array',
          description: 'Phrases to locate (strings or { phrase, occurrence } objects, max 20).',
          items: {
            oneOf: [
              { type: 'string' },
              {
                type: 'object',
                properties: {
                  phrase: { type: 'string' },
                  occurrence: { type: 'number', description: '1-based occurrence (default 1).' },
                },
                required: ['phrase'],
              },
            ],
          },
        },
      },
      required: ['shapeId', 'phrases'],
    },
  },
}

function normalizePhraseList(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item) => {
      if (typeof item === 'string') return item.trim() ? { phrase: item.trim(), occurrence: 1 } : null
      if (!item || typeof item !== 'object') return null
      const phrase = String(item.phrase ?? item.text ?? '').trim()
      if (!phrase) return null
      const occurrence = Number.isInteger(item.occurrence) && item.occurrence >= 1 ? item.occurrence : 1
      return { phrase, occurrence }
    })
    .filter(Boolean)
    .slice(0, 20)
}

function arrowEndId(props, key, legacy) {
  return props[key]?.shapeId || props[legacy]?.boundShapeId || null
}

function summarizeArrow(shape, shapeId) {
  if (shape?.type !== 'arrow') return null
  const props = shape.props || {}
  const from = arrowEndId(props, 'startBinding', 'start')
  const to = arrowEndId(props, 'endBinding', 'end')
  if (from !== shapeId && to !== shapeId) return null
  const fromAnchor = props.startBinding?.anchor
  const toAnchor = props.endBinding?.anchor
  return {
    id: shape.id,
    from,
    to,
    ...(fromAnchor ? { fromAnchor } : {}),
    ...(toAnchor ? { toAnchor } : {}),
  }
}

function connectedArrowsFor(shapes, shapeId) {
  return Object.values(shapes || {})
    .map((s) => summarizeArrow(s, shapeId))
    .filter(Boolean)
}

async function fetchAnchors(shape, queries, ctx) {
  const bridgeFn = ctx.clientBridge?.measureTextAnchors
  const measured = typeof bridgeFn === 'function'
    ? await bridgeFn(shape.id, queries).catch(() => null)
    : null
  return measured && Array.isArray(measured.anchors)
    ? measured
    : estimateTextAnchors(shape, queries)
}

export async function handler(args, ctx) {
  const shapes = ctx.getStoreState?.()?.shapes
  const shape = shapes?.[args.shapeId]
  if (!shape) return { error: `Shape ${args.shapeId} not found on the canvas` }
  if (!TEXT_ANCHOR_TYPES.has(shape.type)) {
    return { error: `${args.shapeId} is ${shape.type}, not a text, note, or document item` }
  }

  const queries = normalizePhraseList(args.phrases)
  if (!queries.length) return { error: 'Provide at least one phrase to locate' }

  const result = await fetchAnchors(shape, queries, ctx)
  if (result.anchors.length) {
    ctx.visualAnchors = [...(ctx.visualAnchors || []), ...result.anchors]
  }
  const connectedArrows = connectedArrowsFor(shapes, shape.id)

  return {
    shapeId: shape.id,
    shapeBounds: result.shapeBounds,
    source: result.source,
    count: result.anchors.length,
    anchors: result.anchors,
    ...(connectedArrows.length ? { connectedArrows } : {}),
    ...(result.missing?.length ? { missing: result.missing } : {}),
  }
}
