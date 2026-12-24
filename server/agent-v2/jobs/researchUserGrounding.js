/**
 * User grounding for durable research jobs (A6-371).
 *
 * Captures the user's own board + memory material at enqueue time and freezes it
 * on the job record so synthesis can respect private definitions (e.g. "Atlas")
 * over public-web meanings of the same name.
 *
 * Deliberately separate from `topic` / `focusAreas` / `searchSubject` — those feed
 * web search. Stuffing a fidelity brief into `topic` corrupts queries via
 * `deriveSearchSubject`; this field never enters that path.
 *
 * Distinct from `job.meta.grounding` (web-retrieval diagnostics in emJobStepLogic).
 */

import { buildMemoryContext } from '../memory/contextBuilder.js'
import { buildSceneGraph } from '../scene/sceneContract.js'

/** Soft ceiling for the whole grounding block (~1k tokens). Leaves headroom for web excerpts. */
export const USER_GROUNDING_CHAR_BUDGET = 4000

/** Per focused-shape content cap — mirrors em-v2 Tier-1 CONTENT_CAP. */
const FOCUSED_SHAPE_CONTENT_CAP = 3000

/** Compact preview for non-focused shapes in the board overview. */
const OVERVIEW_PREVIEW_CHARS = 80
const OVERVIEW_MAX_ENTRIES = 24

/**
 * Explicit instruction injected wherever the writer/planner sees user grounding.
 * Keep this string stable — evals and prompt tests assert on it.
 */
export const USER_DEFINITION_WINS_INSTRUCTION = `USER DEFINITIONS WIN:
- The block below is the user's own material from their board and memory, frozen when this research job started.
- Where the user's material defines a term, system, product, or concept, that definition is authoritative. Do not silently substitute a public or web meaning for the user's private one.
- If web sources use the same name differently, say so explicitly (e.g. "On the open web, X often means …; in the user's system, X means …") rather than quietly picking one.
- The thesis of this report MUST be consistent with how the user describes their own system. Do not recenter the argument on a generic public definition.`

/**
 * Priority-ordered sections for the grounding block (highest first).
 * When over budget, lower-priority sections are dropped whole — never mid-definition.
 */
export const GROUNDING_SECTION_PRIORITY = [
  'focused_canvas',
  'memory_facts',
  'agent_notes',
  'conversation',
  'board_overview',
]

/**
 * Apply a char budget by including whole sections top-down until the cap is hit.
 * Mirrors `formatMemoryForPrompt`'s section-drop behaviour (whole sections, top-down).
 *
 * @param {Array<{ id: string, heading: string, body: string }>} sections
 * @param {number} [budget]
 * @returns {{ text: string, included: string[], dropped: string[], chars: number }}
 */
export function applyGroundingBudget(sections, budget = USER_GROUNDING_CHAR_BUDGET) {
  const included = []
  const dropped = []
  let totalChars = 0
  const parts = []

  for (const section of sections) {
    if (!section?.body?.trim()) {
      dropped.push(section?.id || 'empty')
      continue
    }
    const block = `## ${section.heading}\n${section.body.trim()}`
    const size = block.length + 2
    if (totalChars + size > budget && parts.length > 0) {
      dropped.push(section.id)
      continue
    }
    // First section always included even if over budget — truncate its body at a word boundary
    // so we never return an empty block when only oversized focused content exists.
    if (totalChars + size > budget && parts.length === 0) {
      const heading = `## ${section.heading}\n`
      const room = Math.max(80, budget - heading.length - 1)
      const truncated = truncateAtWordBoundary(section.body.trim(), room)
      parts.push(`${heading}${truncated}`)
      included.push(section.id)
      totalChars = parts[0].length
      continue
    }
    parts.push(block)
    included.push(section.id)
    totalChars += size
  }

  return {
    text: parts.join('\n\n'),
    included,
    dropped,
    chars: totalChars,
  }
}

function truncateAtWordBoundary(text, max) {
  const s = String(text || '').trim()
  if (s.length <= max) return s
  const cut = s.slice(0, max)
  const lastSpace = cut.lastIndexOf(' ')
  const base = lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut
  return `${base.replace(/[\s,;:.—-]+$/, '')}…`
}

/**
 * Build ordered section objects from raw capture inputs (no I/O).
 */
export function buildGroundingSections({
  focusedCanvas = '',
  memoryFacts = '',
  agentNotes = '',
  conversation = '',
  boardOverview = '',
} = {}) {
  return [
    { id: 'focused_canvas', heading: "User's board (focused / selected)", body: focusedCanvas },
    { id: 'memory_facts', heading: 'Memory facts (identity, preferences, goals)', body: memoryFacts },
    { id: 'agent_notes', heading: 'Working notes', body: agentNotes },
    { id: 'conversation', heading: 'Recent conversation', body: conversation },
    { id: 'board_overview', heading: 'Board overview (other artifacts)', body: boardOverview },
  ]
}

/**
 * Assemble a persisted userGrounding record from section bodies.
 *
 * @returns {{ text: string, included: string[], dropped: string[], chars: number, charBudget: number, capturedAt: string } | null}
 */
export function assembleUserGrounding(sectionBodies, { capturedAt = new Date().toISOString() } = {}) {
  const sections = buildGroundingSections(sectionBodies)
  const budgeted = applyGroundingBudget(sections)
  if (!budgeted.text.trim()) return null
  return {
    text: budgeted.text,
    included: budgeted.included,
    dropped: budgeted.dropped,
    chars: budgeted.chars,
    charBudget: USER_GROUNDING_CHAR_BUDGET,
    capturedAt,
  }
}

