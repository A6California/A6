/**
 * execute_canvas_program — run a constrained, deterministic canvas program.
 *
 * This is the high-autonomy path for compound canvas work. The model provides
 * intent/content in a validated AST; code resolves geometry and executes a batch.
 */

import { RECIPE_INPUTS_HELP } from '../layout/recipes/index.js'
import { compileCanvasProgram, NON_CONTENT_OCCUPANCY_TYPES } from '../canvas-program/compile.js'
import { openRouterKeyFromCtx } from '../../account/openRouterKeyHelpers.js'
import { consumeVisualReviewBudget, layoutGeometryFacts, reconcileReviewWithGeometry, releaseVisualReviewBudget, reviewedBoard, runVisualLayoutReview } from '../layout/visualReview.js'
import { lockedLines, lockedOut, lockedWords } from './change-board/lockedItems.js'
import { rectsIntersect } from './placement/geometry.js'
import { getBuiltInStyleCard, listStyleCards, readStyleCard } from '../../../src/vault/styles.js'
import { DEFAULT_STYLE_ID } from '../style/defaultStyleCard.js'
import { illustrateProgram } from '../style/illustrate.js'
import { styleCheckSummary } from '../layout/styleCheck.js'
import { describeStyleCard } from '../style/styleCard.js'
import { referenceImageUrls } from './styleCards.js'
import {
  FAST_VISUAL_CAPTURE_TIMEOUT_MS,
  FAST_VISUAL_TARGET_MS,
  FAST_VISUAL_TIMEOUT_MS,
  applyVisualConfirmationConfidenceFloor,
  runFastVisualVerification,
} from '../verification/fastVisualVerification.js'

const NOTE_GROUP_VISUAL_EXPECTATION =
  'The sticky notes sit in open canvas space as a readable grid and do not substantially overlap images or other existing content.'
const LAYOUT_REVISION_MAX_ATTEMPTS = 3

