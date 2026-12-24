/**
 * buildResearchArtifact.js
 *
 * Skill: canvas presentation for background research jobs.
 *
 * **One job produces one document shape.** The report carries its own header — title,
 * dateline, body, sources — inside the HTML, the way a paper does.
 *
 * The previous artifact emitted four shapes (frame, 40px title text, subtitle text, document)
 * and printed the headline three times: once as the frame label, once as the canvas text, and
 * once as the document's own title row. It also cut the subtitle mid-word at 60 characters.
 * Collapsing to a single shape fixes both and makes the report draggable as one object.
 */

import { randomUUID } from 'crypto'
import { sanitizeResearchHtml, truncateAtWord } from '../capabilities/research.js'
import {
  researchJobPlacementSlot,
  resolveDocumentPlacement,
} from '../tools/placement/resolveDocumentPlacement.js'

// ── Canvas dimensions ─────────────────────────────────────────────────────────

const A4_W = 794   // A4 at 96 dpi (full scale)
const A4_H = 1123

// ── Palette ───────────────────────────────────────────────────────────────────

const DOC_BACKGROUND = '#FBF8F4'   // warm paper

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Build canvas ops from synthesized research sections.
 *
 * @param {Array<{kind: string, title?: string, html?: string, text?: string}>} sections
 * @param {{
 *   jobId?: string,
 *   title?: string,
 *   topic?: string,
 *   outputStyle?: string,
 *   queryCount?: number,
 *   timestamp?: number|string,
 *   allowedUrls?: string[],
 *   viewportCenter?: {x: number, y: number} | null,
 *   placementContext?: object | null,
 * }} ctx
 * @returns {import('../../types').CanvasOp[]}
 */
function resolveArtifactPlacement(placementContext, viewportCenter, jobId) {
  const placementCtx = placementContext && typeof placementContext === 'object'
    ? { ...placementContext, viewportCenter: placementContext.viewportCenter || viewportCenter }
    : { viewportCenter }
  const hasOccupied = Array.isArray(placementCtx.occupied) && placementCtx.occupied.length > 0
  return resolveDocumentPlacement(
    placementCtx,
    { w: A4_W, h: A4_H },
    {
      occupied: placementCtx.occupied,
      // On an occupied board, always pick the nearest open space near the view
      // instead of offsetting by a jobId hash (per-board queueing + live
      // delivery re-check prevent collisions between sequential jobs).
      jobSlot: hasOccupied ? 0 : researchJobPlacementSlot(jobId),
    }
  )
}

export function buildResearchArtifact(
  sections,
  {
    jobId = '',
    title = '',
    topic = '',
    allowedUrls = [],
    viewportCenter = null,
    placementContext = null,
  } = {}
) {
  const doc = sections.find((s) => s.kind === 'document')
  if (!doc) return []

  const resolved = resolveArtifactPlacement(placementContext, viewportCenter, jobId)

  // props.title is the 12px chrome label above the card (shape identity, visual anchors,
  // recent-work list) — not a visual heading. The headline the reader sees is the <h1>
  // inside the document body.
  const shapeTitle = truncateAtWord(String(doc.title || title || topic || 'Research'), 200)

  const html = sanitizeResearchHtml(String(doc.html || ''), allowedUrls).slice(0, 50_000)

  return [
    {
      opId: randomUUID(),
      actionType: 'create',
      params: {
        type: 'document',
        config: {
          id: randomUUID(),
          x: resolved.x,
          y: resolved.y,
          w: A4_W,
          h: A4_H,
          title: shapeTitle,
          content: html,
          background: DOC_BACKGROUND,
          meta: {
            a6Kind: 'research-report',
            jobId: jobId || undefined,
            placementSource: resolved.source,
          },
        },
      },
    },
  ]
}