/**
 * Format the job's userGrounding for planner/writer prompts.
 * Returns empty string when absent (legacy jobs / empty capture).
 */
export function formatUserGroundingForPrompt(userGrounding) {
  const text = typeof userGrounding === 'string'
    ? userGrounding.trim()
    : String(userGrounding?.text || '').trim()
  if (!text) return ''
  return `${USER_DEFINITION_WINS_INSTRUCTION}\n\n${text}`
}

function shapeContent(shape) {
  if (!shape || typeof shape !== 'object') return ''
  const props = shape.props && typeof shape.props === 'object' ? shape.props : {}
  const raw =
    shape.content
    || shape.contentPreview
    || props.content
    || props.text
    || shape.title
    || props.title
    || shape.label
    || props.label
    || shape.visualSummary
    || ''
  return String(raw).replace(/\s+/g, ' ').trim()
}

/**
 * Extract focused + overview canvas text from a store-state snapshot.
 */
export function extractCanvasGroundingFromStoreState(storeState) {
  if (!storeState || typeof storeState !== 'object') {
    return { focusedCanvas: '', boardOverview: '' }
  }

  let scene
  try {
    scene = buildSceneGraph(storeState, { budget: 'standard' })
  } catch {
    return { focusedCanvas: '', boardOverview: '' }
  }

  const allShapes = scene.shapes || []
  const selectedIds = new Set([
    ...(scene.selection || []),
    ...(scene.selectedShapes || []).map((s) => s?.id).filter(Boolean),
  ])

  const focused = []
  const overview = []

  for (const shape of allShapes) {
    const content = shapeContent(shape)
    const isFocused = selectedIds.has(shape.id)
    if (isFocused && content) {
      const body = content.length > FOCUSED_SHAPE_CONTENT_CAP
        ? `${content.slice(0, FOCUSED_SHAPE_CONTENT_CAP)}…`
        : content
      focused.push(`[${shape.type}] ${body}`)
    } else if (content) {
      overview.push(`${shape.id} [${shape.type}] "${content.slice(0, OVERVIEW_PREVIEW_CHARS)}"`)
    } else {
      overview.push(`${shape.id} [${shape.type}]`)
    }
  }

  // If nothing is selected, promote the richest text shapes into focused (up to 3)
  // so an unfocused board still contributes definitions rather than only 80-char previews.
  if (!focused.length) {
    const rich = allShapes
      .map((s) => ({ s, content: shapeContent(s) }))
      .filter((x) => x.content.length >= 40)
      .sort((a, b) => b.content.length - a.content.length)
      .slice(0, 3)
    for (const { s, content } of rich) {
      const body = content.length > FOCUSED_SHAPE_CONTENT_CAP
        ? `${content.slice(0, FOCUSED_SHAPE_CONTENT_CAP)}…`
        : content
      focused.push(`[${s.type}] ${body}`)
    }
  }

  return {
    focusedCanvas: focused.join('\n\n'),
    boardOverview: overview.slice(0, OVERVIEW_MAX_ENTRIES).join('\n'),
  }
}

/**
 * Extract memory sections useful for research fidelity (not the full chat memory dump).
 */
export function extractMemoryGroundingSections(memCtx) {
  if (!memCtx || typeof memCtx !== 'object') {
    return { memoryFacts: '', agentNotes: '', conversation: '' }
  }
  return {
    memoryFacts: [memCtx.identity, memCtx.reminders].filter(Boolean).join('\n') || '',
    agentNotes: memCtx.agentNotes || '',
    conversation: memCtx.conversationSummary || '',
  }
}

/**
 * Capture user grounding from the tool execution context at enqueue time.
 * Never throws — returns null when nothing useful is available.
 *
 * @param {object} ctx - Em tool ctx (surfaceStore, getStoreState, userId, surfaceId, …)
 */
export async function captureResearchUserGrounding(ctx = {}) {
  try {
    const sectionBodies = {
      focusedCanvas: '',
      memoryFacts: '',
      agentNotes: '',
      conversation: '',
      boardOverview: '',
    }

    if (typeof ctx.getStoreState === 'function') {
      try {
        const storeState = ctx.getStoreState()
        const canvas = extractCanvasGroundingFromStoreState(storeState)
        sectionBodies.focusedCanvas = canvas.focusedCanvas
        sectionBodies.boardOverview = canvas.boardOverview
      } catch {
        // Canvas snapshot is best-effort.
      }
    }

    if (ctx.surfaceStore && ctx.userId && ctx.surfaceId) {
      try {
        const memCtx = await buildMemoryContext({
          surfaceStore: ctx.surfaceStore,
          userId: ctx.userId,
          surfaceId: ctx.surfaceId,
          budget: 'standard',
          skipConversationSummary: false,
          includeCanvasEvolution: false,
        })
        const mem = extractMemoryGroundingSections(memCtx)
        sectionBodies.memoryFacts = mem.memoryFacts
        sectionBodies.agentNotes = mem.agentNotes
        sectionBodies.conversation = mem.conversation
      } catch {
        // Memory is best-effort; board text alone is still valuable.
      }
    }

    return assembleUserGrounding(sectionBodies)
  } catch {
    return null
  }
}