export const schema = {
  type: 'function',
  function: {
    name: 'execute_canvas_program',
    description: `Execute a constrained canvas program for compound canvas mutations.
Use it for multi-artifact layout work that would otherwise take many single-item changes.

Supported operations:
- createNotesAroundAnchors: create note grids around heading/image anchors. Use layout.side for below/above/right/left. A6 packs into the closest collision-free region using existing scene occupancy — it will not silently cover images/notes. Compound note groups also get a post-commit overlap check; if that check mismatches, confirmed is false and you must not claim an unqualified Done.
- placeSelection: move the current selection or explicit targetIds as one group around an anchor. Use this for "center these under X", "move them beside X", and follow-up placement repairs.
- stageArtifacts: drop several artifacts into one labelled "placed here for now" tray — a frame with section dividers and a uniform grid per section. Use it for several mixed artifacts (documents, notes, images, shapes together) or research results with no named destination, because scattered free-space placement is what makes those drops feel messy. Plain notes the person asked for are not a tray. Pass items: [{ kind: "document"|"note"|"card"|"text"|"image"|"shape", ... }]; A6 groups, sizes, and aligns them. Pass adopt: ["shape-id"] to tidy artifacts already on the board into the tray. Give items a section to group them by meaning (themes, keep/cut) instead of by kind. finish: "provisional" (default) is the staging tray, for material the person will sort; finish: "committed" presents the same groups as a finished board (big title, a headed panel per group, groups in a grid, full text) — use it when they asked for something finished to share or show (an affinity map, a mood board). Sizes, columns, gutters, and the frame rect are resolved by A6 — never pass x/y per item.
- keepTray: turn a provisional tray into its committed finish in place, keeping the person's items and edits. Pass frameId (the tray frame id). Use it when they say keep this, that's it, make it final, or the person right-clicked Keep this layout earlier and wants another kept.
- applyTemplate: render or revise a human-designed layout template (e.g. "magazine-3col" or "briefing-poster") into a desktop-fit frame with role-typed slots. Provide templateId + a content map keyed by slot (title, body, hero, headline, quote, footer, insight1, nextStep, …). To revise an existing template artifact, pass replaceFrameId with the existing layout frame id; A6 will replace that frame group in one undoable transaction instead of duplicating it. If replaceFrameId is omitted, A6 auto-replaces an overlapping existing layout frame unless allowDuplicate is true. When origin is omitted for a new layout, A6 packs the frame into open space using scene occupancy — it will not silently cover existing notes/mind-maps. Geometry is resolved by A6 — you only choose the template and fill content. Load the compose-layout skill for the slot vocabulary.
- applyTemplateSeries: compose 2–12 independent page frames as one ordered row or grid in a single transaction. Provide one templateId, optional columns/gap, and pages: [{ title, content }]. Use "editorial-2col" for multi-page narrative drafts with two actual body columns per page. A6 chooses the series origin, spacing, and unique ids; do not loop through hand-positioned frames.
- composeLayout: draw a page, or 2-3 layout OPTIONS side by side, as LIVE layout frames the person can keep editing. Use it when the arrangement matters (a reference's grid of tiles, a numeral column beside a list, a split page), when the person asks for layout options, or wants an editable layout. Provide styleId? + format? (format "board" hugs its content and grows with it; give width) + layout: { type: "stack" | "row" | "grid" | "multiples", columns?, gap?, padding?, children: [...] } or options: [{ name, layout }, ...]. Leaves: text{role: title|subtitle|heading|body|label|numeral|caption|emphasis, text}, rule, shape{shape: rectangle|circle, aspect, fill}. multiples is a set from one template (days, quadrants, screens): members share the largest size and line up slot by slot, columns is the most per row. Any box: span (grid columns), grow, gap/padding (none|xs|s|m|l|xl|page), align, justify, fill (paper|ink|muted|surface|accent|#hex). Start from the saved style's structure (read_style returns it) and fill it with real content. A6 lays it out and the canvas keeps it laid out. To redo a page you built, pass replace: "<page name or id>" with the new layout: it is redrawn in place, parts that stay keep their ids and names, and nothing is left beside it.
- composeRecipe: one call for a whole board A6 already knows how to lay out. Name what it is about; A6 picks every size, gap, colour and position and keeps it live. ${RECIPE_INPUTS_HELP} Pass inputs: {...} (or the fields on the step). Optional style: { emphasis, palette, font: "rule"|"sans"|"serif", fills: { surface, paper, ink, white, rule }, density: "airy"|"normal"|"compact", type: { step: px } } for what the person asked or prefers; it beats a saved style. The result names every part for follow-up edits. To change it, run composeRecipe again with replace: "<board name or id>" and only the inputs that change: they merge over the stored ones, and a list you change (steps, items, screens) goes in whole, the person's style stays, and parts keep their ids.
- composeStyledPages: draw one page or a 2–12 page series in a SAVED STYLE (from read_style / list_styles). Use this, not applyTemplate, whenever the person wants content laid out "in this style" or "like these references". Pick the format that fits the content: postcard (4:5 carousel card), poster, slide (16:9), square, story (9:16); leave format out to use the style's own page shape. Provide styleId + pages: [{ title?, tone?, blocks: [...] }] where blocks run top to bottom: eyebrow{text}, title{text}, lede{text}, emphasis{text}, rule, list{label?, items[]}, inline{label?, text}, columns{columns:[{icon?, heading, subhead?, items[]}], framed?}, grid{items:[{heading, text?}], columns?, numberStyle?} for many numbered points (up to 16, large numerals, the style's column count; numberStyle copies the reference's numerals like "01 /"), flow{steps[], loop?}, image{src, caption?} for a photo, image{subject, caption?, size?: spot|wide, beside?, align?} for an illustration A6 draws in the style's own hand (write only the subject, e.g. "a kiln with a small flame"; beside puts a short text next to a spot), spacer. Icons are lucide ids (search, clock, target, circle-alert, lightbulb, users, …). Optional footer/tagline/nav text appear only if the style has those motifs. Leave styleId out to use the only saved style, or the built-in a6-editorial default when none is saved. A6 sizes type, fits each page, adds the style's counter/footer/frames, and returns a styleCheck (rubric score with per-page fixes). To revise, change the blocks and run composeStyledPages again with replace: [old frame ids] so the new pages take their place.
- deleteShapes: remove explicit shape ids, targets, shapeId, id, or frameId. Frame ids expand to the layout frame group.

The program is validated and compiled by A6 code. Do not pass arbitrary JavaScript.
Use mode "preview" to inspect the planned operations without mutating the canvas; use "commit" to apply.
If an anchor label/id cannot be resolved, A6 uses a deterministic fallback region and returns a warning; tell the user placement may be approximate instead of implying the anchor was found.`,
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'Human-readable goal for logging and final summary.' },
        mode: { type: 'string', enum: ['preview', 'commit'], default: 'commit' },
        budget: {
          type: 'object',
          properties: {
            maxCreates: { type: 'number' },
            maxOps: { type: 'number' },
            maxMs: { type: 'number' },
          },
          description: 'Optional safety ceiling. Do NOT pass a tight maxCreates to "be safe" — A6 already allows 60 creates / 100 ops, and a tighter budget used to block the whole program before any notes landed. Only raise these if you truly need more than the defaults. Checklist-to-stickies of ~20 items fits the default.',
        },
        program: {
          type: 'object',
          description: `Versioned canvas program AST. Required shape:
{
  version: 1,
  requires?: { batchCreate?: true, visualAnchors?: true, undoTransaction?: true },
  anchors: [{ label: "MY PURPOSE" } or { id: "shape-id" } or { label, rect: { x, y, w, h } }],
  steps: [{
    op: "createNotesAroundAnchors",
    countPerAnchor: 10,
    noteSize?: { w: 150, h: 150 },
    fontSize?: 18,
    fromShapeId?: "note-aug-pto",
    layout?: { type: "grid", side: "below"|"above"|"right"|"left", columns: 5, gap: 24, offsetX: 40, offsetY: 40 },
    color?: "#FFE299",
    content: { "MY PURPOSE": ["Identity", "Purpose"], "A PATH": ["Practice"] }
    // Flat array, checklist HTML, markdown list, or a JSON array string also accepted.
    // Prefer fromShapeId when the todos already live on a selected card — A6 splits one note per row.
    // content: ["Identity", "Purpose", "Practice", ...]
  } or {
    op: "placeSelection",
    targetIds?: ["shape-id"], // omit to use the active canvas selection
    anchor?: { label: "MY PURPOSE" } or { id: "shape-id" },
    layout?: { side: "below"|"above"|"right"|"left", offsetX?: 40, offsetY?: 40 }
  } or {
    op: "stageArtifacts",
    title?: "Session pickups",
    hint?: "Placed here for now — drag anything out.",
    fontSize?: 18,
    fromShapeId?: "note-aug-pto",  // split a checklist/card into one tray note per row
    groupBy?: "kind" | "none",     // "kind" (default) sections by kind, or by each item's section; "none" = one section, sections ignored
    finish?: "provisional" | "committed", // provisional (default) = staging tray; committed = finished board
    origin?: { x: 120, y: 120 },   // omit so A6 packs the tray into open space
    replaceFrameId?: "tray-abc-frame",
    adopt?: ["note-existing-1"],   // existing shapes to tidy into the tray
    items: [
      { kind: "document", title: "Paper — attention", content: "<p>…</p>", section?: "Sources" },
      { kind: "note", text: "TL;DR in one line", color?: "#FFE299" },
      { kind: "card", text: "Longer staged thought" },
      { kind: "image", src: "https://…" },
      { kind: "shape", geo: "rectangle", label: "Option A" }
    ]
  } or {
    op: "keepTray",
    frameId: "tray-abc-frame",      // the provisional tray to keep
    title?: "New title"             // optional: rename while keeping
  } or {
    op: "deleteShapes",
    ids?: ["shape-id"],
    frameId?: "layout-abc-frame"
  } or {
    op: "applyTemplate",
    templateId: "magazine-3col",
    title?: "Kiln studio field notes",
    origin?: { x: 120, y: 120 },
    replaceFrameId?: "layout-abc-frame",
    idPrefix?: "layout-abc",
    allowDuplicate?: true,
    content: { title: "…", body: "<p>…</p>", footnotes: "…", hero: { src: "https://…" }, heroOverlay: "Core Principles\\n1. …", headline: "…", aside: "<p>…</p>", quote: "…", footer: "…" }
  } or {
    op: "applyTemplate",
    templateId: "briefing-poster",
    title?: "Studio launch readiness",
    origin?: { x: 120, y: 120 },
    replaceFrameId?: "layout-abc-frame",
    idPrefix?: "layout-abc",
    allowDuplicate?: true,
    content: { kicker: "EXECUTIVE BRIEF", title: "…", subtitle: "…", thesis: "<p>…</p>", insight1: "…", insight2: "…", insight3: "…", insight4: "…", callout: "…", nextStep: "…" }
  } or {
    op: "composeStyledPages",
    styleId?: "a6-editorial",
    format: "postcard",
    footer?: "Kiln Notes", tagline?: "A studio field guide",
    pages: [
      { blocks: [
        { type: "title", text: "Study the Firing" },
        { type: "columns", columns: [{ icon: "search", heading: "Patterns", subhead: "What the kiln repeats.", items: ["Cone packs", "Hot spots"] }, …] },
        { type: "image", subject: "a kiln with a small flame", beside: "Every firing leaves clues." },
        { type: "list", label: "How to use it", items: ["Log every firing.", "Change one variable at a time."] }
      ] },
      { blocks: [{ type: "title", text: "Catch the Crack" }, { type: "flow", steps: ["Fast cool", "Stress", "Dunt"], loop: true }] }
    ]
  } or {
    op: "applyTemplateSeries",
    templateId: "editorial-2col",
    columns: 6,
    pages: [
      { title: "1 — Opening", content: { title: "…", deck: "…", leftColumn: "<p>…</p>", rightColumn: "<p>…</p>", footer: "1 / 6" } },
      { title: "2 — Context", content: { title: "…", leftColumn: "<p>…</p>", rightColumn: "<p>…</p>", footer: "2 / 6" } }
    ]
  }]
}`,
        },
      },
      required: ['program'],
    },
  },
}

function parseJsonMaybe(value) {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** A program passed loose on the arguments: its fields, or one step (an applyTemplate call). */
function directProgramFrom(args) {
  if (args.version || Array.isArray(args.steps)) {
    return { version: args.version, anchors: args.anchors, steps: args.steps, requires: args.requires }
  }
  if (args.op || args.templateId || args.template) return { version: 1, steps: [{ ...args }] }
  return null
}

/** `program`, as JSON text or wrapped once more in `{ program }`. */
function unwrapProgram(value) {
  const program = parseJsonMaybe(value)
  return isPlainObject(program) && program.program ? parseJsonMaybe(program.program) : program
}

export function normalizeCanvasProgramArgs(rawArgs = {}) {
  const parsedArgs = parseJsonMaybe(rawArgs)
  const args = isPlainObject(parsedArgs) ? parsedArgs : {}
  return {
    ...args,
    program: unwrapProgram(args.program) || directProgramFrom(args),
  }
}

function isLayoutFrameOp(op) {
  const config = op?.params?.config || {}
  return op?.actionType === 'create'
    && (op?.params?.type === 'frame' || config.type === 'frame')
    && String(config?.meta?.source || '').startsWith('layout:')
}

function layoutFrameOpFromOperations(operations = [], { autoReviewOnly = false } = {}) {
  return operations.find((op) => {
    if (!isLayoutFrameOp(op)) return false
    // Deterministic artifacts (staging trays) opt out — a vision pass would only
    // spend the per-turn review budget to restate the geometry contract.
    return autoReviewOnly ? op.params.config?.meta?.autoVisualReview !== false : true
  }) || null
}

function noteCreateOps(operations = []) {
  return operations.filter((op) => {
    const config = op?.params?.config || {}
    return op?.actionType === 'create' && (op?.params?.type === 'note' || config.type === 'note')
  })
}

function compoundNoteGroupRisk(compiled) {
  const noteOps = noteCreateOps(compiled?.operations || [])
  if (noteOps.length < 2) return false
  const qualities = (compiled?.plannedAnchors || []).map(anchor => anchor?.placement?.quality).filter(Boolean)
  return noteOps.length >= 4
    || qualities.some(quality => quality === 'collision-avoided' || quality === 'approximate')
    || (compiled?.warnings || []).some(warning => /open space|approximate|covering existing/i.test(String(warning)))
}

function layoutVisualSummary(layoutVisualReview) {
  const findings = Array.isArray(layoutVisualReview?.findings) ? layoutVisualReview.findings : []
  if (!findings.length) return layoutVisualReview?.ok === true ? ' Visual review: clean.' : ''
  return ` Visual review: ${findings.map(item => `${item.severity || 'note'}:${item.area || 'layout'}`).join('; ')}.`
}

/** The card in words, for a reviewer that has never seen it. */
function styleBrief(card) {
  const t = card.type || {}
  const roles = ['display', 'heading', 'body', 'emphasis'].filter(r => t[r]).map(r => `${r}: ${t[r].family}${t[r].italic ? ' italic' : ''}, ${t[r].case || 'sentence'} case, ${t[r].character || ''}`.trim())
  return [
    describeStyleCard(card),
    roles.length ? `Type roles: ${roles.join('; ')}.` : '',
    card.palette ? `Palette: paper ${card.palette.paper}, ink ${card.palette.ink}, muted ${card.palette.muted}, accents ${(card.palette.accents || []).join(' ') || 'none'}.` : '',
    (card.motifs || []).length ? `Motifs: ${card.motifs.slice(0, 6).map(m => `${m.role}${m.description ? ` (${m.description})` : ''}`).join('; ')}.` : '',
  ].filter(Boolean).join(' ')
}

/**
 * Self-check for styled pages: the free rubric check plus the visual review.
 * Either one failing asks Em to revise the content and recompose in place.
 */
function styledRevisionRecovery(ctx, compiled, layoutVisualReview) {
  const styled = styledPagesAnchor(compiled)
  if (!styled) return null
  const check = styled.styleCheck
  const frameIds = styledFrameIds(compiled)
  // A set that only loosely reads as the style is a fail even if it is clean.
  const visualFailed = layoutVisualReview?.ok === false
    || (Number.isFinite(layoutVisualReview?.styleMatch) && layoutVisualReview.styleMatch <= 2)
  const state = ctx.layoutRevisionRecoveryState instanceof Map ? ctx.layoutRevisionRecoveryState : new Map()
  ctx.layoutRevisionRecoveryState = state
  const key = `styled:${styled.styleId}`
  if (check.ok && !visualFailed) {
    state.delete(key)
    return null
  }
  const attempt = (state.get(key) || 0) + 1
  state.set(key, attempt)
  const exhausted = attempt >= LAYOUT_REVISION_MAX_ATTEMPTS
  const issues = [
    ...check.findings.filter(f => f.severity !== 'note').map(f => ({ severity: f.severity, area: f.page ? `page ${f.page}` : 'series', issue: f.issue, recommendation: f.fix })),
    ...(visualFailed ? (layoutVisualReview.findings || []).filter(f => f.severity !== 'note').map(f => ({ severity: f.severity, area: f.area, issue: f.issue, recommendation: f.recommendation })) : []),
  ].slice(0, 6)
  return {
    action: exhausted ? 'stop_and_report' : 'revise_layout',
    frameIds,
    attempt,
    maxAttempts: LAYOUT_REVISION_MAX_ATTEMPTS,
    exhausted,
    humanInputRequired: false,
    issues,
    next: exhausted
      ? 'Stop revising. Tell the person what still looks off, page by page.'
      : `Fix the content, then run composeStyledPages again with the same styleId, format and footer, all pages, and "replace": ${JSON.stringify(frameIds)} so the new set takes their place.`,
  }
}

function layoutRevisionRecovery(ctx, layoutVisualReview) {
  const frameId = layoutVisualReview?.frameId
  if (!frameId || layoutVisualReview?.skipped) return null

  const state = ctx.layoutRevisionRecoveryState instanceof Map
    ? ctx.layoutRevisionRecoveryState
    : new Map()
  ctx.layoutRevisionRecoveryState = state

  const key = `layout:${frameId}`
  if (layoutVisualReview.ok === true) {
    state.delete(key)
    return null
  }
  if (layoutVisualReview.ok !== false) return null

  const attempt = (state.get(key) || 0) + 1
  state.set(key, attempt)
  const exhausted = attempt >= LAYOUT_REVISION_MAX_ATTEMPTS
  const issues = (layoutVisualReview.findings || []).slice(0, 4).map((finding) => ({
    severity: finding.severity || 'warning',
    area: finding.area || 'layout',
    issue: String(finding.issue || '').slice(0, 240),
    recommendation: String(finding.recommendation || '').slice(0, 240),
  }))

  return {
    action: exhausted ? 'stop_and_report' : 'revise_layout',
    frameId,
    attempt,
    maxAttempts: LAYOUT_REVISION_MAX_ATTEMPTS,
    exhausted,
    humanInputRequired: false,
    issues,
  }
}

function noteGroupReviewSummary(noteGroupReview) {
  if (!noteGroupReview) return ''
  if (noteGroupReview.skipped) return ` Note-group review skipped: ${noteGroupReview.reason || 'unavailable'}.`
  const geometry = noteGroupReview.geometry?.ok === false
    ? `geometry mismatch (${noteGroupReview.geometry.overlapCount || 0} overlaps)`
    : noteGroupReview.geometry?.ok === true
      ? 'geometry clean'
      : 'geometry unchecked'
  // No second-model review ran (empowered): the edit's picture is the visual check.
  if (noteGroupReview.visual === null) return ` Note-group review: ${geometry}.`
  const visual = noteGroupReview.visual?.status
    ? `visual ${noteGroupReview.visual.status}`
    : 'visual unchecked'
  return ` Note-group review: ${geometry}; ${visual}.`
}

function styledPagesAnchor(compiled) {
  return (compiled?.plannedAnchors || []).find(anchor => anchor?.styleCheck) || null
}

/** Frame ids of the styled pages this program drew, in series order. */
function styledFrameIds(compiled) {
  return (compiled?.plannedAnchors || [])
    .filter(anchor => String(anchor?.source || '').startsWith('styled-pages:') && anchor.frameId)
    .map(anchor => anchor.frameId)
}

/**
 * What the layout reviewer looks at. Styled pages are judged as a set against
 * their card and references: one capture of the whole series (up to six
 * pages) so the reviewer sees it as a person scrolling the set would.
 */
function layoutReviewTarget(compiled, styleCards, frameId) {
  const styled = styledPagesAnchor(compiled)
  const card = styled ? styleCards[styled.styleId] : null
  const pageIds = card ? styledFrameIds(compiled).slice(0, 6) : []
  return { card, pageIds, captureIds: pageIds.length ? pageIds : [frameId] }
}

async function captureLayoutForReview(ctx, { pageIds, captureIds }) {
  // Off-screen pages are not rendered, so they can't be captured: bring the
  // set into view first (it is also where the person should be looking).
  if (pageIds.length && ctx.clientBridge.navigate) {
    await Promise.resolve(ctx.clientBridge.navigate('camera_focus_on_shape', { shape_id: pageIds[0], shape_ids: pageIds })).catch(() => null)
  }
  return ctx.clientBridge.captureShapes(captureIds, {
    reason: 'layout-commit-visual-review',
    scale: pageIds.length > 1 ? 0.8 : 1.25,
    maxChars: 400_000,
    // The picture shows the settled layout, the one the receipt reports.
    settle: true,
  })
}

/**
 * The connectors this build drew, and the recipe links a replace kept
 * (A6-593): a vague "missing arrow" is overruled only if all are bound.
 */
function expectedConnectorIds(compiled, board, captureIds) {
  return [...new Set([
    ...(compiled.operations || [])
      .filter(op => op.actionType === 'create' && ['arrow', 'line'].includes(op.params?.type))
      .map(op => op.params?.config?.id || op.params?.id),
    ...Object.values(board || {})
      .filter(s => s?.type === 'arrow' && s.meta?.role === 'link' && captureIds.includes(s.meta?.recipeRoot))
      .map(s => s.id),
  ].filter(Boolean))]
}

function layoutReviewContext({ frameId, frameOp, card, captureIds, compiled, normalized, geometry }) {
  const config = frameOp.params.config || {}
  return {
    frameId,
    reason: card
      ? `Self-check: do these pages read as the "${card.name}" style, and are they clean?`
      : 'Automatic post-commit visual review for a layout artifact.',
    intent: normalized.goal,
    templateId: String(config.meta?.source || '').replace(/^layout:/, '') || null,
    recommendations: compiled.recommendations,
    ...(card ? { style: styleBrief(card), pageCount: captureIds.length } : {}),
    geometry,
  }
}

/** The reviewer's verdict on the picture, with the style's reference images when there is a card. */
async function askLayoutReviewer(ctx, capture, card, context) {
  const reviewer = ctx.runVisualLayoutReview || runVisualLayoutReview
  const referenceUrls = card ? await referenceImageUrls(card, ctx, 2).catch(() => []) : []
  const review = await reviewer({
    dataUrl: capture.dataUrl,
    context,
    referenceUrls,
    apiKey: openRouterKeyFromCtx(ctx),
  })
  return { review, referenceUrls }
}

function captureFacts(capture) {
  return {
    width: capture.width,
    height: capture.height,
    scale: capture.scale,
    source: capture.source,
    shapeCount: Array.isArray(capture.shapeIds) ? capture.shapeIds.length : null,
  }
}

async function maybeRunLayoutVisualReview({ ctx, compiled, normalized, styleCards = {} }) {
  const frameOp = layoutFrameOpFromOperations(compiled.operations, { autoReviewOnly: true })
  const frameId = frameOp?.params?.config?.id
  if (!frameId || !ctx.clientBridge?.captureShapes) return null

  const budget = consumeVisualReviewBudget(ctx)
  if (!budget.ok) {
    return { ok: null, skipped: true, reason: budget.reason }
  }

  const target = layoutReviewTarget(compiled, styleCards, frameId)
  const { card, captureIds } = target
  const capture = await captureLayoutForReview(ctx, target)
  if (!capture?.dataUrl) {
    // Nothing reached the reviewer, so don't spend the turn's review budget.
    releaseVisualReviewBudget(ctx)
    return { ok: null, skipped: true, error: capture?.error || 'Could not capture layout frame.' }
  }
  const board = await reviewedBoard(ctx)
  const geometry = layoutGeometryFacts(board, captureIds)

  const { review, referenceUrls } = await askLayoutReviewer(ctx, capture, card,
    layoutReviewContext({ frameId, frameOp, card, captureIds, compiled, normalized, geometry }))

  return {
    ...reconcileReviewWithGeometry(review, geometry, { expectedConnectorIds: expectedConnectorIds(compiled, board, captureIds) }),
    frameId,
    ...(card ? { frameIds: captureIds, styleId: card.id, references: referenceUrls.length } : {}),
    capture: captureFacts(capture),
  }
}

function geometryOverlapReview({ storeState, createdIds = [], gap = 16 }) {
  const shapes = storeState?.shapes || {}
  const created = createdIds.map(id => shapes[id]).filter(Boolean)
  if (!created.length) {
    return { ok: null, skipped: true, reason: 'Created note shapes were not yet visible in store state.' }
  }

  const createdSet = new Set(created.map(shape => shape.id))
  const occupied = Object.values(shapes)
    .filter(shape => shape
      && !createdSet.has(shape.id)
      && !NON_CONTENT_OCCUPANCY_TYPES.has(shape.type)
      && Number.isFinite(shape.x)
      && Number.isFinite(shape.y))
    .map(shape => ({
      id: shape.id,
      type: shape.type,
      x: shape.x,
      y: shape.y,
      w: shape.w ?? shape.width ?? 0,
      h: shape.h ?? shape.height ?? 0,
    }))
    .filter(rect => rect.w > 0 && rect.h > 0)

  const overlaps = []
  for (const note of created) {
    const noteRect = {
      id: note.id,
      x: note.x,
      y: note.y,
      w: note.w ?? note.width ?? 0,
      h: note.h ?? note.height ?? 0,
    }
    for (const other of occupied) {
      if (rectsIntersect(noteRect, other, gap)) {
        overlaps.push({ noteId: note.id, otherId: other.id, otherType: other.type })
      }
    }
  }

  return {
    ok: overlaps.length === 0,
    overlapCount: overlaps.length,
    overlaps: overlaps.slice(0, 12),
    checkedIds: created.map(shape => shape.id),
  }
}

/**
 * The top-level pieces a build made (its page frames, else its created items
 * that sit on no frame), brought gently into view: no move when they are
 * already in sight. A courtesy, never a failure. True when the view moved.
 */
async function revealBuiltWork({ ctx, compiled, createdIds = [] }) {
  const bridge = ctx.clientBridge || {}
  if (!bridge.navigate && !bridge.navigateAndConfirm) return false
  const shapes = ctx.getStoreState?.()?.shapes || {}
  const frames = [...new Set((compiled?.plannedAnchors || []).map(anchor => anchor?.frameId || anchor?.tray?.frameId).filter(Boolean))]
  const ids = (frames.length ? frames : createdIds.filter(id => !shapes[id]?.parentId)).filter(Boolean).slice(0, 40)
  if (!ids.length) return false
  const params = { shape_id: ids[0], shape_ids: ids, gentle: true }
  try {
    if (bridge.navigateAndConfirm) return Boolean((await bridge.navigateAndConfirm('camera_focus_on_shape', params))?.moved)
    await bridge.navigate('camera_focus_on_shape', params)
    return false
  } catch {
    return false
  }
}

async function maybeFrameCreatedNotes({ ctx, createdIds = [] }) {
  const ids = createdIds.filter(Boolean).slice(0, 40)
  if (!ids.length || !ctx.clientBridge?.navigate) return null
  try {
    // Gentle: new work comes into view without a selection or a refit when it already fits.
    await ctx.clientBridge.navigate('camera_focus_on_shape', {
      shape_id: ids[0],
      shape_ids: ids,
      gentle: true,
    })
    return { framed: true, shapeIds: ids, action: 'focus_on_shape' }
  } catch (error) {
    return { framed: false, error: error?.message || 'Failed to frame created notes.' }
  }
}

async function maybeRunNoteGroupVisualReview({ ctx, createdIds = [], expectation }) {
  // Match framing budget so large compound grids are fully in the crop.
  const ids = [...new Set((createdIds || []).filter(Boolean).map(String))].slice(0, 40)
  if (!ids.length || !ctx.clientBridge?.captureShapes) {
    return { status: 'uncertain', skipped: true, reason: 'Rendered capture unavailable for note-group review.' }
  }

  const budget = consumeVisualReviewBudget(ctx)
  if (!budget.ok) {
    return { status: 'uncertain', skipped: true, reason: budget.reason, visuallyConfirmed: false }
  }

  const startedAt = Date.now()
  const captureStartedAt = Date.now()
  const capture = await ctx.clientBridge.captureShapes(ids, {
    reason: 'note-group-overlap-review',
    scale: 0.7,
    minScale: 0.45,
    maxChars: 180_000,
    timeoutMs: FAST_VISUAL_CAPTURE_TIMEOUT_MS,
  })
  const captureMs = Date.now() - captureStartedAt
  if (!capture?.dataUrl) {
    return {
      status: 'uncertain',
      visuallyConfirmed: false,
      observed: capture?.error || 'The note-group crop could not be captured.',
      metrics: { captureMs, modelMs: 0, durationMs: Date.now() - startedAt, targetMs: FAST_VISUAL_TARGET_MS },
    }
  }

  const verifier = ctx.runFastVisualVerification || runFastVisualVerification
  const result = await verifier({
    dataUrl: capture.dataUrl,
    expectation,
    apiKey: openRouterKeyFromCtx(ctx),
    timeoutMs: FAST_VISUAL_TIMEOUT_MS,
  })
  const durationMs = Date.now() - startedAt
  const { status, confidence } = fastVerdict(result)

  return {
    status,
    visuallyConfirmed: status === 'confirmed',
    expectation,
    observed: String(result?.observed || '').slice(0, 220),
    confidence,
    capture: {
      width: capture.width,
      height: capture.height,
      scale: capture.scale,
      shapeCount: Array.isArray(capture.shapeIds) ? capture.shapeIds.length : ids.length,
    },
    metrics: fastVerdictMetrics(result, captureMs, durationMs),
  }
}

/** The fast check's verdict: a known status, held back when its confidence is low. */
function fastVerdict(result) {
  const confidence = Number.isFinite(result?.confidence) ? result.confidence : null
  const rawStatus = ['confirmed', 'mismatch', 'uncertain'].includes(result?.status)
    ? result.status
    : 'uncertain'
  return { status: applyVisualConfirmationConfidenceFloor(rawStatus, confidence), confidence }
}

function fastVerdictMetrics(result, captureMs, durationMs) {
  return {
    captureMs,
    modelMs: result?.modelMs ?? null,
    durationMs,
    targetMs: FAST_VISUAL_TARGET_MS,
    withinTarget: durationMs <= FAST_VISUAL_TARGET_MS,
    tokens: result?.tokens ?? null,
    model: result?.model,
  }
}

/**
 * Post-commit check for staging trays.
 *
 * Tray geometry is fully deterministic, so the honest confirmation is a
 * containment + overlap check against real store state — not a vision call.
 */
/** Inside the frame, give or take a pixel. */
function insideFrame(child, frame) {
  return child.x >= frame.x - 1
    && child.y >= frame.y - 1
    && child.x + (child.w || 0) <= frame.x + (frame.w || 0) + 1
    && child.y + (child.h || 0) <= frame.y + (frame.h || 0) + 1
}

/** The items of a tray: what it drew or took in, and what a lock left in it (`leftAlone`), also inside a group the person made. */
function trayItems(anchor, shapes, holderId, seen = new Set()) {
  seen.add(holderId)
  const isItem = shape => shape?.meta?.role === 'tray-item' || anchor.tray.leftAlone?.includes(shape.id)
  const inside = Object.values(shapes).filter(shape => shape?.parentId === holderId && !seen.has(shape.id))
  return inside.flatMap(shape => {
    if (isItem(shape)) return [shape]
    return shape.type === 'group' ? trayItems(anchor, shapes, shape.id, seen) : []
  })
}

/** One tray: its findings go on `findings`; returns how many items it checked. */
function checkTray(anchor, shapes, findings) {
  const frameId = anchor?.tray?.frameId
  const frame = frameId ? shapes[frameId] : null
  if (!frame) {
    findings.push({ type: 'missing-tray-frame', frameId: frameId || null })
    return 0
  }

  const children = Object.values(shapes).filter(shape => shape?.parentId === frameId)
  const items = trayItems(anchor, shapes, frameId)

  if (items.length !== anchor.requested) {
    findings.push({ type: 'tray-item-count-mismatch', frameId, expected: anchor.requested, found: items.length })
  }

  for (const child of children) {
    if (!insideFrame(child, frame)) findings.push({ type: 'tray-child-outside-frame', frameId, shapeId: child.id })
  }

  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      if (rectsIntersect(items[i], items[j], 0)) {
        findings.push({ type: 'tray-items-overlap', frameId, shapeIds: [items[i].id, items[j].id] })
      }
    }
  }
  return items.length
}

export function trayIntegrityReview({ storeState, trayAnchors = [] }) {
  const shapes = storeState?.shapes || {}
  if (!trayAnchors.length) return null

  const findings = []
  let checkedItems = 0
  for (const anchor of trayAnchors) checkedItems += checkTray(anchor, shapes, findings)

  return {
    ok: findings.length === 0,
    trayCount: trayAnchors.length,
    checkedItems,
    findings: findings.slice(0, 12),
  }
}

function trayAnchorsFrom(compiled) {
  return (compiled?.plannedAnchors || []).filter(anchor => anchor?.tray?.frameId)
}

async function maybeReviewCompoundNoteGroup({ ctx, compiled, createdIds = [] }) {
  // Trays carry their own deterministic containment guarantee — the free-space
  // note-group heuristics do not apply to artifacts inside a frame.
  if (trayAnchorsFrom(compiled).length) return null
  if (!compoundNoteGroupRisk(compiled)) return null

  const geometry = geometryOverlapReview({
    storeState: ctx.getStoreState?.(),
    createdIds,
  })
  const framed = await maybeFrameCreatedNotes({ ctx, createdIds })
  // Empowered Em checks the picture on the edit's answer herself (Em Policy P7).
  const visual = ctx.empowered ? null : await maybeRunNoteGroupVisualReview({
    ctx,
    createdIds,
    expectation: NOTE_GROUP_VISUAL_EXPECTATION,
  })

  // Require a verified pass — a skipped second-model review must not fail open as "clean".
  const geometryOk = geometry?.ok === true
  const visualMismatch = visual?.status === 'mismatch'
  const visualInconclusive = Boolean(visual) && (visual.status === 'uncertain' || Boolean(visual.skipped))
  const ok = geometryOk && !visualMismatch && !visualInconclusive
  // Hard block on concrete geometry failure/skip or visual mismatch. Inconclusive
  // visual captures warn the model without failing the batch itself.
  const blocksUnqualifiedDone = !geometryOk || visualMismatch

  return {
    ok,
    blocksUnqualifiedDone,
    requiresQualifiedClaim: blocksUnqualifiedDone || visualInconclusive || !geometryOk,
    geometry,
    visual,
    framed,
  }
}

const STYLED_PROGRAM_OP_RE = /^(composeStyledPages|composePages|composePage|composeStyled|styledPages|composeLayout|layoutOptions|composeLayoutOptions|liveLayout)$/
const LIVE_LAYOUT_OP_RE = /^(composeLayout|layoutOptions|composeLayoutOptions|liveLayout)$/

function requestedStyleId(step) {
  if (typeof step.styleId === 'string') return step.styleId.trim()
  if (typeof step.style === 'string') return step.style.trim()
  if (typeof step.styleCard === 'string') return step.styleCard.trim()
  return ''
}

function wantsBuiltInDefault(step) {
  if (requestedStyleId(step)) return false
  // Live board layouts (`format: 'board'`) without a saved style card stay on
  // fixed board tokens (SPACE/TYPE) unless a styleId is explicitly requested.
  if (LIVE_LAYOUT_OP_RE.test(step.op) && step.format === 'board') return false
  return true
}

async function mergeVaultStyleCards(vaultRoot, cards) {
  if (!vaultRoot) return
  for (const card of await listStyleCards(vaultRoot).catch(() => [])) {
    if (card?.id && !cards[card.id]) cards[card.id] = card
  }
}

/**
 * Styled pages draw from a saved style card (or the built-in `a6-editorial`
 * default when no vault style is saved). Cards live in the vault, so load the
 * ones the program names before the (synchronous) compile. A missing id comes
 * back with the saved ids so the model can correct itself.
 */
export async function loadStyleCardsForProgram(program, ctx) {
  const steps = (program?.steps || []).filter(step => step && typeof step === 'object')
  const styled = steps.filter(step => !step.templateId && (requestedStyleId(step) || STYLED_PROGRAM_OP_RE.test(step.op)))
  if (!styled.length) return {}
  const ids = [...new Set(styled.map(requestedStyleId).filter(Boolean))]
  const cards = {}
  for (const id of ids) {
    const card = await readStyleCard(ctx?.vaultRoot, id).catch(() => null)
    if (card) cards[id] = card
  }
  const hasOmittedStyle = styled.some(step => !requestedStyleId(step))
  // A missing or unknown id: load every saved card so the compiler can use the
  // only one, or name the saved ids in its error.
  if (Object.keys(cards).length < ids.length || hasOmittedStyle) {
    await mergeVaultStyleCards(ctx?.vaultRoot, cards)
  }
  // Fall back to built-in a6-editorial only when styleId was omitted and the
  // vault has no saved user style cards (never overriding saved user cards or
  // masking an explicit unknown styleId).
  if (Object.keys(cards).length === 0 && styled.some(wantsBuiltInDefault)) {
    const builtIn = getBuiltInStyleCard()
    if (builtIn) cards[DEFAULT_STYLE_ID] = builtIn
  }
  return cards
}

/**
 * name -> id for the parts a layout built (A6-585 phase 3), so the next call
 * can say "Day 3" instead of an id. Only ids that actually landed are listed.
 */
function builtNames(compiled, createdIds = []) {
  const landed = new Set(createdIds)
  const names = {}
  for (const anchor of compiled?.plannedAnchors || []) {
    for (const [name, id] of Object.entries(anchor?.names || {})) {
      if (landed.has(id) && !(name in names)) names[name] = id
    }
  }
  return Object.keys(names).length ? { names } : {}
}

const NO_REVIEWS = Object.freeze({ layoutVisualReview: null, noteGroupReview: null, trayReview: null })

/** What the tray check found, as a warning for the answer. */
function trayWarning(trayReview) {
  if (trayReview?.ok !== false) return null
  return `Staging tray check found ${trayReview.findings.length} issue(s) (${trayReview.findings.map(item => item.type).join('; ')}). Do not claim the tray is tidy.`
}

/** What the note-group check found, as a warning for the answer. */
function noteGroupWarning(noteGroupReview) {
  const geometry = noteGroupReview?.geometry
  if (geometry?.ok === false) {
    return `Created notes still overlap existing content (${geometry.overlapCount} overlap${geometry.overlapCount === 1 ? '' : 's'}). Placement is approximate — do not claim a clean layout.`
  }
  if (geometry && geometry.ok !== true) {
    return `Note-group geometry check could not run (${geometry.reason || 'store state unavailable'}). Do not claim a clean layout.`
  }
  if (noteGroupReview?.visual?.status === 'mismatch') {
    return `Rendered note-group check found a mismatch (${noteGroupReview.visual.observed || 'overlap/readability issue'}). Do not claim a clean layout.`
  }
  if (noteGroupReview?.requiresQualifiedClaim) {
    return 'Note-group rendered confirmation was inconclusive; say placement may need a human glance rather than claiming an unqualified Done.'
  }
  return null
}

/**
 * The checks a committed program gets before it answers. On the empowered
 * profile the picture of the edit rides on its answer and Em checks her own
 * work with it, so no second model reviews the layout (Em Policy P7). The
 * deterministic checks (geometry, tray, style rubric) run on every profile.
 */
async function reviewCommitted({ ctx, compiled, normalized, styleCards, createdIds, warnings }) {
  const layoutVisualReview = ctx.empowered
    ? null
    : await maybeRunLayoutVisualReview({ ctx, compiled, normalized, styleCards })
  const styleCheck = styledPagesAnchor(compiled)?.styleCheck || null
  if (styleCheck && !ctx.empowered && layoutVisualReview?.ok !== true && layoutVisualReview?.ok !== false) {
    warnings.push(`The picture check did not run (${layoutVisualReview?.reason || layoutVisualReview?.error || 'unavailable'}); only the rubric was checked, so do not call the set clean.`)
  }
  const noteGroupReview = await maybeReviewCompoundNoteGroup({ ctx, compiled, createdIds })
  const trayReview = trayIntegrityReview({ storeState: ctx.getStoreState?.(), trayAnchors: trayAnchorsFrom(compiled) })
  warnings.push(...[trayWarning(trayReview), noteGroupWarning(noteGroupReview)].filter(Boolean))
  return { layoutVisualReview, noteGroupReview, trayReview }
}

/** Spot illustrations are drawn before the synchronous compile (commit only; a preview keeps empty slots so it costs nothing). */
async function illustrateForCommit(normalized, styleCards, mode, ctx) {
  if (mode !== 'commit' || !Object.keys(styleCards).length) return { program: normalized.program, drawn: 0, failed: [] }
  return illustrateProgram(normalized.program, styleCards, { vaultRoot: ctx.vaultRoot, apiKey: openRouterKeyFromCtx(ctx), fetchImpl: ctx.fetchImpl })
}

function compileForCtx({ styleCards, program, mode, normalized, ctx }) {
  return compileCanvasProgram({
    styleCards,
    program,
    mode,
    budget: normalized.budget,
    storeState: ctx.getStoreState?.(),
    visualAnchors: ctx.visualAnchors || [],
    viewport: ctx.viewport || null,
    contentBounds: ctx.contentBounds || null,
  })
}

const warningsLine = warnings => (warnings.length ? ` Warnings: ${warnings.join(' ')}` : '')

function recommendationsLine(recommendations) {
  return recommendations.length
    ? ` Recommendations: ${recommendations.map(item => `${item.slotId}: ${item.recommendations?.[0] || item.reason}`).join('; ')}.`
    : ''
}

function blockedAnswer(compiled, mode) {
  return {
    confirmed: false,
    mode,
    requested: compiled.requested,
    planned: 0,
    applied: 0,
    confirmedCount: 0,
    failed: compiled.requested,
    contentValidation: compiled.contentValidation,
    warnings: compiled.warnings,
    recommendations: compiled.recommendations,
    errors: compiled.errors,
    summary: `Canvas program blocked before mutation: ${compiled.errors.join(' ')}`,
  }
}

function previewAnswer(compiled, mode) {
  return {
    confirmed: false,
    mode,
    transactionId: compiled.transactionId,
    requested: compiled.requested,
    planned: compiled.planned,
    applied: 0,
    confirmedCount: 0,
    failed: 0,
    plannedAnchors: compiled.plannedAnchors,
    contentValidation: compiled.contentValidation,
    operationsPreview: compiled.operations.slice(0, 20),
    warnings: compiled.warnings,
    recommendations: compiled.recommendations,
    errors: [],
    summary: `Previewed ${compiled.planned} canvas operations.${warningsLine(compiled.warnings)}${recommendationsLine(compiled.recommendations)}`,
  }
}

const withBridgeList = (own, fromBridge) => [...own, ...(Array.isArray(fromBridge) ? fromBridge : [])]

/**
 * The locked items a program's steps left alone, by id and by name, and the
 * board's errors without the steps that a lock left with nothing to do: those
 * are not done, and there is nothing in them to fix.
 */
function lockedInProgram(result, shapes, requested) {
  const lines = result?.operationResults || []
  const named = lockedLines(lines, shapes)
  const skipped = lines.filter(lockedOut)
  const words = new Set(skipped.map((line) => line.error))
  return {
    skipped: skipped.length,
    all: skipped.length > 0 && skipped.length === requested,
    named,
    warnings: named.length ? [`Left alone because locked: ${named.join(', ')}`] : [],
    errors: (Array.isArray(result?.errors) ? result.errors : []).filter((error) => !words.has(error)),
  }
}

/** What the canvas said about the batch, read the same way whatever shape its answer took. */
function batchOutcome(compiled, result, shapes) {
  const applied = Number(result?.applied ?? result?.createdCount ?? 0)
  const locked = lockedInProgram(result, shapes, compiled.requested)
  const failed = Math.max(0, compiled.requested - applied - locked.skipped)
  return {
    applied,
    locked: locked.named,
    allLocked: locked.all,
    confirmedCount: Number(result?.confirmedCount ?? applied),
    errors: withBridgeList(compiled.errors, locked.errors),
    // First: what Em is shown of the answer later holds only the first few.
    warnings: [...locked.warnings, ...withBridgeList(compiled.warnings, result?.warnings)],
    failed,
    confirmed: Boolean(result?.confirmed) && failed === 0 && !locked.skipped,
    createdIds: result?.createdIds || [],
    layoutIntegrity: result?.layoutIntegrity || null,
  }
}

function integrityLine(layoutIntegrity) {
  return layoutIntegrity?.findings?.length
    ? ` Layout integrity: ${layoutIntegrity.findings.map(item => `${item.type}${item.slotId ? `:${item.slotId}` : ''}`).join('; ')}.`
    : ''
}

function trayLine(trayReview) {
  if (!trayReview) return ''
  return ` Staging tray: ${trayReview.ok ? `${trayReview.checkedItems} artifacts tidy inside the frame` : 'needs a fix'}.`
}

function framedLine(noteGroupReview, revealed) {
  if (noteGroupReview?.framed?.framed) return ' Framed the new note group in the viewport.'
  return revealed ? ' The view moved to show the new work.' : ''
}

/** Styled pages ask for a revision off their own check; other layouts off the visual review. */
function recoveryFor({ ctx, compiled, styleCheck, confirmed, layoutVisualReview }) {
  if (styleCheck) return confirmed ? styledRevisionRecovery(ctx, compiled, layoutVisualReview) : null
  return layoutRevisionRecovery(ctx, layoutVisualReview)
}

/** What the answer says about locked items: their names, and the reason when the locks left nothing to do. */
function lockedPart({ locked, allLocked }) {
  return {
    ...(locked.length ? { locked } : {}),
    ...(allLocked ? { error: `Nothing was changed. ${lockedWords(locked)}` } : {}),
  }
}

function committedAnswer({ compiled, mode, result, outcome, confirmed, reviews, styleCheck, recovery, summaryLines }) {
  const { applied, confirmedCount, errors, warnings, failed, createdIds, layoutIntegrity } = outcome
  const { layoutVisualReview, noteGroupReview, trayReview } = reviews
  return {
    confirmed,
    mode,
    transactionId: compiled.transactionId,
    requested: compiled.requested,
    planned: compiled.planned,
    applied,
    confirmedCount,
    failed,
    createdIds,
    updatedIds: result?.updatedIds || [],
    manipulatedIds: result?.manipulatedIds || [],
    deletedIds: result?.deletedIds || [],
    plannedAnchors: compiled.plannedAnchors,
    ...builtNames(compiled, createdIds),
    contentValidation: compiled.contentValidation,
    warnings,
    recommendations: compiled.recommendations,
    layoutIntegrity,
    layoutVisualReview,
    ...(styleCheck ? { styleCheck } : {}),
    ...(recovery ? { recovery } : {}),
    noteGroupReview,
    trayReview,
    errors,
    ...lockedPart(outcome),
    durationMs: (compiled.durationMs || 0) + (result?.durationMs || 0),
    undo: { available: Boolean(result?.undo?.available), transactionId: compiled.transactionId },
    summary: `Applied ${applied} of ${compiled.requested} planned canvas operation${compiled.requested === 1 ? '' : 's'}.${summaryLines.join('')}`,
  }
}

/** The checks' lines for the summary, in the order Em reads them (the framing line comes last). */
function reviewLines({ outcome, compiled, styleCheck, reviews }) {
  return [
    warningsLine(outcome.warnings),
    recommendationsLine(compiled.recommendations),
    integrityLine(outcome.layoutIntegrity),
    styleCheckSummary(styleCheck),
    layoutVisualSummary(reviews.layoutVisualReview),
    noteGroupReviewSummary(reviews.noteGroupReview),
    trayLine(reviews.trayReview),
  ]
}

async function commitProgram({ ctx, compiled, normalized, styleCards, illustrated, mode }) {
  const batch = {
    id: compiled.transactionId,
    transactionId: compiled.transactionId,
    goal: normalized.goal || 'Execute canvas program',
    operations: compiled.operations,
  }
  const result = await ctx.clientBridge.applyCanvasBatch(batch)
  compiled.warnings.push(...illustrated.failed)
  const outcome = batchOutcome(compiled, result, ctx.getStoreState?.()?.shapes)
  const { createdIds } = outcome
  const reviews = outcome.confirmed
    ? await reviewCommitted({ ctx, compiled, normalized, styleCards, createdIds, warnings: outcome.warnings })
    : NO_REVIEWS
  const { layoutVisualReview, noteGroupReview, trayReview } = reviews
  const styleCheck = styledPagesAnchor(compiled)?.styleCheck || null
  const confirmed = outcome.confirmed && !(noteGroupReview?.blocksUnqualifiedDone || trayReview?.ok === false)

  const summaryLines = reviewLines({ outcome, compiled, styleCheck, reviews })
  // New work lands where the person can see it: when it is out of sight, the
  // view moves gently to it (classic did; Espen, Nov 15 2026).
  const revealed = confirmed && !noteGroupReview?.framed?.framed
    ? await revealBuiltWork({ ctx, compiled, createdIds })
    : false
  summaryLines.push(framedLine(noteGroupReview, revealed))
  const recovery = recoveryFor({ ctx, compiled, styleCheck, confirmed, layoutVisualReview })
  return committedAnswer({ compiled, mode, result, outcome, confirmed, reviews, styleCheck, recovery, summaryLines })
}

export async function handler(args, ctx) {
  const normalized = normalizeCanvasProgramArgs(args)
  const mode = normalized.mode || 'commit'
  const styleCards = await loadStyleCardsForProgram(normalized.program, ctx)
  const illustrated = await illustrateForCommit(normalized, styleCards, mode, ctx)
  const compiled = compileForCtx({ styleCards, program: illustrated.program, mode, normalized, ctx })
  if (!compiled.ok) return blockedAnswer(compiled, mode)
  if (mode === 'preview') return previewAnswer(compiled, mode)
  return commitProgram({ ctx, compiled, normalized, styleCards, illustrated, mode })
}
