import { buildSceneGraph } from '../scene/sceneContract.js'
import { compileLayoutTemplate } from '../layout/compileLayoutTemplate.js'
import { PAGE_FORMATS, composeSeries, formatForCard } from '../layout/composePage.js'
import { checkStyledPages } from '../layout/styleCheck.js'
import { composeLayout } from '../layout/composeLayout.js'
import { LAYOUT_RECIPE_IDS, expandRecipe, recipeIdOf } from '../layout/recipes/index.js'
import { getLayoutTemplate, listLayoutTemplates } from '../layout/layoutTemplates.js'
import { TRAY_KIND_SPECS, normalizeTrayKind, planStagingTray } from '../layout/trayLayout.js'
import { planKeepTray } from '../layout/trayKeep.js'
import { isPersonsCopy } from '../../../src/canvas-engine/core/ownership.js'
import { besideHeld, liftOps, lockHolders, lockedOf, withHeldItems, withHolders } from '../layout/trayLocked.js'
import { clearForRedraw, idsThatGo, lockedRedraw, withFreeIds } from './clearForRedraw.js'
import { lockedError } from '../../../src/canvas-engine/core/boardLocks.js'
import { heldIn, keepInSight, pageStays, standIns, withoutTwins } from './lockedInRedraw.js'
import {
  findBestPackingRegion,
  packGrid,
  rectsIntersect,
  normalizeRect as geoNormalizeRect,
  unionRects as geoUnionRects,
} from '../tools/placement/geometry.js'
import { NOTE_SIZE_DEFAULTS } from '../../../src/canvas-engine/utils/noteSizeDefaults.js'
import { CATEGORY, NEUTRALS, STROKE } from '../../../src/canvas-engine/layout/boardTokens.js'
import {
  coerceProgramContent,
  coerceTrayItems,
  extractItemsFromShape,
  parseFontSize,
  resolveListSourceShape,
} from './listItems.js'

const SUPPORTED_VERSION = 1
export const DEFAULT_BUDGET = {
  maxCreates: 60,
  maxOps: 100,
  maxMs: 5000,
}
/** Absolute ceiling — trays/checklists may raise to this; beyond it we still block. */
export const HARD_BUDGET = {
  maxCreates: 200,
  maxOps: 260,
  maxMs: 15000,
}

/**
 * Model-supplied budgets may raise the ceiling, never tighten it.
 * A tight maxCreates (the usual "be safe" 8) was blocking 19-item checklist
 * drops before any notes landed.
 */
export function resolveExecutionBudget(budget = {}) {
  const requested = budget && typeof budget === 'object' && !Array.isArray(budget) ? budget : {}
  const requestedCreates = positiveNumber(requested.maxCreates)
  const requestedOps = positiveNumber(requested.maxOps)
  const requestedMs = positiveNumber(requested.maxMs)
  const tightened = []
  if (requestedCreates !== null && requestedCreates < DEFAULT_BUDGET.maxCreates) {
    tightened.push(`maxCreates ${requestedCreates}`)
  }
  if (requestedOps !== null && requestedOps < DEFAULT_BUDGET.maxOps) {
    tightened.push(`maxOps ${requestedOps}`)
  }
  return {
    maxCreates: raisedLimit(requestedCreates, 'maxCreates'),
    maxOps: raisedLimit(requestedOps, 'maxOps'),
    maxMs: requestedMs !== null ? Math.min(HARD_BUDGET.maxMs, requestedMs) : DEFAULT_BUDGET.maxMs,
    tightened,
  }
}

// A number above zero, or null for anything else (missing, zero, negative, not a number).
function positiveNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

// A requested limit may raise the default up to the hard ceiling, never lower it.
function raisedLimit(requested, key) {
  return requested !== null
    ? Math.min(HARD_BUDGET[key], Math.max(DEFAULT_BUDGET[key], requested))
    : DEFAULT_BUDGET[key]
}
const DEFAULT_NOTE_SIZE = { ...NOTE_SIZE_DEFAULTS.sticky }
const DEFAULT_LAYOUT = { type: 'grid', side: 'below', columns: 5, gap: 24, offsetX: 40, offsetY: 40 }
// Agent-built notes take the soft category set (A6-587); a person's picker keeps the bright set.
const DEFAULT_NOTE_STYLE = { color: CATEGORY.yellow }

export const CANVAS_PROGRAM_CAPABILITIES = {
  canvasProgramVersion: SUPPORTED_VERSION,
  supportedOps: ['createNotesAroundAnchors', 'createNotesUnderAnchors', 'placeSelection', 'stageArtifacts', 'keepTray', 'applyTemplate', 'applyTemplateSeries', 'composeStyledPages', 'composeLayout', 'composeRecipe', 'deleteShapes', 'delete'],
  layoutRecipes: [...LAYOUT_RECIPE_IDS],
  pageFormats: [...Object.keys(PAGE_FORMATS), 'board'],
  shapeTypes: ['note', 'card', 'document', 'text', 'image', 'frame', 'primitive'],
  templates: listLayoutTemplates().map(t => t.id),
  trayKinds: Object.keys(TRAY_KIND_SPECS),
  batch: { create: true, update: true, manipulate: true, maxOps: DEFAULT_BUDGET.maxOps },
  perception: { visualAnchors: true, imageInspection: false },
  transactions: { undo: true },
}

export function compileCanvasProgram({
  program,
  mode = 'commit',
  budget = {},
  storeState,
  visualAnchors = [],
  viewport = null,
  contentBounds = null,
  styleCards = {},
} = {}) {
  const startedAt = Date.now()
  const warnings = []
  const recommendations = []
  const errors = []
  const effectiveBudget = resolveExecutionBudget(budget)
  warnIfBudgetTightened(effectiveBudget, warnings)
  checkProgramHeader({ program, mode, errors })

  const scene = storeState ? buildSceneGraph(storeState, { budget: 'standard' }) : { shapes: [] }
  const { steps, anchors } = readProgramLists(program, errors)

  const operations = []
  const plannedAnchors = []
  const placementContext = {
    viewport: normalizeWorkspaceRect(viewport),
    contentBounds: normalizeWorkspaceRect(contentBounds),
  }

  if (errors.length === 0) {
    compileProgramSteps(steps, {
      anchors,
      scene,
      visualAnchors,
      warnings,
      errors,
      recommendations,
      placementContext,
      storeState,
      styleCards,
      operations,
      plannedAnchors,
    })
  }

  checkPlanBudget({ operations, effectiveBudget, warnings, errors })

  return {
    ok: errors.length === 0,
    mode,
    version: program?.version,
    capabilities: CANVAS_PROGRAM_CAPABILITIES,
    transactionId: `em-tx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    requested: operations.length,
    planned: errors.length === 0 ? operations.length : 0,
    operations: errors.length === 0 ? operations : [],
    plannedAnchors,
    contentValidation: summarizeContentValidation(plannedAnchors, errors),
    warnings,
    recommendations,
    errors,
    durationMs: Date.now() - startedAt,
  }
}

// Tell the caller when a budget tighter than the default was asked for and ignored.
function warnIfBudgetTightened(effectiveBudget, warnings) {
  if (effectiveBudget.tightened.length) {
    warnings.push(
      `Ignored a tighter execution budget (${effectiveBudget.tightened.join(', ')}); used the default ${effectiveBudget.maxCreates} creates / ${effectiveBudget.maxOps} ops so the requested notes can land.`,
    )
  }
}

// Read the program's steps and anchors as lists; a program with no steps is an error.
function readProgramLists(program, errors) {
  const steps = Array.isArray(program?.steps) ? program.steps : []
  const anchors = Array.isArray(program?.anchors) ? program.anchors : []
  if (steps.length === 0) errors.push('program.steps must include at least one operation')
  return { steps, anchors }
}

// Record what is wrong with the request before any step is compiled: the mode, the program, its version.
function checkProgramHeader({ program, mode, errors }) {
  if (mode !== 'preview' && mode !== 'commit') {
    errors.push(`Unsupported mode "${mode}". Use "preview" or "commit".`)
  }
  if (!program || typeof program !== 'object') {
    errors.push('program is required')
  }
  if (program?.version !== SUPPORTED_VERSION) {
    errors.push(`Unsupported canvas program version "${program?.version}". Expected ${SUPPORTED_VERSION}.`)
  }
}

// One compiler per canonical op name; each passes on only the inputs its compiler takes.
const STEP_COMPILERS = new Map([
  ['createNotesAroundAnchors', (step, { anchors, scene, visualAnchors, warnings, errors, placementContext, storeState }) => compileCreateNotesUnderAnchors({
    step,
    anchors,
    scene,
    visualAnchors,
    warnings,
    errors,
    placementContext,
    storeState,
  })],
  ['applyTemplate', (step, { scene, storeState, errors, warnings, recommendations, placementContext }) => compileApplyTemplate({
    step,
    scene,
    boardShapes: storeState?.shapes,
    errors,
    warnings,
    recommendations,
    placementContext,
  })],
  ['applyTemplateSeries', (step, { scene, storeState, errors, warnings, recommendations, placementContext }) => compileApplyTemplateSeries({
    step,
    scene,
    boardShapes: storeState?.shapes,
    errors,
    warnings,
    recommendations,
    placementContext,
  })],
  ['composeLayout', (step, { scene, storeState, errors, warnings, placementContext, styleCards }) => compileComposeLayout({
    step,
    scene,
    boardShapes: storeState?.shapes || {},
    errors,
    warnings,
    placementContext,
    styleCards,
  })],
  ['composeRecipe', (step, { scene, storeState, errors, warnings, placementContext, styleCards }) => compileComposeRecipe({
    step,
    scene,
    boardShapes: storeState?.shapes || {},
    errors,
    warnings,
    placementContext,
    styleCards,
  })],
  ['composeStyledPages', (step, { scene, storeState, errors, warnings, placementContext, styleCards }) => compileComposeStyledPages({
    step,
    scene,
    boardShapes: storeState?.shapes,
    errors,
    warnings,
    placementContext,
    styleCards,
  })],
  ['stageArtifacts', (step, { scene, errors, warnings, placementContext, storeState }) => compileStageArtifacts({
    step,
    scene,
    errors,
    warnings,
    placementContext,
    storeState,
  })],
  ['keepTray', (step, { errors, storeState }) => compileKeepTray({ step, errors, storeState })],
  ['placeSelection', (step, { anchors, scene, visualAnchors, warnings, errors }) => compilePlaceSelection({
    step,
    anchors,
    scene,
    visualAnchors,
    warnings,
    errors,
  })],
  ['deleteShapes', (step, { scene, errors }) => compileDeleteShapes({ step, scene, errors })],
])

// Compile each step in order into shared.operations and shared.plannedAnchors; an unknown op is an error.
function compileProgramSteps(steps, shared) {
  for (const step of steps) {
    const op = normalizeProgramOp(step?.op, step)
    const compileStep = STEP_COMPILERS.get(op)
    if (!compileStep) {
      shared.errors.push(`Unsupported canvas program op "${step?.op}"`)
      continue
    }
    const compiled = compileStep(step, shared)
    shared.operations.push(...compiled.operations)
    shared.plannedAnchors.push(...compiled.plannedAnchors)
  }
}

// Check the planned operations against the styled-page allowance and the execution budget.
function checkPlanBudget({ operations, effectiveBudget, warnings, errors }) {
  // Styled pages are deterministic shapes A6 drew itself, so they are counted
  // against their own allowance per page instead of the note ceiling.
  const styledOps = operations.filter(op => op.actionType === 'create' && [STYLED_PAGE_SOURCE, LAYOUT_PAGE_SOURCE].includes(op.params?.config?.meta?.source))
  const styledCreates = styledOps.length
  // Layout pages nest frames (a grid inside a page); count only page frames.
  const styledPages = styledOps.filter(op => op.params?.type === 'frame' && op.params?.config?.meta?.role !== 'layout-box').length
  if (styledCreates > styledPages * STYLED_PAGE_MAX_CREATES) {
    errors.push(`Styled pages plan ${styledCreates} shapes, over ${STYLED_PAGE_MAX_CREATES} per page; trim blocks or split pages.`)
  }
  const createCount = operations.filter(op => op.actionType === 'create').length - styledCreates
  const opCount = operations.length - styledCreates
  const overCreates = createCount > effectiveBudget.maxCreates
  const overOps = opCount > effectiveBudget.maxOps
  if ((overCreates || overOps) && createCount <= HARD_BUDGET.maxCreates && opCount <= HARD_BUDGET.maxOps) {
    warnings.push(
      `Program plans ${createCount} creates / ${operations.length} ops; raised the execution budget so the full request can land instead of blocking before any notes were created.`,
    )
  } else if (overCreates) {
    errors.push(`Program plans ${createCount} creates, over maxCreates ${HARD_BUDGET.maxCreates}`)
  } else if (overOps) {
    errors.push(`Program plans ${opCount} operations, over maxOps ${HARD_BUDGET.maxOps}`)
  }
}

// Summarize how much of the requested note content was mapped to anchors.
function summarizeContentValidation(plannedAnchors, errors) {
  return {
    ok: !errors.some(isContentValidationError),
    mappedAnchors: plannedAnchors.filter(anchor => anchor.contentMapped).length,
    notesRequested: plannedAnchors.reduce(
      (sum, anchor) => sum + (anchor.contentMapped ? (anchor.requested || 0) : 0),
      0,
    ),
    notesMapped: plannedAnchors.reduce((sum, anchor) => sum + (anchor.contentProvided || 0), 0),
    sources: plannedAnchors.map(anchor => ({
      label: anchor.label,
      source: anchor.contentSource || null,
      provided: anchor.contentProvided ?? null,
      requested: anchor.requested ?? null,
    })),
  }
}

function isContentValidationError(message) {
  const text = String(message || '')
  return /Missing content for anchor|requires content:|requires at least one anchor|Content array has|Content for anchor .+ has \d+ item/i.test(text)
}

// Other names Em uses for a step, and the canonical op each one means.
const OP_ALIASES = new Map([
  ['createNotesUnderAnchors', 'createNotesAroundAnchors'],
  ['moveSelectionToAnchor', 'placeSelection'],
  ['moveGroupToAnchor', 'placeSelection'],
  ['apply_template', 'applyTemplate'],
  ['applyLayoutTemplate', 'applyTemplate'],
  ['applyLayout', 'applyTemplate'],
  ['apply_template_series', 'applyTemplateSeries'],
  ['applyLayoutSeries', 'applyTemplateSeries'],
  ['composePage', 'composeStyledPages'],
  ['composeStyled', 'composeStyledPages'],
  ['styledPages', 'composeStyledPages'],
  ['layoutOptions', 'composeLayout'],
  ['composeLayoutOptions', 'composeLayout'],
  ['liveLayout', 'composeLayout'],
  ['recipe', 'composeRecipe'],
  ['layoutRecipe', 'composeRecipe'],
  ['compose_recipe', 'composeRecipe'],
  ['useRecipe', 'composeRecipe'],
  ['delete', 'deleteShapes'],
  ['deleteShapes', 'deleteShapes'],
  ['removeShapes', 'deleteShapes'],
  ['stage_artifacts', 'stageArtifacts'],
  ['stageInTray', 'stageArtifacts'],
  ['createTray', 'stageArtifacts'],
  ['dropZone', 'stageArtifacts'],
  ['keep_tray', 'keepTray'],
  ['keepThis', 'keepTray'],
  ['commitTray', 'keepTray'],
  ['keep', 'keepTray'],
])

function normalizeProgramOp(op, step) {
  if (op === 'composePages') return composePagesOp(step)
  return OP_ALIASES.has(op) ? OP_ALIASES.get(op) : op
}

// "composePages" means styled pages when it names a style or gives blocks, and a template series otherwise.
function composePagesOp(step) {
  const styled = !step?.templateId && (step?.styleId || (Array.isArray(step?.pages) && step.pages.some(page => Array.isArray(page?.blocks))))
  return styled ? 'composeStyledPages' : 'applyTemplateSeries'
}

/**
 * Compile a page (or two or three layout options) from layout trees into
 * live layout frames (layout/composeLayout.js). The model writes structure;
 * the card, when given, supplies the look; the canvas keeps it laid out.
 */
/**
 * A6-585 phase 4: redo a built page in place. The new tree is drawn at the
 * old page's spot, and every part that is still there keeps its id: the page
 * itself, any part with the same name, and any text that says the same thing
 * in the same box. Kept ids mean arrows, names and Em's notes about the page
 * still point at the right things. Parts that are gone are removed, new ones
 * added, all in the one transaction (one undo).
 */
function findReplacePage(boardShapes, ref) {
  const all = Object.values(boardShapes || {})
  const want = String(ref || '').replace(/\s+/g, ' ').trim().toLowerCase()
  const pages = all.filter(s => s.type === 'frame' && !s.parentId)
  const byId = pages.find(s => s.id === ref)
  if (byId) return { page: byId }
  const named = pages.filter(s => String(s.meta?.name || s.props?.label || '').replace(/\s+/g, ' ').trim().toLowerCase() === want)
  if (named.length > 1) return { ambiguous: named.map(s => s.id) }
  return { page: named[0] || null }
}

const plainText = value => String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()

// A step that compiles to nothing (it reported why in errors).
const noPlan = () => ({ operations: [], plannedAnchors: [] })

// Placement for work that goes exactly where it was asked to.
const preferredPlacement = () => ({ quality: 'preferred', side: 'self' })

const hasExplicitOrigin = step => Boolean(step.origin && Number.isFinite(step.origin.x) && Number.isFinite(step.origin.y))

// A layout op as a program operation.
const toProgramOp = op => ({ id: op.opId, actionType: op.actionType, params: op.params })

// Add the placement warning that matches how the placement turned out, if any.
function warnAboutPlacement(placement, warnings, messages) {
  const message = messages[placement.quality]
  if (message) warnings.push(message)
}

function keepIds(ops, oldPage, boardShapes) {
  const all = Object.values(boardShapes || {})
  const oldIds = frameDescendantIds(all, oldPage.id)
  const going = idsThatGo(oldIds, boardShapes)
  // A part a lock keeps on the board keeps its id too.
  const oldParts = going.map(id => boardShapes[id]).filter(Boolean)
  // A copy has its original's key and name, and may not take its place. On a page that is itself a copy, they are the parts.
  const parts = indexOldParts(isPersonsCopy(oldPage) ? oldParts : oldParts.filter(shape => !isPersonsCopy(shape)), oldPage.id)
  // The page is known from the start: a locked part stands in only for a part of its own page.
  const map = new Map(ops.filter(op => op.params?.config && !op.params.config.parentId).map(op => [op.params.config.id, oldPage.id]))
  const held = heldIn(oldIds, boardShapes)
  const stand = standIns(ops, { held, shapes: boardShapes, pages: [oldPage], taken: map })
  stand.byMark()
  takeOldIds(ops, { oldPage, parts, map, leftOut: stand.leftOut })
  stand.byPlace(going)
  const named = withFreeIds(stand.drawn(), boardShapes, going, map)
  const used = new Set([oldPage.id, ...map.values()])
  const removed = going.filter(id => !used.has(id))
  return { ops: named.operations, idOf: id => stand.idFor(id) || named.idOf(id), oldIds, kept: [...used], removed, held, standIns: stand.pairs() }
}

// Each new part that is an old one drawn again takes over its id; `map` says which.
function takeOldIds(ops, { oldPage, parts, map, leftOut }) {
  const used = new Set([oldPage.id])
  for (const op of ops) {
    const config = op.params?.config
    if (!config?.parentId || leftOut(config.id)) continue
    const oldId = oldPartIdFor(op, parts, map, used)
    if (oldId) { map.set(config.id, oldId); used.add(oldId) }
  }
}

// Look up the old page's parts (not the page itself) by recipe key, by name, and by the text a text box says.
function indexOldParts(oldParts, oldPageId) {
  const parts = { byKey: new Map(), byName: new Map(), byText: new Map() }
  for (const shape of oldParts) {
    if (shape.id !== oldPageId) indexOldPart(shape, parts)
  }
  return parts
}

function indexOldPart(shape, { byKey, byName, byText }) {
  // A recipe's part key ("step:2") outlives a renamed heading.
  if (shape.meta?.key) byKey.set(`${shape.type}|${shape.meta.key}`, shape.id)
  if (shape.meta?.name) byName.set(`${shape.type}|${shape.meta.name}`, shape.id)
  const text = plainText(shape.props?.content ?? shape.props?.text ?? shape.props?.label)
  if (shape.type === 'text' && text) byText.set(`${shape.parentId}|${text}`, shape.id)
}

// The old part a new part takes over, in order of trust: same key, same name, then same text in the same box.
function oldPartIdFor(op, { byKey, byName, byText }, map, used) {
  const { type, config } = op.params
  const unused = id => (id && !used.has(id) ? id : null)
  const keyed = unused(config.meta?.key && byKey.get(`${type}|${config.meta.key}`))
  if (keyed) return keyed
  const named = unused(config.meta?.name && byName.get(`${type}|${config.meta.name}`))
  if (named) return named
  if (type !== 'text') return null
  const parent = map.get(config.parentId) || config.parentId
  return unused(byText.get(`${parent}|${plainText(config.content ?? config.text)}`))
}

function compileComposeLayout({ step, scene, boardShapes = {}, errors, warnings, placementContext, styleCards }) {
  const card = findLayoutStyleCard(step, styleCards, warnings)
  const { trees, names } = readLayoutOptions(step)
  if (!trees.length) {
    errors.push('composeLayout requires "layout": { type: "stack" | "row" | "grid", children: [...] } or "options": [{ name, layout }, ...].')
    return noPlan()
  }
  const probe = composeLayout({ card, format: step.format, width: step.width, trees, names, origin: { x: 0, y: 0 }, idPrefix: 'probe' })
  if (!probe.ok) {
    errors.push(`composeLayout: ${probe.error}`)
    return noPlan()
  }
  const target = findLayoutPageToReplace(step, boardShapes, trees.length, errors)
  if (!target) return noPlan()
  const { oldPage } = target
  const placed = placeLayout({ step, oldPage, scene, frameSize: probe.size, placementContext })
  if (placed.placement.quality === 'collision-avoided') warnings.push('Placed the layout in open space to avoid covering existing content.')
  const result = composeLayout({ card, format: step.format, width: step.width, trees, names, origin: placed.origin, idPrefix: step.idPrefix || `layout-${Date.now().toString(36)}` })
  warnings.push(...result.warnings)
  const drawn = result.ops.map(toProgramOp)
  const { operations, reconcile } = oldPage
    ? redrawLayoutPage(drawn, oldPage, boardShapes, result.pages)
    : { ...drawBeside(drawn, boardShapes, result.pages), reconcile: null }
  const plannedAnchors = result.pages.map((pg, index) => layoutPageAnchor({ pg, index, card, placed, pageCount: result.pages.length, oldPage, reconcile }))
  return { operations, plannedAnchors, held: reconcile?.held || [], standIns: reconcile?.standIns || [] }
}

// The saved style card a layout is drawn in: the one named, else the only one saved, else none.
function findLayoutStyleCard(step, styleCards, warnings) {
  const saved = Object.keys(styleCards || {})
  const styleId = String(step.styleId || step.style || '').trim()
  const card = styleId ? styleCards?.[styleId] : (saved.length === 1 ? styleCards[saved[0]] : null)
  if (styleId && !card) warnings.push(`composeLayout: no saved style "${styleId}"; drew in A6's default look.${saved.length ? ` Saved styles: ${saved.join(', ')}.` : ''}`)
  return card
}

// One layout tree per option, with its name; a step with one "layout" is one unnamed option.
function readLayoutOptions(step) {
  const rawOptions = Array.isArray(step.options) ? step.options : [step.layout || step.tree || step.root].filter(Boolean)
  const trees = rawOptions.map(o => (o && typeof o === 'object' && (o.layout || o.tree) ? (o.layout || o.tree) : o))
  const names = rawOptions.map(o => (o && typeof o === 'object' && typeof o.name === 'string' ? o.name : ''))
  return { trees, names }
}

/**
 * The page a `replace` step redoes. Returns { oldPage } (null when the step
 * replaces nothing), or null after reporting a `replace` that cannot be done.
 */
function findLayoutPageToReplace(step, boardShapes, optionCount, errors) {
  const replaceRef = step.replace ?? step.replaceFrameId
  const found = replaceRef ? findReplacePage(boardShapes, replaceRef) : {}
  if (found.ambiguous) {
    errors.push(`composeLayout: "${replaceRef}" names ${found.ambiguous.length} pages (${found.ambiguous.join(', ')}). Replace one by its id.`)
    return null
  }
  const oldPage = found.page || null
  if (replaceRef && !oldPage) {
    errors.push(`composeLayout: nothing on the board is the page "${replaceRef}" to replace. Use the page's name or id from the build.`)
    return null
  }
  if (oldPage && optionCount > 1) {
    errors.push('composeLayout: replace redoes one page; give one layout, not options.')
    return null
  }
  if (oldPage && reportLocked('composeLayout', boardShapes, [oldPage.id], errors)) return null
  return { oldPage }
}

// A redo lands on the old page, an explicit origin is kept, anything else goes to open space.
function placeLayout({ step, oldPage, scene, frameSize, placementContext }) {
  if (oldPage) return { origin: { x: oldPage.x, y: oldPage.y }, placement: preferredPlacement() }
  if (hasExplicitOrigin(step)) return { origin: step.origin, placement: preferredPlacement() }
  return findClearTemplateOrigin({ scene, frameSize, preferredOrigin: { x: 120, y: 120 }, placementContext })
}

// Clear the old page, then draw the new one with the kept ids: one batch.
function redrawLayoutPage(drawn, oldPage, boardShapes, pages) {
  const reconcile = keepIds(drawn, oldPage, boardShapes)
  const operations = [
    ...clearForRedraw({ id: `op-replace-layout-${oldPage.id}`, ids: reconcile.oldIds, shapes: boardShapes, reason: 'replace-layout-template', redrawn: [oldPage.id] }),
    ...reconcile.ops,
  ]
  renamePages(pages, reconcile.idOf)
  return { operations: keepInSight(operations, { held: reconcile.held, shapes: boardShapes }), reconcile }
}

// A new page, drawn without taking an id that is in use on the board.
function drawBeside(drawn, boardShapes, pages) {
  const { operations, idOf } = withFreeIds(drawn, boardShapes)
  renamePages(pages, idOf)
  return { operations }
}

// The drawn pages say the ids their frame and named parts ended up with.
function renamePages(pages, idOf) {
  for (const pg of pages) {
    pg.frameId = idOf(pg.frameId)
    if (pg.names) pg.names = Object.fromEntries(Object.entries(pg.names).map(([name, id]) => [name, idOf(id)]))
  }
}

// Report a page or tray that cannot be drawn again because it is locked. True when there is one.
function reportLocked(what, boardShapes, pageIds, errors) {
  const locked = lockedRedraw(boardShapes, pageIds)
  if (locked) errors.push(`${what}: ${locked}`)
  return Boolean(locked)
}

function layoutPageAnchor({ pg, index, card, placed, pageCount, oldPage, reconcile }) {
  return {
    label: pg.label,
    source: `compose-layout${card ? `:${card.id}` : ''}`,
    frameId: pg.frameId,
    rect: pg.rect,
    side: 'self',
    fill: pg.fill,
    shrink: pg.shrink,
    placement: placed.placement,
    seriesIndex: index,
    seriesLength: pageCount,
    liveLayout: true,
    ...(pg.names && Object.keys(pg.names).length ? { names: pg.names } : {}),
    ...(reconcile ? { replaced: { page: oldPage.id, kept: reconcile.kept.length, removed: reconcile.removed.length, added: reconcile.ops.length - reconcile.kept.length } } : {}),
  }
}

/**
 * A6-587 layout recipes: one call (timeline, matrix, screens, journey) expands named
 * inputs into a live layout on the board tokens, through compileComposeLayout.
 * The root keeps meta.recipe = { id, inputs, style }, so `replace` re-runs
 * the recipe with changed inputs (merged over the stored ones), keeps the
 * person's style, and keeps part ids. `to` links become arrows bound to the
 * parts; on a redo, an arrow that still applies is kept and one that does
 * not is removed.
 *
 * Style precedence: `style` this call > the style stored on the board's recipe
 * (what the person asked earlier here) > a saved style card (composeLayout
 * reads it) > recipe defaults > tokens.
 */
const RECIPE_STEP_KEYS = new Set(['op', 'recipe', 'id', 'kind', 'inputs', 'style', 'styleId', 'replace', 'replaceFrameId', 'origin', 'idPrefix'])

/**
 * Find the board a recipe step asks to redo. Returns { oldPage } (null when
 * the step replaces nothing), or null after reporting a `replace` that names
 * several boards or none.
 */
function findRecipeReplacePage(step, boardShapes, errors) {
  const replaceRef = step.replace ?? step.replaceFrameId
  const found = replaceRef ? findReplacePage(boardShapes, replaceRef) : {}
  if (found.ambiguous) {
    errors.push(`composeRecipe: "${replaceRef}" names ${found.ambiguous.length} boards (${found.ambiguous.join(', ')}). Replace one by its id.`)
    return null
  }
  const oldPage = found.page || null
  if (replaceRef && !oldPage) {
    errors.push(`composeRecipe: nothing on the board is "${replaceRef}" to replace. Use the board's name or id from the build.`)
    return null
  }
  return { oldPage }
}

/** The recipe an earlier build stored on a board's root, or null. */
function storedRecipeOf(oldPage) {
  return oldPage?.meta?.recipe && typeof oldPage.meta.recipe === 'object' ? oldPage.meta.recipe : null
}

/** The recipe id this step names, else the stored one. Reports an unknown recipe and returns null. */
function resolveRecipeId(step, stored, errors) {
  const id = recipeIdOf(step.recipe ?? step.id ?? step.kind ?? stored?.id)
  if (!id) errors.push(`composeRecipe: no layout recipe "${step.recipe ?? ''}". Recipes: ${LAYOUT_RECIPE_IDS.join(', ')}.`)
  return id
}

/**
 * This call's inputs and style laid over the stored ones (same recipe only).
 * Inputs are step.inputs, or the recipe's fields given on the step itself.
 */
function mergeRecipeInputs(step, stored, id) {
  const given = step.inputs && typeof step.inputs === 'object'
    ? step.inputs
    : Object.fromEntries(Object.entries(step).filter(([k]) => !RECIPE_STEP_KEYS.has(k)))
  const same = stored?.id === id
  const inputs = { ...(same && stored.inputs ? stored.inputs : {}), ...given }
  const style = { ...(same && stored.style ? stored.style : {}), ...(step.style && typeof step.style === 'object' ? step.style : {}) }
  return { inputs, style }
}

/** The composeLayout step that draws an expanded recipe as one board. */
function recipeLayoutStep(step, id, oldPage, expanded) {
  return {
    format: 'board',
    width: expanded.width,
    options: [{ name: expanded.label, layout: expanded.tree }],
    ...(step.styleId || step.styleCard ? { styleId: step.styleId || step.styleCard } : {}),
    ...(oldPage ? { replace: oldPage.id } : {}),
    ...(step.origin ? { origin: step.origin } : {}),
    idPrefix: step.idPrefix || `${id}-${Date.now().toString(36)}`,
  }
}

/** Store the recipe on the root frame so a redo can re-run it. Returns the root's id. */
function tagRecipeRoot(creates, id, inputs, expanded) {
  const root = creates.find(op => op.params?.type === 'frame' && !op.params.config.parentId)
  if (root) root.params.config.meta = { ...root.params.config.meta, recipe: { id, inputs, style: expanded.style } }
  return root?.params.config.id
}

/** The arrows an earlier build of this board drew for its links. A person's copy of one, anywhere on the board, is not among them. */
function oldRecipeArrows(oldPage, boardShapes) {
  return oldPage ? Object.values(boardShapes).filter(s => s.type === 'arrow' && s.meta?.recipeRoot === oldPage.id && !isPersonsCopy(s)) : []
}

/** One create op for a link arrow between two parts, centre to centre. */
function recipeArrowOp({ from, to, link, key, index, rootId }) {
  const [fx, fy, tx, ty] = [from.x + from.w / 2, from.y + from.h / 2, to.x + to.w / 2, to.y + to.h / 2]
  const x = Math.min(fx, tx)
  const y = Math.min(fy, ty)
  return {
    id: `op-recipe-arrow-${index}-${rootId}`,
    actionType: 'create',
    params: {
      type: 'arrow',
      config: {
        id: `${rootId}-arrow-${index}-${Date.now().toString(36)}`,
        x, y, startX: fx - x, startY: fy - y, endX: tx - x, endY: ty - y,
        ...linkAnchors(from, to),
        color: NEUTRALS.ink,
        strokeWidth: STROKE.regular,
        arrowheadEnd: 'arrow',
        // A flow between screens reads as right angles, like a prototype link;
        // a recipe can ask for a straight one (a journey's stage to stage).
        routing: link.routing === 'direct' ? 'direct' : 'elbow',
        meta: { source: LAYOUT_PAGE_SOURCE, role: 'link', key, recipeRoot: rootId },
      },
    },
  }
}

/**
 * Links: an arrow from a part to the screen it opens, or a journey's stage to
 * the next. Returns the new arrows to draw and the keys of every link still
 * wanted; a link whose old arrow is still on the board gets no new one.
 */
function planRecipeArrows({ links, byKey, oldArrows, rootId }) {
  const wanted = new Set()
  const arrows = []
  for (const link of links) {
    const from = byKey.get(link.from)
    const to = byKey.get(link.to)
    if (!from || !to) continue
    const key = `link:${link.from}->${link.to}`
    wanted.add(key)
    if (oldArrows.some(a => a.meta?.key === key)) continue
    arrows.push(recipeArrowOp({ from, to, link, key, index: arrows.length, rootId }))
  }
  return { arrows, wanted }
}

function compileComposeRecipe({ step, scene, boardShapes = {}, errors, warnings, placementContext, styleCards }) {
  const none = { operations: [], plannedAnchors: [] }
  const replace = findRecipeReplacePage(step, boardShapes, errors)
  if (!replace) return none
  const { oldPage } = replace
  const stored = storedRecipeOf(oldPage)
  const id = resolveRecipeId(step, stored, errors)
  if (!id) return none
  const { inputs, style } = mergeRecipeInputs(step, stored, id)
  const expanded = expandRecipe(id, inputs, style)
  if (expanded.error) {
    errors.push(`composeRecipe: ${expanded.error}`)
    return none
  }
  warnings.push(...expanded.notes.map(note => `composeRecipe ${id}: ${note}`))
  const compiled = compileComposeLayout({
    step: recipeLayoutStep(step, id, oldPage, expanded),
    scene,
    boardShapes,
    errors,
    warnings,
    placementContext,
    styleCards,
  })
  if (!compiled.operations.length) return compiled
  const creates = compiled.operations.filter(op => op.actionType === 'create')
  const rootId = tagRecipeRoot(creates, id, inputs, expanded)
  const byKey = recipePartsByKey(creates, compiled.standIns)
  const oldArrows = oldRecipeArrows(oldPage, boardShapes)
  const { arrows, wanted } = planRecipeArrows({ links: expanded.links || [], byKey, oldArrows, rootId })
  const stale = oldArrows.filter(a => !wanted.has(a.meta?.key)).map(a => a.id)
  const operations = [
    ...compiled.operations,
    ...clearForRedraw({ id: `op-recipe-arrows-${rootId}`, ids: stale, shapes: boardShapes, reason: 'replace-layout-template' }),
    ...arrows,
  ]
  const plannedAnchors = compiled.plannedAnchors.map(anchor => ({ ...anchor, source: `layout-recipe:${id}`, recipe: id }))
  const held = [...compiled.held, ...heldIn(stale, boardShapes)]
  return { operations: keepInSight(operations, { held, shapes: boardShapes }), plannedAnchors }
}

// The recipe's parts a link can name, by key: the new ones, and the locked ones that stand in for a new one.
function recipePartsByKey(creates, standIns) {
  const parts = [...creates.map(op => op.params.config), ...standIns.map(({ config, shape }) => ({ ...shape, meta: config.meta }))]
  return new Map(parts.filter(part => part.meta?.key).map(part => [part.meta.key, part]))
}

/**
 * Where a recipe link meets its ends (A6-593): it leaves the part's facing
 * side and lands on the target at the part's own height (or across), so a
 * link to the next screen reads as one straight line from the link, not an
 * elbow to the middle of the screen.
 */
export function linkAnchors(from, to) {
  const clamp = v => Math.min(0.9, Math.max(0.1, v))
  const sideways = to.x >= from.x + from.w || to.x + to.w <= from.x
  if (sideways) {
    const right = to.x >= from.x + from.w
    const t = clamp((from.y + from.h / 2 - to.y) / (to.h || 1))
    return {
      startBinding: { shapeId: from.id, anchor: { side: right ? 'e' : 'w', t: 0.5 } },
      endBinding: { shapeId: to.id, anchor: { side: right ? 'w' : 'e', t, level: true } },
    }
  }
  const down = to.y >= from.y + from.h / 2
  const t = clamp((from.x + from.w / 2 - to.x) / (to.w || 1))
  return {
    startBinding: { shapeId: from.id, anchor: { side: down ? 's' : 'n', t: 0.5 } },
    endBinding: { shapeId: to.id, anchor: { side: down ? 'n' : 's', t, level: true } },
  }
}

const STYLED_PAGE_SOURCE = 'layout:compose-page'
const LAYOUT_PAGE_SOURCE = 'layout:compose-layout'
/** A dense postcard is ~50 shapes; more than this per page is not a readable page. */
export const STYLED_PAGE_MAX_CREATES = 120

/**
 * Compile pages drawn in a saved style card (see layout/composePage.js). The
 * model picks the format and supplies ordered content blocks per page; the
 * card supplies the look. One page or a series lands in one transaction.
 */
function compileComposeStyledPages({ step, scene, boardShapes, errors, warnings, placementContext, styleCards }) {
  const card = findStyledPageCard(step, styleCards, errors)
  if (!card) return noPlan()
  const pages = readStyledPages(step, errors)
  if (!pages) return noPlan()
  const grid = styledPageGrid(step, card, pages.length, warnings)
  const replaced = findStyledPagesToReplace(step, scene, warnings)
  if (reportLocked('composeStyledPages', boardShapes, replaced.map(frame => frame.id), errors)) return noPlan()
  const placed = placeStyledPages({ step, scene, replaced, seriesSize: grid.seriesSize, placementContext })
  if (placed.placement.quality === 'collision-avoided') warnings.push('Placed the pages in open space to avoid covering existing content.')

  const result = composeSeries({
    card,
    format: grid.formatKey,
    pages,
    origin: placed.origin,
    columns: grid.columns,
    ...styledPageChrome(step),
    idPrefix: step.idPrefix || `styled-${Date.now().toString(36)}`,
  })
  warnings.push(...(result.warnings || []))
  if (!result.ok) {
    errors.push(`composeStyledPages: ${result.error}`)
    return noPlan()
  }
  const styleCheck = checkStyledPages({ card, result, size: grid.size, footerGiven: typeof step.footer === 'string' && step.footer.trim().length > 0 })
  const removeIds = replaced.flatMap(frame => frameDescendantIds(scene.shapes || [], frame.id))
  const held = heldIn(removeIds, boardShapes)
  const drawn = drawnOverPages(result.ops.map(toProgramOp), { held, replaced, removeIds, boardShapes })
  renamePages(result.pages, drawn.idOf)
  const operations = [
    ...clearForRedraw({ id: `op-replace-styled-${replaced[0]?.id}`, ids: removeIds, shapes: boardShapes, reason: 'replace-layout-template', redrawn: replaced.map(frame => frame.id) }),
    ...drawn.operations,
  ]
  const plannedAnchors = result.pages.map((pg, index) => styledPageAnchor({ pg, index, pages, card, grid, placed, styleCheck, replaced }))
  return { operations: keepInSight(operations, { held, shapes: boardShapes }), plannedAnchors }
}

// The new pages with free ids. A page drawn where an old one was takes over its id when a locked part stays in it.
function drawnOverPages(ops, { held, replaced, removeIds, boardShapes }) {
  const taken = new Map()
  if (held.length) {
    for (const { params: { config } } of ops.filter(op => op.params.type === 'frame' && !op.params.config.parentId)) {
      const old = replaced.find(frame => Math.abs(frame.x - config.x) < 1 && Math.abs(frame.y - config.y) < 1)
      if (old) taken.set(config.id, old.id)
    }
  }
  return drawnAround(ops, { held, pages: replaced.map(frame => boardShapes?.[frame.id]), removeIds, boardShapes, taken })
}

// New parts with free ids, without the ones a locked part stands in for.
function drawnAround(ops, { held, pages, removeIds, boardShapes, taken }) {
  const going = idsThatGo(removeIds, boardShapes)
  const around = withoutTwins(ops, { held, shapes: boardShapes, going, pages, taken })
  const named = withFreeIds(around.operations, boardShapes, going, around.taken)
  return { operations: named.operations, idOf: id => around.idFor(id) || named.idOf(id) }
}

// The style card the pages are drawn in: the one named, else the only one saved. Reports when there is none.
function findStyledPageCard(step, styleCards, errors) {
  const saved = Object.keys(styleCards || {})
  const styleId = String(step.styleId || step.style || '').trim() || (saved.length === 1 ? saved[0] : '')
  const card = styleCards?.[styleId]
  if (!card) {
    errors.push(`composeStyledPages: no saved style "${styleId || '(missing styleId)'}". ${saved.length ? `Saved styles: ${saved.join(', ')}.` : 'Read a style first with read_style.'}`)
  }
  return card
}

// The pages to draw (or "blocks" for one page): 1 to 12 of them, else null after reporting why.
function readStyledPages(step, errors) {
  const rawPages = Array.isArray(step.pages) ? step.pages : Array.isArray(step.blocks) ? [{ title: step.title, blocks: step.blocks }] : []
  const pages = rawPages.filter(page => page && typeof page === 'object')
  if (!pages.length) {
    errors.push('composeStyledPages requires "pages": [{ blocks: [...] }] (or "blocks" for one page).')
    return null
  }
  if (pages.length > 12) {
    errors.push('composeStyledPages supports at most 12 pages in one transaction.')
    return null
  }
  return pages
}

// Page format, page size, and the grid the series is laid out in.
function styledPageGrid(step, card, pageCount, warnings) {
  // No format given: follow the style's own page shape (a tall poster stays a poster).
  const cardFormat = formatForCard(card)
  const formatKey = PAGE_FORMATS[step.format] ? step.format : cardFormat
  if (step.format && !PAGE_FORMATS[step.format]) warnings.push(`Unknown format "${step.format}"; used ${cardFormat}. Formats: ${Object.keys(PAGE_FORMATS).join(', ')}.`)
  const size = PAGE_FORMATS[formatKey]
  const columns = Math.max(1, Math.min(pageCount, Number(step.columns) > 0 ? Math.floor(Number(step.columns)) : Math.min(pageCount, 6)))
  const gap = Math.round(Math.min(size.w, size.h) * 0.08)
  const rows = Math.ceil(pageCount / columns)
  const seriesSize = { w: columns * size.w + (columns - 1) * gap, h: rows * size.h + (rows - 1) * gap }
  return { formatKey, size, columns, gap, seriesSize }
}

// A revision replaces the pages it fixes: delete them and draw the new set
// where the old one started, in the same undoable batch.
function findStyledPagesToReplace(step, scene, warnings) {
  const replaceIds = [...new Set([step.replace, step.replaceFrameIds, step.replaceFrameId].flat().filter(id => typeof id === 'string' && id))]
  const replaced = (scene.shapes || []).filter(shape => replaceIds.includes(shape.id) && shape.type === 'frame')
  const missing = replaceIds.filter(id => !replaced.some(shape => shape.id === id))
  if (missing.length) warnings.push(`Could not find page frame(s) ${missing.join(', ')} to replace.`)
  return replaced
}

function placeStyledPages({ step, scene, replaced, seriesSize, placementContext }) {
  if (hasExplicitOrigin(step)) return { origin: step.origin, placement: preferredPlacement() }
  if (replaced.length) {
    return { origin: { x: Math.min(...replaced.map(f => f.x)), y: Math.min(...replaced.map(f => f.y)) }, placement: preferredPlacement() }
  }
  return findClearTemplateOrigin({ scene, frameSize: seriesSize, preferredOrigin: { x: 120, y: 120 }, placementContext })
}

// Footer, tagline, nav and vary pass through when they have the right type, trimmed to fit.
function styledPageChrome(step) {
  return {
    footer: typeof step.footer === 'string' ? step.footer.slice(0, 60) : undefined,
    tagline: typeof step.tagline === 'string' ? step.tagline.slice(0, 80) : undefined,
    nav: typeof step.nav === 'string' ? step.nav.slice(0, 24) : undefined,
    vary: typeof step.vary === 'boolean' ? step.vary : undefined,
  }
}

function styledPageAnchor({ pg, index, pages, card, grid, placed, styleCheck, replaced }) {
  const { size, gap, columns } = grid
  return {
    label: pages[index].title || `${card.name} ${index + 1}`,
    source: `styled-pages:${card.id}`,
    frameId: pg.frameId,
    rect: {
      x: placed.origin.x + (index % columns) * (size.w + gap),
      y: placed.origin.y + Math.floor(index / columns) * (size.h + gap),
      w: size.w,
      h: size.h,
    },
    side: 'self',
    fill: pg.fill,
    shrink: pg.shrink,
    placement: placed.placement,
    seriesIndex: index,
    seriesLength: pages.length,
    ...(index === 0 ? { styleCheck, styleId: card.id, replacedFrameIds: replaced.map(f => f.id) } : {}),
  }
}

/**
 * Compile several independent template pages as one spatial sequence. The
 * model supplies page meaning; A6 owns the series geometry and unique ids.
 */
function compileApplyTemplateSeries({ step, scene, boardShapes, errors, warnings, recommendations, placementContext }) {
  const template = findTemplate(step, errors)
  if (!template) return noPlan()
  const pages = readSeriesPages(step, errors)
  if (!pages) return noPlan()

  const { columns, gap, seriesSize } = seriesGrid(step, template, pages.length)
  const placed = hasExplicitOrigin(step)
    ? { origin: step.origin, placement: preferredPlacement() }
    : findClearTemplateOrigin({
        scene,
        frameSize: seriesSize,
        preferredOrigin: { x: 120, y: 120 },
        placementContext,
      })
  warnAboutPlacement(placed.placement, warnings, {
    'collision-avoided': `Placed the ${pages.length}-page series in open space to avoid covering existing content.`,
    approximate: `Placement for the ${pages.length}-page series is approximate; review it before treating the layout as final.`,
  })

  const operations = []
  const plannedAnchors = []
  const seriesPrefix = step.idPrefix || `series-${Date.now().toString(36)}`
  pages.forEach((page, index) => {
    const col = index % columns
    const row = Math.floor(index / columns)
    const origin = {
      x: Math.round(placed.origin.x + col * (template.frame.w + gap)),
      y: Math.round(placed.origin.y + row * (template.frame.h + gap)),
    }
    const compiled = compileLayoutTemplate({
      template,
      content: page.content || {},
      origin,
      title: page.title,
      idPrefix: `${seriesPrefix}-page-${index + 1}`,
    })
    warnings.push(...compiled.warnings.map(message => `Page ${index + 1}: ${message}`))
    recommendations.push(...compiled.recommendations.map(item => ({
      ...item,
      templateId: template.id,
      variantId: compiled.variantId,
      page: index + 1,
    })))
    operations.push(...compiled.ops.map(toProgramOp))
    plannedAnchors.push({
      label: page.title || page.content?.title || `${template.name} ${index + 1}`,
      source: `template-series:${template.id}`,
      rect: { x: origin.x, y: origin.y, w: template.frame.w, h: template.frame.h },
      side: 'self',
      requested: compiled.ops.length,
      variantId: compiled.variantId,
      recommendations: compiled.recommendations,
      placement: placed.placement,
      seriesIndex: index,
      seriesLength: pages.length,
    })
  })

  return { operations: withFreeIds(operations, boardShapes).operations, plannedAnchors }
}

// The layout template a step names, or null after listing the ones that exist.
function findTemplate(step, errors) {
  const templateId = step.templateId || step.template || step.id
  const template = getLayoutTemplate(templateId)
  if (!template) {
    const available = listLayoutTemplates().map(t => t.id).join(', ') || '(none)'
    errors.push(`Unknown layout template "${templateId}". Available templates: ${available}.`)
  }
  return template
}

// The series' pages: 1 to 12 of them, else null after reporting why.
function readSeriesPages(step, errors) {
  const pages = Array.isArray(step.pages) ? step.pages.filter(page => page && typeof page === 'object') : []
  if (!pages.length) {
    errors.push('applyTemplateSeries requires at least one page in "pages".')
    return null
  }
  if (pages.length > 12) {
    errors.push('applyTemplateSeries supports at most 12 pages in one transaction.')
    return null
  }
  return pages
}

function seriesGrid(step, template, pageCount) {
  const requestedColumns = Number(step.columns)
  const columns = Number.isFinite(requestedColumns) && requestedColumns > 0
    ? Math.min(pageCount, Math.floor(requestedColumns))
    : pageCount
  const gap = Number.isFinite(Number(step.gap)) ? Math.max(24, Number(step.gap)) : 96
  const rows = Math.ceil(pageCount / columns)
  const seriesSize = {
    w: columns * template.frame.w + Math.max(0, columns - 1) * gap,
    h: rows * template.frame.h + Math.max(0, rows - 1) * gap,
  }
  return { columns, gap, seriesSize }
}

/**
 * Compile a stageArtifacts step — the "placed here for now" tray.
 *
 * Multi-artifact drops read as mess when each piece finds its own free slot.
 * This op puts them in one labelled frame with divider rules and a uniform grid
 * per section, so the human can scan, drag pieces out, or move the whole tray.
 */
function compileStageArtifacts({ step, scene, errors, warnings, placementContext, storeState }) {
  const boardShapes = storeState?.shapes
  const wanted = readTrayStep({ step, scene, errors, warnings, storeState })
  if (!wanted) return noPlan()
  const { asked, held, inTray, holders, existingFrame } = wanted
  const idPrefix = trayIdPrefix(step, existingFrame)

  // Plan once at a provisional origin to learn the tray's size, then place that
  // rect in open space and re-plan so ids and geometry stay in one pass.
  const probed = probeTray({ asked, held, inTray, step, existingFrame, boardShapes, idPrefix, errors })
  if (!probed) return noPlan()
  const { items, probe, stays } = probed
  const isHeld = item => held.some(shape => shape.id === item.adoptId)
  const adoptedIds = items.filter(item => item.adoptId && !isHeld(item)).map(item => item.adoptId)

  const { origin, placement } = placeTray({ step, existingFrame, scene, adoptedIds, frame: probe.frame, placementContext, warnings })
  const planned = safePlanTray({ items, step, origin, idPrefix, errors })
  if (!planned) return noPlan()
  warnings.push(...planned.warnings)

  const { operations, frameId, replacedIds } = drawTray({ planned, scene, existingFrame, adoptedIds, holders, stays, boardShapes, held, inTray })
  return {
    operations,
    plannedAnchors: [stagedTrayAnchor({ planned, frameId, items, adoptedIds, existingFrame, replacedIds, placement, leftAlone: items.filter(isHeld).map(item => item.adoptId) })],
  }
}

/**
 * What a stageArtifacts step asks for: the tray it redoes, if any, the items to
 * stage, and what a lock keeps in place. Null after reporting why there is
 * nothing to stage.
 */
function readTrayStep({ step, scene, errors, warnings, storeState }) {
  const named = normalizeTrayItems(step, scene, warnings, errors, storeState)
  if (!named) return null
  if (!named.length) {
    errors.push('stageArtifacts requires at least one item in "items" (or resolvable ids in "adopt").')
    return null
  }

  const existingFrame = findTrayToReplace(step, scene, warnings)
  const boardShapes = storeState?.shapes
  if (existingFrame && reportLocked('stageArtifacts', boardShapes, [existingFrame.id], errors)) return null
  // What a lock keeps in the old tray has a cell in the new one, and is not adopted: it stays where it is.
  // Nor is a frame or group that holds a locked part: moving it would take that part along, or cut it off.
  const kept = heldForTray({ named, scene, existingFrame, boardShapes })
  if (!kept.asked.length) {
    errors.push(allLocked(named, boardShapes))
    return null
  }
  return { ...kept, existingFrame }
}

// The start of every id in the tray: the step's own, the old tray's, or a new one.
function trayIdPrefix(step, existingFrame) {
  return step.idPrefix
    || (existingFrame ? idPrefixFromFrameId(existingFrame.id) : `tray-${Date.now().toString(36)}`)
}

/** The operations that draw a planned tray, with the id its frame gets and the ids of the old tray it clears. */
function drawTray({ planned, scene, existingFrame, adoptedIds, holders, stays, boardShapes, held, inTray }) {
  const replacedIds = existingFrame
    ? trayIdsToClear(scene.shapes || [], existingFrame.id, [...adoptedIds, ...holders])
    : []
  const drawn = drawnAround(besideHeld(planned.ops.map(toProgramOp), stays ? held : [], boardShapes), {
    held,
    pages: [boardShapes?.[existingFrame?.id]],
    // A tray that moves away from a locked part gets a frame of its own: the old one is still there while its items move over.
    removeIds: stays || !adoptedIds.length ? replacedIds : replacedIds.filter(id => id !== existingFrame.id),
    boardShapes,
    taken: inTray.length && stays ? new Map([[planned.frameId, existingFrame.id]]) : undefined,
  })
  const frameId = drawn.idOf(planned.frameId)
  const operations = existingFrame
    ? redrawTray({ ops: drawn.operations, frameId, existingFrame, replacedIds, adoptedIds, holders, stays, boardShapes, held, inTray })
    : keepInSight(drawn.operations, { held, shapes: boardShapes })
  return { operations, frameId, replacedIds }
}

/**
 * What a staged tray leaves in place: the parts a lock keeps in the old tray,
 * and the frames and groups it should adopt that hold a locked one (`holders`),
 * with all in them. `inTray` are those in the old tray. A holder from elsewhere
 * on the board stays there, so it is not one of the items `asked` for.
 */
function heldForTray({ named, scene, existingFrame, boardShapes }) {
  const inside = existingFrame ? frameDescendantIds(scene.shapes || [], existingFrame.id) : []
  const locked = heldIn(inside, boardShapes)
  const holders = lockHolders(named.map(item => item.adoptId), locked, boardShapes)
  const held = withHolders(locked, holders, boardShapes)
  const asked = named.filter(item => !holders.includes(item.adoptId) || inside.includes(item.adoptId))
  return { asked, held, inTray: held.filter(shape => inside.includes(shape.id)), holders }
}

/** Why there is nothing to stage: all that was asked for is locked, or holds a locked part. */
const allLocked = (items, boardShapes) => `stageArtifacts: ${lockedError(lockedOf(items.map(item => item.adoptId), boardShapes))}`

/**
 * The tray planned at a provisional origin, with the items in it. What a lock
 * keeps has a cell in it, unless the tray is drawn somewhere else (`stays`).
 */
function probeTray({ asked, held, inTray, step, existingFrame, boardShapes, idPrefix, errors }) {
  const plan = items => safePlanTray({ items, step, origin: { x: 0, y: 0 }, idPrefix, errors })
  const items = withHeldItems(asked, inTray, { groupBy: step.groupBy })
  const probe = plan(items)
  if (!probe) return null
  const at = hasExplicitOrigin(step) ? step.origin : existingFrame
  if (!inTray.length || pageStays({ ...probe.frame, x: at.x, y: at.y }, existingFrame, inTray)) return { items, probe, stays: true }
  const free = asked.filter(item => !held.some(shape => shape.id === item.adoptId))
  if (!free.length) {
    errors.push(allLocked(asked, boardShapes))
    return null
  }
  const moved = plan(free)
  return moved && { items: free, probe: moved, stays: false }
}

// The old tray and all it holds, without the items the new one adopts and what those hold.
function trayIdsToClear(shapes, frameId, adoptedIds) {
  const staying = new Set(adoptedIds.flatMap(id => frameDescendantIds(shapes, id)))
  return frameDescendantIds(shapes, frameId).filter(id => !staying.has(id))
}

/**
 * A tray drawn again in place: the old one is cleared, then the new one drawn.
 * Deleting the frame takes along all it holds, also items the new tray adopts.
 * So when it adopts any, the frame stays and is updated, and those items get
 * their new place before the rest is cleared. The same when it stays around a
 * frame or group that holds a locked part (`holders`).
 */
function redrawTray({ ops, frameId, existingFrame, replacedIds, adoptedIds, holders, stays, boardShapes, held, inTray }) {
  const clear = ids => clearForRedraw({ id: `op-replace-${existingFrame.id}`, ids, shapes: boardShapes, reason: 'replace-staging-tray', redrawn: [existingFrame.id] })
  // One whose own frame goes is loose on the board, where it was, like a locked part.
  const loose = holders.filter(id => replacedIds.includes(boardShapes[id].parentId) && !(stays && boardShapes[id].parentId === existingFrame.id))
  const freed = loose.map(id => ({ id: `op-free-${id}`, actionType: 'update', params: { id, type: boardShapes[id].type, config: { id, parentId: null } } }))
  if (!adoptedIds.length && !(stays && holders.length)) return keepInSight([...freed, ...clear(replacedIds), ...ops], { held, shapes: boardShapes })
  const [frame, ...parts] = ops
  const keepsFrame = frameId === existingFrame.id
  return keepInSight([
    ...freed,
    // Around a locked part the frame is drawn over itself: an update that moves it would take a locked group along.
    keepsFrame && !inTray.length ? { ...frame, actionType: 'update', params: { id: frameId, ...frame.params } } : frame,
    ...parts.filter(op => op.actionType === 'update'),
    ...clear(replacedIds.filter(id => !keepsFrame || id !== existingFrame.id)),
    ...parts.filter(op => op.actionType !== 'update'),
    ...(held.length ? liftOps(`op-adopted-front-${frameId}`, adoptedIds) : []),
  ], { held, shapes: boardShapes })
}

// The tray frame a step asks to redo, or null (with a warning when the named frame is not on the board).
function findTrayToReplace(step, scene, warnings) {
  const replaceFrameId = step.replaceFrameId || step.targetFrameId || step.frameId
  const existingFrame = replaceFrameId
    ? (scene.shapes || []).find(shape => shape.id === replaceFrameId && shape.type === 'frame')
    : null
  if (replaceFrameId && !existingFrame) {
    warnings.push(`Could not find tray frame "${replaceFrameId}" to replace; created a new tray instead.`)
  }
  return existingFrame
}

// Where the tray lands: the explicit origin, the frame it replaces, or open space.
function placeTray({ step, existingFrame, scene, adoptedIds, frame, placementContext, warnings }) {
  if (hasExplicitOrigin(step)) {
    return { origin: { x: Math.round(step.origin.x), y: Math.round(step.origin.y) }, placement: preferredPlacement() }
  }
  if (existingFrame) return { origin: { x: existingFrame.x, y: existingFrame.y }, placement: preferredPlacement() }
  // Adopted shapes are about to move into the tray, so their current rects must
  // not count as obstacles when choosing where the tray lands.
  const placed = findClearTemplateOrigin({
    scene: excludeShapesFromScene(scene, adoptedIds),
    frameSize: { w: frame.w, h: frame.h },
    preferredOrigin: { x: 120, y: 120 },
    placementContext,
  })
  warnAboutPlacement(placed.placement, warnings, {
    'collision-avoided': 'Placed the staging tray in open space to avoid covering existing content.',
    approximate: 'Staging tray placement is approximate — no fully clear region was found; review the tray before treating it as final.',
  })
  return { origin: placed.origin, placement: placed.placement }
}

function stagedTrayAnchor({ planned, frameId, items, adoptedIds, existingFrame, replacedIds, placement, leftAlone }) {
  return {
    label: planned.ops[0]?.params?.config?.label || 'Staging tray',
    source: 'program:stageArtifacts',
    rect: planned.frame,
    side: 'self',
    requested: items.length,
    contentMapped: true,
    contentSource: 'items',
    contentProvided: items.length,
    tray: {
      frameId,
      adoptedIds,
      ...(leftAlone.length ? { leftAlone } : {}),
      sections: planned.sections.map(summarizeTraySection),
      ...planned.stats,
    },
    replaceFrameId: existingFrame?.id,
    replacedIds,
    placement,
  }
}

const summarizeTraySection = section => ({
  label: section.label,
  columns: section.columns,
  rows: section.rows,
  items: section.items.length,
})

/**
 * Compile a keepTray step: turn a provisional staging tray into its committed
 * finish in place (layout/trayKeep.js). The person's items are moved, never
 * recreated.
 */
function compileKeepTray({ step, errors, storeState }) {
  const frameId = step.frameId || step.trayId || step.replaceFrameId || step.targetFrameId
  if (!frameId) {
    errors.push('keepTray needs "frameId": the id of the staging tray frame to keep.')
    return { operations: [], plannedAnchors: [] }
  }
  const kept = planKeepTray({ shapes: storeState?.shapes, frameId, title: step.title })
  if (!kept.ok) {
    errors.push(`keepTray: ${kept.error}`)
    return { operations: [], plannedAnchors: [] }
  }
  return {
    operations: kept.operations,
    plannedAnchors: [{
      label: kept.plan.ops[0]?.params?.config?.label || 'Kept tray',
      source: 'program:keepTray',
      rect: kept.plan.frame,
      side: 'self',
      requested: kept.plan.stats.itemCount,
      contentMapped: true,
      contentSource: 'adopt',
      contentProvided: kept.plan.stats.itemCount,
      tray: {
        frameId: kept.frameId,
        finish: 'committed',
        adoptedIds: kept.plan.sections.flatMap(section => section.items.map(item => item.shapeId)),
        ...(kept.leftAlone.length ? { leftAlone: kept.leftAlone } : {}),
        sections: kept.plan.sections.map(summarizeTraySection),
        ...kept.plan.stats,
      },
      replaceFrameId: frameId,
      placement: { quality: 'preferred', side: 'self' },
    }],
  }
}

function safePlanTray({ items, step, origin, idPrefix, errors }) {
  try {
    return planStagingTray({
      items,
      title: step.title,
      kicker: step.kicker,
      hint: step.hint,
      groupBy: step.groupBy,
      finish: step.finish,
      origin,
      idPrefix,
      fontSize: stepFontSize(step),
    })
  } catch (error) {
    errors.push(`stageArtifacts could not plan a tray: ${error?.message || error}`)
    return null
  }
}

function excludeShapesFromScene(scene, ids) {
  if (!ids.length) return scene
  const excluded = new Set(ids)
  return { ...scene, shapes: (scene.shapes || []).filter(shape => !excluded.has(shape.id)) }
}

/**
 * Normalize tray items from `items` (new artifacts) and `adopt` (existing shape
 * ids to tidy into the tray). Adopted ids that are not on the board are dropped
 * with a warning rather than silently creating an empty slot.
 */
function normalizeTrayItems(step, scene, warnings, errors, storeState) {
  const coerced = coerceTrayItems(step.items)
  const fromShape = resolveListSourceShape(step, storeState)
  const extracted = fromShape ? extractItemsFromShape(fromShape) : []
  const rawItems = coerced.length
    ? coerced
    : extracted.map((text) => ({ kind: 'note', text }))
  const items = []

  for (const raw of rawItems) {
    const item = trayItemFromRaw(raw, scene, warnings)
    if (item) items.push(item)
  }
  adoptTrayShapes(step, scene, items, warnings)

  if (rawItems.length && !items.length) {
    errors.push('stageArtifacts received items but none could be resolved into canvas artifacts.')
    return null
  }
  return items
}

// One tray item from what the step gave: text becomes a note, an id adopts that shape, anything else is a new artifact.
function trayItemFromRaw(raw, scene, warnings) {
  if (!raw || typeof raw !== 'object') {
    return typeof raw === 'string' && raw.trim() ? { kind: 'note', text: raw.trim() } : null
  }
  const id = raw.adoptId || raw.shapeId || raw.id
  if (id) {
    const shape = findTrayShape(scene, id, warnings)
    return shape ? trayItemFromShape(shape, raw) : null
  }
  return { ...raw, kind: normalizeTrayKind(raw.kind || raw.type, raw) }
}

// Add the shapes listed in `adopt` / `adoptIds` that no item has adopted yet.
function adoptTrayShapes(step, scene, items, warnings) {
  const adoptIds = uniqueStrings([
    ...(Array.isArray(step.adopt) ? step.adopt : []),
    ...(Array.isArray(step.adoptIds) ? step.adoptIds : []),
  ])
  for (const id of adoptIds) {
    if (items.some(item => item.adoptId === id)) continue
    const shape = findTrayShape(scene, id, warnings)
    if (shape) items.push(trayItemFromShape(shape, {}))
  }
}

function findTrayShape(scene, id, warnings) {
  const shape = (scene.shapes || []).find(candidate => candidate.id === id)
  if (!shape) warnings.push(`stageArtifacts skipped unknown shape id "${id}".`)
  return shape
}

function trayItemFromShape(shape, overrides) {
  const kindFromShape = shape.type === 'note' && shape.variant === 'card' ? 'card' : shape.type
  return {
    ...overrides,
    adoptId: shape.id,
    adoptType: shape.type,
    section: overrides.section,
    kind: normalizeTrayKind(overrides.kind || kindFromShape, shape),
  }
}

/**
 * Compile an applyTemplate step into deterministic create operations.
 * The model chooses a layout template + a content map; geometry is resolved
 * by the layout compiler (server/agent-v2/layout/).
 */
function compileApplyTemplate({ step, scene, boardShapes, errors, warnings, recommendations, placementContext }) {
  const template = findTemplate(step, errors)
  if (!template) return noPlan()

  const explicitOrigin = hasExplicitOrigin(step)
  const requestedOrigin = explicitOrigin
    ? { x: step.origin.x, y: step.origin.y }
    : { x: 120, y: 120 }
  const replaceFrameId = step.replaceFrameId || step.targetFrameId || step.frameId
  const existingFrame = resolveReplacementFrame({
    scene,
    replaceFrameId,
    idPrefix: step.idPrefix,
    template,
    origin: requestedOrigin,
    allowDuplicate: step.allowDuplicate === true || step.mode === 'comparison',
  })
  if (existingFrame && reportLocked('applyTemplate', boardShapes, [existingFrame.id], errors)) return noPlan()
  warnAboutTemplateReplacement(existingFrame, replaceFrameId, warnings)
  const { origin, placement } = placeTemplate({ template, scene, explicitOrigin, existingFrame, requestedOrigin, placementContext, warnings })

  const idPrefix = step.idPrefix || (existingFrame ? idPrefixFromFrameId(existingFrame.id) : undefined)

  const compiled = compileLayoutTemplate({
    template,
    content: step.content || {},
    origin,
    title: step.title,
    ...(idPrefix ? { idPrefix } : {}),
  })
  warnings.push(...compiled.warnings)
  recommendations.push(...compiled.recommendations.map(item => ({
    ...item,
    templateId: template.id,
    variantId: compiled.variantId,
  })))

  const replacementIds = existingFrame ? frameDescendantIds(scene.shapes || [], existingFrame.id) : []
  const operations = templateOperations({ scene, boardShapes, existingFrame, replacementIds, compiled })

  return {
    operations,
    plannedAnchors: [{
      label: template.name,
      source: `template:${template.id}`,
      rect: { x: origin.x, y: origin.y, w: template.frame.w, h: template.frame.h },
      side: 'self',
      requested: operations.length,
      variantId: compiled.variantId,
      recommendations: compiled.recommendations,
      replaceFrameId: existingFrame?.id,
      replacedIds: replacementIds,
      placement,
    }],
  }
}

function warnAboutTemplateReplacement(existingFrame, replaceFrameId, warnings) {
  if (existingFrame?._recoveredMissingFrame) {
    warnings.push(
      `Recovered missing layout frame "${replaceFrameId}" from its surviving child artifacts and will replace the group in place.`,
    )
  } else if (replaceFrameId && !existingFrame) {
    warnings.push(`Could not find layout frame "${replaceFrameId}" to replace; created a new artifact instead.`)
  } else if (!replaceFrameId && existingFrame) {
    warnings.push(`Auto-replacing overlapping layout frame "${existingFrame.id}" to avoid duplicate stacked artifacts.`)
  }
}

// Where the template frame lands: the explicit origin, the frame it replaces, or open space.
function placeTemplate({ template, scene, explicitOrigin, existingFrame, requestedOrigin, placementContext, warnings }) {
  if (explicitOrigin) return { origin: requestedOrigin, placement: preferredPlacement() }
  if (existingFrame) return { origin: { x: existingFrame.x, y: existingFrame.y }, placement: preferredPlacement() }
  // New layouts (no replace target, no explicit origin) must not drop on top of
  // existing board content — same occupancy promise as createNotesAroundAnchors.
  const placed = findClearTemplateOrigin({
    scene,
    frameSize: { w: template.frame.w, h: template.frame.h },
    preferredOrigin: requestedOrigin,
    placementContext,
  })
  warnAboutPlacement(placed.placement, warnings, {
    'collision-avoided': `Placed "${template.name}" in open space to avoid covering existing content (default origin was occupied).`,
    approximate: `Placement for "${template.name}" is approximate — no fully clear region was found; review the frame before treating the layout as final.`,
  })
  return { origin: placed.origin, placement: placed.placement }
}

// Clear the replaced frame's contents, then draw the template; a live frame being redrawn is updated, not created again.
function templateOperations({ scene, boardShapes, existingFrame, replacementIds, compiled }) {
  const replacementDescendantIds = replacementIds.filter(id => id !== existingFrame?.id)
  const existingFrameIsLive = Boolean(
    existingFrame && (scene.shapes || []).some(shape => shape.id === existingFrame.id && shape.type === 'frame'),
  )
  const held = heldIn(replacementDescendantIds, boardShapes)
  if (held.length) return templateAroundLocked({ boardShapes, existingFrame, replacementIds, compiled, held })
  const operations = clearForRedraw({ id: `op-replace-${existingFrame?.id}`, ids: replacementDescendantIds, shapes: boardShapes, reason: 'replace-layout-template' })
  const drawn = compiled.ops.map(op => (
    existingFrameIsLive && isFrameCreateFor(op, existingFrame.id)
      ? { id: op.opId, actionType: 'update', params: { id: existingFrame.id, type: 'frame', config: op.params.config } }
      : toProgramOp(op)
  ))
  return [...operations, ...withFreeIds(drawn, boardShapes, idsThatGo(replacementDescendantIds, boardShapes)).operations]
}

// The template around the locked parts of the old one. Drawn somewhere else, it is a whole new page, and they stay where they are.
function templateAroundLocked({ boardShapes, existingFrame, replacementIds, compiled, held }) {
  const drawn = compiled.ops.map(toProgramOp)
  const frame = drawn.find(op => op.params.type === 'frame' && !op.params.config.parentId).params.config
  const taken = pageStays(frame, existingFrame, held) ? new Map([[frame.id, existingFrame.id]]) : undefined
  const around = drawnAround(drawn, { held, pages: [boardShapes[existingFrame.id]], removeIds: replacementIds, boardShapes, taken })
  const clear = clearForRedraw({ id: `op-replace-${existingFrame.id}`, ids: replacementIds, shapes: boardShapes, reason: 'replace-layout-template', redrawn: [existingFrame.id] })
  return keepInSight([...clear, ...around.operations], { held, shapes: boardShapes })
}

const isFrameCreateFor = (op, frameId) => op.actionType === 'create'
  && op.params?.type === 'frame'
  && op.params?.config?.id === frameId

/**
 * Pick an origin for a new layout frame that does not cover existing content
 * (including nested mind nodes / grouped children — same occupancy model as
 * createNotesAroundAnchors). Explicit origins and replace-in-place skip this.
 */
function findClearTemplateOrigin({ scene, frameSize, preferredOrigin, placementContext }) {
  const gap = 48
  const preferred = {
    x: preferredOrigin.x,
    y: preferredOrigin.y,
    w: frameSize.w,
    h: frameSize.h,
  }
  const occupied = templateOccupiedRects(scene)
  // New work lands where the person is looking when there is room there, as
  // classic placement did; a fixed corner of the board can be far off-screen.
  const inView = viewSpot(placementContext?.viewport, frameSize)
  if (inView && !occupied.some(other => rectsIntersect(inView, other, gap))) {
    return {
      origin: { x: inView.x, y: inView.y },
      placement: { quality: 'preferred', side: 'self', inView: true },
    }
  }
  if (!occupied.some(other => rectsIntersect(preferred, other, gap))) {
    return {
      origin: { x: preferredOrigin.x, y: preferredOrigin.y },
      placement: { quality: 'preferred', side: 'self' },
    }
  }

  // No room at either: the nearest open space to the view, else to the corner.
  const near = inView || preferred
  const searchRegion = buildNoteSearchRegion({
    scene,
    anchorRect: near,
    viewport: placementContext?.viewport,
    contentBounds: placementContext?.contentBounds,
    noteSize: frameSize,
    count: 1,
    gap,
    occupied,
  })
  const best = findBestPackingRegion(searchRegion, 1, frameSize, gap, occupied, {
    anchor: {
      x: near.x + near.w / 2,
      y: near.y + near.h / 2,
    },
    layout: 'row',
  })
  const origin = {
    x: Math.round(best.region?.x ?? preferredOrigin.x),
    y: Math.round(best.region?.y ?? preferredOrigin.y),
  }
  const placed = { ...origin, w: frameSize.w, h: frameSize.h }
  const stillOverlaps = occupied.some(other => rectsIntersect(placed, other, gap))
  return {
    origin,
    placement: {
      quality: stillOverlaps ? 'approximate' : 'collision-avoided',
      side: 'self',
      score: Number.isFinite(best.score) ? best.score : null,
      region: best.region,
    },
  }
}

/**
 * Where a new frame sits in the person's view: centred across, a little below
 * the top. Null when there is no view or the frame does not fit in it.
 */
function viewSpot(viewport, frameSize) {
  const view = normalizeWorkspaceRect(viewport)
  if (!view || !frameSize?.w || !frameSize?.h) return null
  const margin = 40
  if (frameSize.w + margin * 2 > view.w || frameSize.h + margin * 2 > view.h) return null
  return {
    x: Math.round(view.x + (view.w - frameSize.w) / 2),
    y: Math.round(view.y + Math.max(margin, (view.h - frameSize.h) / 3)),
    w: frameSize.w,
    h: frameSize.h,
  }
}

/**
 * Occupancy for new layout placement — mirrors createNotesAroundAnchors
 * (`sceneOccupiedRects`, including nested children) and also treats top-level
 * frames as obstacles so new templates don't land on existing layout chrome.
 */
function templateOccupiedRects(scene) {
  const content = sceneOccupiedRects(scene)
  const topLevelFrames = (scene?.shapes || [])
    .filter(shape => shape?.type === 'frame' && !shape.parentId)
    .map(shape => rectFromShape(shape))
    .filter(rect => rect.w > 0 && rect.h > 0)
  return content.concat(topLevelFrames)
}

function resolveReplacementFrame({ scene, replaceFrameId, idPrefix, template, origin, allowDuplicate }) {
  const frames = (scene.shapes || []).filter(shape => shape.type === 'frame')
  if (replaceFrameId) {
    const exact = frames.find(shape => shape.id === replaceFrameId)
    if (exact) return exact

    // A layout revision can outlive its frame shell when persistence receives a
    // delete+recreate transaction out of order. The children still carry the
    // stable parent id, so reconstruct enough of the frame to replace the
    // artifact in place instead of silently creating a duplicate elsewhere.
    const survivingChildren = (scene.shapes || []).filter(shape => shape.parentId === replaceFrameId)
    if (survivingChildren.length >= 2 && String(replaceFrameId).endsWith('-frame')) {
      const padding = Number(template.frame.padding) || 0
      const minX = Math.min(...survivingChildren.map(shape => Number(shape.x) || 0)) - padding
      const minY = Math.min(...survivingChildren.map(shape => Number(shape.y) || 0)) - padding
      return {
        id: replaceFrameId,
        type: 'frame',
        x: minX,
        y: minY,
        w: template.frame.w,
        h: template.frame.h,
        _recoveredMissingFrame: true,
      }
    }
    return null
  }
  if (idPrefix) return frames.find(shape => shape.id === `${idPrefix}-frame`) || null
  if (allowDuplicate) return null

  return frames
    .filter(frame => isLikelyLayoutFrame(frame, template, origin))
    .map(frame => ({ frame, overlap: frameOverlapRatio(frame, { ...origin, w: template.frame.w, h: template.frame.h }) }))
    .filter(item => item.overlap >= 0.85)
    .sort((a, b) => b.overlap - a.overlap)[0]?.frame || null
}

function isLikelyLayoutFrame(frame, template, origin) {
  const source = String(frame?.meta?.source || '')
  if (source) return source === `layout:${template.id}`
  return String(frame?.id || '').startsWith('layout-')
    && Math.abs((frame.x || 0) - (origin.x || 0)) <= 32
    && Math.abs((frame.y || 0) - (origin.y || 0)) <= 32
}

function frameOverlapRatio(first, second) {
  const a = boxOrZero(first)
  const b = boxOrZero(second)
  const left = Math.max(a.x, b.x)
  const top = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.w, b.x + b.w)
  const bottom = Math.min(a.y + a.h, b.y + b.h)
  const intersection = Math.max(0, right - left) * Math.max(0, bottom - top)
  const minArea = Math.max(1, Math.min(a.w * a.h, b.w * b.h))
  return intersection / minArea
}

// A rect whose missing or empty sides read as 0.
function boxOrZero(rect) {
  return { x: rect.x || 0, y: rect.y || 0, w: rect.w || 0, h: rect.h || 0 }
}

function compileDeleteShapes({ step, scene, errors }) {
  const ids = uniqueStrings([
    ...(Array.isArray(step.ids) ? step.ids : []),
    ...(Array.isArray(step.targets) ? step.targets : []),
    step.id,
    step.shapeId,
    step.frameId,
  ].filter(Boolean))

  if (!ids.length) {
    errors.push('deleteShapes requires ids, targets, id, shapeId, or frameId.')
    return { operations: [], plannedAnchors: [] }
  }

  const shapes = scene.shapes || []
  const expandedIds = uniqueStrings(ids.flatMap(id => {
    const shape = shapes.find(item => item.id === id)
    return shape?.type === 'frame' ? frameDescendantIds(shapes, id) : [id]
  }))

  return {
    operations: [{
      id: `op-delete-${expandedIds[0] || 'shapes'}`,
      actionType: 'manipulate',
      params: {
        operation: 'delete',
        targets: expandedIds,
        // `replace-…` reasons are the compiler's own (a layout revised in place). The approval
        // card counts the parts A6 drew as changed there, not deleted, so a step may not claim one.
        params: { reason: typeof step.reason === 'string' && step.reason && !step.reason.startsWith('replace-') ? step.reason : 'canvas-program-delete' },
      },
    }],
    plannedAnchors: [{
      label: 'Delete shapes',
      source: 'program:deleteShapes',
      requested: expandedIds.length,
      targetIds: expandedIds,
    }],
  }
}

function idPrefixFromFrameId(frameId) {
  return String(frameId || '').endsWith('-frame')
    ? String(frameId).slice(0, -'-frame'.length)
    : String(frameId || 'layout')
}

function frameDescendantIds(shapes, frameId) {
  const byParent = new Map()
  for (const shape of shapes) {
    if (!shape.parentId) continue
    const children = byParent.get(shape.parentId) || []
    children.push(shape.id)
    byParent.set(shape.parentId, children)
  }

  const ids = [frameId]
  for (let i = 0; i < ids.length; i += 1) {
    const children = byParent.get(ids[i]) || []
    for (const childId of children) {
      if (!ids.includes(childId)) ids.push(childId)
    }
  }
  return ids
}

function compileCreateNotesUnderAnchors({ step, anchors, scene, visualAnchors, warnings, errors, placementContext, storeState }) {
  const noteSize = normalizeSize(step.noteSize || step.size || DEFAULT_NOTE_SIZE)
  const layout = normalizeLayout(step.layout || DEFAULT_LAYOUT)
  const { content, extracted } = readNoteContent(step, storeState)
  const anchorSpecs = anchors.length
    ? anchors
    : contentKeysOf(content).map(label => ({ label }))
  const inferredCount = inferNotesPerAnchor(content, extracted, anchorSpecs)
  const countPerAnchor = clampInt(step.countPerAnchor ?? step.count ?? inferredCount, 1, 80)
  const operations = []
  const plannedAnchors = []
  const contentPlan = planContentForAnchors({
    content,
    anchorSpecs,
    countPerAnchor,
    errors,
    warnings,
  })

  if (!contentPlan) {
    return noPlan()
  }

  // Track newly planned note rects so later anchors in the same program avoid them too.
  const reservedRects = []
  const shared = { step, scene, visualAnchors, warnings, placementContext, noteSize, layout, reservedRects, operations, plannedAnchors }
  anchorSpecs.forEach((anchorSpec, anchorIndex) => planNotesForAnchor(anchorSpec, anchorIndex, contentPlan, shared))

  return { operations, plannedAnchors }
}

// The notes' text: the step's own content, else the items read from the shape it points at.
function readNoteContent(step, storeState) {
  const coercedContent = coerceProgramContent(step.content)
  const fromShape = resolveListSourceShape(step, storeState)
  const extracted = fromShape ? extractItemsFromShape(fromShape) : []
  const content = coercedContent
    || (extracted.length ? extracted : null)
  return { content, extracted }
}

const contentKeysOf = content => (content && typeof content === 'object' && !Array.isArray(content)
  ? Object.keys(content)
  : [])

function inferNotesPerAnchor(content, extracted, anchorSpecs) {
  return Array.isArray(content)
    ? Math.max(1, Math.ceil(content.length / Math.max(1, anchorSpecs.length || 1)))
    : extracted.length || 1
}

const anchorLabel = (anchorSpec, anchorIndex) => String(anchorSpec.label || anchorSpec.id || `anchor-${anchorIndex + 1}`).trim()

const stepFontSize = step => parseFontSize(step.fontSize || step.style?.fontSize || step.noteStyle?.fontSize)

// Place one anchor's notes in open space around it, and add them to the shared plan.
function planNotesForAnchor(anchorSpec, anchorIndex, contentPlan, shared) {
  const { step, scene, visualAnchors, warnings, noteSize, layout, reservedRects, operations, plannedAnchors } = shared
  const label = anchorLabel(anchorSpec, anchorIndex)
  const anchor = resolveAnchor(anchorSpec, { scene, visualAnchors })
    || fallbackAnchor(anchorIndex, label, warnings)
  const resolved = contentPlan[anchorIndex]
  const items = resolved.items
  const placed = placeAnchorNotes({ anchorSpec, anchor, count: items.length, shared })
  warnAboutNotePlacement(placed.placement, label, layout.side, warnings)
  const positions = placed.positions
  const noteStyle = resolveNoteStyle({ step, anchor, scene })
  const fontSize = stepFontSize(step)

  plannedAnchors.push({
    label,
    source: anchor.source,
    rect: anchor.rect,
    side: layout.side,
    requested: items.length,
    contentSource: resolved.source,
    contentProvided: resolved.provided,
    contentMapped: true,
    style: noteStyle,
    placement: placed.placement,
    plannedBounds: placed.plannedBounds,
  })

  items.forEach((text, itemIndex) => {
    const pos = positions[itemIndex]
    reservedRects.push({ x: pos.x, y: pos.y, w: noteSize.w, h: noteSize.h })
    operations.push(noteCreateOp({ anchorIndex, itemIndex, pos, noteSize, text, color: noteStyle.color, fontSize }))
  })
}

function placeAnchorNotes({ anchorSpec, anchor, count, shared }) {
  const { scene, placementContext, noteSize, layout, reservedRects } = shared
  // Keep the anchor itself occupied so packs never cover the image/heading
  // they are meant to sit around. Only honor explicit excludeIds.
  const excludeIds = new Set(
    (Array.isArray(anchorSpec.excludeIds) ? anchorSpec.excludeIds : []).filter(Boolean),
  )
  const occupied = [
    ...sceneOccupiedRects(scene, excludeIds),
    ...reservedRects,
    // Explicit/visual anchors may have no matching scene shape — still reserve
    // the resolved rect so packs cannot cover the thing notes should sit around.
    anchor.rect,
  ]
  return layoutPositionsAroundAnchor(anchor.rect, count, noteSize, layout, {
    occupied,
    searchRegion: buildNoteSearchRegion({
      scene,
      anchorRect: anchor.rect,
      viewport: placementContext?.viewport,
      contentBounds: placementContext?.contentBounds,
      noteSize,
      count,
      gap: layout.gap,
    }),
  })
}

function warnAboutNotePlacement(placement, label, side, warnings) {
  if (placement?.quality === 'approximate') {
    warnings.push(
      `Placement for "${label}" is approximate — no fully clear region was found near the anchor; review the framed group before treating the layout as final.`,
    )
  } else if (placement?.quality === 'collision-avoided') {
    warnings.push(
      `Adjusted "${label}" note grid into open space to avoid covering existing content (requested side: ${side}).`,
    )
  }
}

function noteCreateOp({ anchorIndex, itemIndex, pos, noteSize, text, color, fontSize }) {
  return {
    id: `op-${anchorIndex + 1}-${itemIndex + 1}`,
    actionType: 'create',
    params: {
      type: 'note',
      config: {
        x: pos.x,
        y: pos.y,
        w: noteSize.w,
        h: noteSize.h,
        text,
        color,
        ...(fontSize ? { fontSize } : {}),
        // Grid packing assumes a uniform cell — don't let content-fit
        // grow individual stickies and break column alignment.
        meta: { fitPolicy: 'fixed' },
      },
    },
  }
}

function compilePlaceSelection({ step, anchors, scene, visualAnchors, warnings, errors }) {
  const targetShapes = findSelectionTargets(step, scene, warnings, errors)
  if (!targetShapes) return noPlan()

  const anchorSpec = step.anchor || step.targetAnchor || anchors[0] || {}
  const label = String(anchorSpec.label || anchorSpec.id || 'target anchor').trim()
  const anchor = resolveAnchor(anchorSpec, { scene, visualAnchors })
    || fallbackAnchor(0, label, warnings)
  const layout = normalizeLayout(step.layout || DEFAULT_LAYOUT)
  const bounds = unionRects(targetShapes.map(rectFromShape))
  const desired = groupPositionAroundAnchor(anchor.rect, bounds, layout)
  const dx = Math.round(desired.x - bounds.x)
  const dy = Math.round(desired.y - bounds.y)

  return {
    operations: [{
      id: step.id || 'op-place-selection-1',
      actionType: 'manipulate',
      params: {
        operation: 'move',
        targets: targetShapes.map(shape => shape.id),
        params: { dx, dy },
      },
    }],
    plannedAnchors: [{
      label,
      source: anchor.source,
      rect: anchor.rect,
      side: layout.side,
      requested: targetShapes.length,
      targetBounds: bounds,
      plannedBounds: { ...bounds, x: desired.x, y: desired.y },
      delta: { dx, dy },
    }],
  }
}

// The shapes to move: the step's targets, else the selection. Null after reporting that none are on the board.
function findSelectionTargets(step, scene, warnings, errors) {
  const targetIds = uniqueStrings(
    step.targetIds
      || step.targets
      || step.selectionIds
      || scene.selection
      || [],
  )
  if (targetIds.length === 0) {
    errors.push('placeSelection requires targetIds or an active canvas selection.')
    return null
  }

  const shapesById = new Map((scene.shapes || []).map(shape => [shape.id, shape]))
  const targetShapes = targetIds.map(id => shapesById.get(id)).filter(Boolean)
  const missingIds = targetIds.filter(id => !shapesById.has(id))
  if (missingIds.length) warnings.push(`placeSelection skipped missing target id(s): ${missingIds.join(', ')}`)
  if (targetShapes.length === 0) {
    errors.push('placeSelection could not resolve any target shapes from the canvas scene.')
    return null
  }
  return targetShapes
}

function resolveAnchor(anchorSpec, { scene, visualAnchors }) {
  if (anchorSpec.rect) {
    return { source: 'explicit', rect: normalizeRect(anchorSpec.rect) }
  }
  if (anchorSpec.id) {
    const shape = scene.shapes?.find(s => s.id === anchorSpec.id)
    if (shape) return { source: shape.id, rect: rectFromShape(shape), shape }
  }

  const label = String(anchorSpec.label || '').toLowerCase()
  if (label) {
    const visual = visualAnchors.find(anchor => {
      const text = String(anchor.label || anchor.text || '').toLowerCase()
      return text.includes(label) || label.includes(text)
    })
    if (visual?.rect) {
      return { source: `visual-anchor:${visual.id || visual.label || anchorSpec.label}`, rect: normalizeRect(visual.rect) }
    }

    const shape = scene.shapes?.find(s => shapeSearchText(s).includes(label))
    if (shape) return { source: shape.id, rect: rectFromShape(shape), shape }
  }

  return null
}

function fallbackAnchor(index, label, warnings) {
  warnings.push(`Could not resolve anchor "${label}"; used deterministic fallback region.`)
  return {
    source: 'fallback',
    rect: {
      x: 480 + index * 520,
      y: 330,
      w: 480,
      h: 240,
    },
  }
}

function preferredPositionsAroundAnchor(anchorRect, count, noteSize, layout) {
  const columns = Math.max(1, layout.type === 'column' ? 1 : Math.min(layout.columns, count))
  const gap = layout.gap
  const rows = Math.ceil(count / columns)
  const totalW = columns * noteSize.w + (columns - 1) * gap
  const totalH = rows * noteSize.h + (rows - 1) * gap
  let startX = Math.round(anchorRect.x + anchorRect.w / 2 - totalW / 2)
  let startY = Math.round(anchorRect.y + anchorRect.h + layout.offsetY)

  if (layout.side === 'above') {
    startY = Math.round(anchorRect.y - layout.offsetY - totalH)
  } else if (layout.side === 'right') {
    startX = Math.round(anchorRect.x + anchorRect.w + layout.offsetX)
    startY = Math.round(anchorRect.y + anchorRect.h / 2 - totalH / 2)
  } else if (layout.side === 'left') {
    startX = Math.round(anchorRect.x - layout.offsetX - totalW)
    startY = Math.round(anchorRect.y + anchorRect.h / 2 - totalH / 2)
  }

  const positions = []
  for (let i = 0; i < count; i += 1) {
    const col = i % columns
    const row = Math.floor(i / columns)
    positions.push({
      x: startX + col * (noteSize.w + gap),
      y: startY + row * (noteSize.h + gap),
    })
  }
  return { positions, columns, rows, totalW, totalH }
}

/**
 * Place a note grid relative to an anchor, preserving the requested side when
 * clear, otherwise packing into the closest collision-free workspace region.
 */
export function layoutPositionsAroundAnchor(anchorRect, count, noteSize, layout, options = {}) {
  const preferred = preferredPositionsAroundAnchor(anchorRect, count, noteSize, layout)
  const gap = layout.gap
  const preferredRects = preferred.positions.map(pos => ({
    x: pos.x,
    y: pos.y,
    w: noteSize.w,
    h: noteSize.h,
  }))
  const occupied = Array.isArray(options.occupied) ? options.occupied : []
  const preferredClean = !occupied.length
    || !preferredRects.some(rect => occupied.some(other => rectsIntersect(rect, other, gap)))

  if (preferredClean) {
    return {
      positions: preferred.positions,
      plannedBounds: unionRects(preferredRects),
      placement: {
        quality: 'preferred',
        side: layout.side,
        columns: preferred.columns,
        rows: preferred.rows,
      },
    }
  }
  return packNotesNearAnchor({ anchorRect, count, noteSize, layout, occupied, searchRegion: options.searchRegion })
}

// The requested side is blocked: pack the notes into the closest collision-free region instead.
function packNotesNearAnchor({ anchorRect, count, noteSize, layout, occupied, searchRegion: givenRegion }) {
  const gap = layout.gap
  const searchRegion = normalizeWorkspaceRect(givenRegion)
    || buildNoteSearchRegion({
      anchorRect,
      noteSize,
      count,
      gap,
      occupied,
    })
  const layoutHint = packingLayoutHint(layout, count)
  const anchorCenter = {
    x: anchorRect.x + anchorRect.w / 2,
    y: anchorRect.y + anchorRect.h / 2,
  }
  const best = findBestPackingRegion(searchRegion, count, noteSize, gap, occupied, {
    anchor: anchorCenter,
    layout: layoutHint,
    preferredSide: layout.side,
    // Align free-space packs to the anchor composition edge (top for left/right,
    // left for above/below) so collision avoidance still feels intentional.
    alignBounds: anchorRect,
  })
  const packed = packGrid(best.region, count, noteSize, gap, best.layout || layoutHint)
  const stillOverlaps = packed.some(rect => occupied.some(other => rectsIntersect(rect, other, gap)))
  const score = Number.isFinite(best.score) ? best.score : null
  // Quality is about occupancy only — distance/side score terms are guidance,
  // not evidence of remaining collisions.
  const quality = stillOverlaps ? 'approximate' : 'collision-avoided'

  return {
    positions: packed.map(rect => ({ x: Math.round(rect.x), y: Math.round(rect.y) })),
    plannedBounds: unionRects(packed),
    placement: {
      quality,
      side: layout.side,
      score,
      region: best.region,
      layout: best.layout || layoutHint,
      aligned: packAlignment(best.region, packed, anchorRect),
    },
  }
}

function packingLayoutHint(layout, count) {
  if (layout.type === 'column') return 'column'
  if (layout.type === 'row') return 'row'
  return `columns:${Math.max(1, Math.min(layout.columns, count))}`
}

// Whether the packed notes still line up with the anchor's top and left edges (within 8px).
function packAlignment(region, packed, anchorRect) {
  return {
    top: Math.abs((region?.y ?? packed[0]?.y ?? 0) - anchorRect.y) <= 8,
    left: Math.abs((region?.x ?? packed[0]?.x ?? 0) - anchorRect.x) <= 8,
  }
}

/** Frame/group/connector geometry is scaffolding — do not treat as occupied content. */
// Not obstacles for new work. Ink ('draw') is: a person's sketch is content,
// and new work landing on it covers it (Espen, Nov 15 2026).
export const NON_CONTENT_OCCUPANCY_TYPES = new Set(['frame', 'group', 'arrow', 'line'])

function sceneOccupiedRects(scene, excludeIds = new Set()) {
  return (scene?.shapes || [])
    .filter(shape => shape
      && !excludeIds.has(shape.id)
      && !NON_CONTENT_OCCUPANCY_TYPES.has(shape.type))
    .map(shape => rectFromShape(shape))
    .filter(rect => rect.w > 0 && rect.h > 0)
}

function normalizeWorkspaceRect(rect) {
  if (!rect) return null
  const normalized = geoNormalizeRect({
    x: rect.x,
    y: rect.y,
    w: rect.w ?? rect.width,
    h: rect.h ?? rect.height,
  })
  return normalized && normalized.w > 0 && normalized.h > 0 ? normalizeRect(normalized) : null
}

function buildNoteSearchRegion({
  scene,
  anchorRect,
  viewport = null,
  contentBounds = null,
  noteSize,
  count,
  gap,
  occupied = null,
} = {}) {
  const shapeRects = occupied || sceneOccupiedRects(scene || { shapes: [] })
  const parts = [
    normalizeWorkspaceRect(viewport),
    normalizeWorkspaceRect(contentBounds),
    normalizeRect(anchorRect),
    ...shapeRects,
  ].filter(Boolean)
  const core = geoUnionRects(parts) || normalizeRect(anchorRect) || { x: 0, y: 0, w: 1200, h: 800 }
  // Leave generous open workspace around dense boards — especially to the right,
  // matching the UXR case where clean space sat ~1500px past the image cluster.
  const padLeft = 480
  const padTop = 480
  const padRight = Math.max(2000, noteSize.w * Math.ceil(Math.sqrt(count || 1)) + gap * 8)
  const padBottom = Math.max(1200, noteSize.h * Math.ceil(Math.sqrt(count || 1)) + gap * 8)
  return {
    x: Math.round(core.x - padLeft),
    y: Math.round(core.y - padTop),
    w: Math.round(core.w + padLeft + padRight),
    h: Math.round(core.h + padTop + padBottom),
  }
}

function groupPositionAroundAnchor(anchorRect, groupBounds, layout) {
  let x = Math.round(anchorRect.x + anchorRect.w / 2 - groupBounds.w / 2)
  let y = Math.round(anchorRect.y + anchorRect.h + layout.offsetY)

  if (layout.side === 'above') {
    y = Math.round(anchorRect.y - layout.offsetY - groupBounds.h)
  } else if (layout.side === 'right') {
    x = Math.round(anchorRect.x + anchorRect.w + layout.offsetX)
    y = Math.round(anchorRect.y + anchorRect.h / 2 - groupBounds.h / 2)
  } else if (layout.side === 'left') {
    x = Math.round(anchorRect.x - layout.offsetX - groupBounds.w)
    y = Math.round(anchorRect.y + anchorRect.h / 2 - groupBounds.h / 2)
  }

  return { x, y }
}

/**
 * Resolve note text for every anchor before mutation.
 *
 * Never invents placeholders from shape IDs / op IDs / ordinals. Content must be
 * an explicit flat array, a keyed map entry that matches the anchor id/label
 * (case-insensitive), or — for a single anchor — the sole array-valued map entry.
 */
function planContentForAnchors({ content, anchorSpecs, countPerAnchor, errors, warnings = [] }) {
  if (!anchorSpecs.length) {
    errors.push('createNotesAroundAnchors requires at least one anchor or content key.')
    return null
  }

  const totalNeeded = countPerAnchor * anchorSpecs.length
  const flatItems = Array.isArray(content) ? content.map(item => String(item)).filter(Boolean) : null
  const contentMap = content && typeof content === 'object' && !Array.isArray(content) ? content : null
  const mapEntries = contentMap
    ? Object.entries(contentMap).filter(([, value]) => Array.isArray(value) && value.length)
    : []

  if (flatItems) return planFlatContent({ flatItems, anchorSpecs, totalNeeded, errors, warnings })

  if (!contentMap || mapEntries.length === 0) {
    errors.push(
      'createNotesAroundAnchors requires content: either a flat string array or an object mapping each anchor id/label to a string array. Silent shape-id placeholders are not allowed.',
    )
    return null
  }

  // Single-anchor programs often key content by a human label while the
  // anchor is id-only. Accept the sole array-valued entry in that case.
  const soleEntry = anchorSpecs.length === 1 && mapEntries.length === 1 ? mapEntries[0] : null
  const planned = []
  for (let anchorIndex = 0; anchorIndex < anchorSpecs.length; anchorIndex += 1) {
    const plan = planKeyedContent({ anchorSpec: anchorSpecs[anchorIndex], anchorIndex, contentMap, mapEntries, soleEntry, countPerAnchor, errors, warnings })
    if (!plan) return null
    planned.push(plan)
  }
  return planned
}

// A flat list is split evenly across the anchors, in order.
function planFlatContent({ flatItems, anchorSpecs, totalNeeded, errors, warnings }) {
  if (!flatItems.length) {
    errors.push(
      'Content array is empty. Provide one string per note, checklist HTML, or fromShapeId.',
    )
    return null
  }
  // Use every provided item. countPerAnchor is a hint for splitting across
  // anchors — never drop leftover todos, and never fail a longer checklist.
  const perAnchor = Math.max(1, Math.ceil(flatItems.length / anchorSpecs.length))
  if (flatItems.length < totalNeeded) {
    warnings.push(
      `Content array has ${flatItems.length} item(s); creating one note per item instead of the requested ${totalNeeded}.`,
    )
  }
  return anchorSpecs.map((anchorSpec, anchorIndex) => {
    const start = anchorIndex * perAnchor
    const items = flatItems.slice(start, start + perAnchor)
    return {
      items,
      source: 'flat-array',
      provided: items.length,
    }
  }).filter(plan => plan.items.length)
}

// One anchor's notes from a content map keyed by anchor id or label. Null after reporting a missing or empty entry.
function planKeyedContent({ anchorSpec, anchorIndex, contentMap, mapEntries, soleEntry, countPerAnchor, errors, warnings }) {
  const label = anchorLabel(anchorSpec, anchorIndex)
  const lookupKeys = uniqueStrings([
    anchorSpec.label,
    anchorSpec.id,
    label,
    stripShapePrefix(anchorSpec.id),
    stripShapePrefix(label),
  ])
  const { matchedKey, items, sourceKind } = findAnchorContent(contentMap, lookupKeys, soleEntry)

  if (!Array.isArray(items)) {
    const available = mapEntries.map(([key]) => JSON.stringify(key)).join(', ') || '(none)'
    errors.push(
      `Missing content for anchor "${label}". Looked up keys [${lookupKeys.map(k => JSON.stringify(k)).join(', ')}] but none matched. Available content keys: ${available}. Provide a flat content array, or key content by the anchor id/label.`,
    )
    return null
  }

  const normalized = items.map(item => String(item)).filter(Boolean)
  if (!normalized.length) {
    errors.push(`Content for anchor "${label}" is empty.`)
    return null
  }
  if (normalized.length < countPerAnchor) {
    warnings.push(
      `Content for anchor "${label}" has ${normalized.length} item(s); creating one note per item instead of the requested ${countPerAnchor}.`,
    )
  }

  const sliced = normalized.slice(0, Math.max(countPerAnchor, normalized.length))
  return {
    items: sliced,
    source: keyedContentSource(matchedKey, sourceKind),
    provided: sliced.length,
  }
}

// The first lookup key with an entry in the map, else the sole entry when there is one.
function findAnchorContent(contentMap, lookupKeys, soleEntry) {
  for (const key of lookupKeys) {
    const found = findContentMapEntry(contentMap, key)
    if (found) return { matchedKey: found.key, items: found.items, sourceKind: 'keyed' }
  }
  if (soleEntry) return { matchedKey: soleEntry[0], items: soleEntry[1], sourceKind: 'sole-entry' }
  return { matchedKey: null, items: null, sourceKind: 'keyed' }
}

function keyedContentSource(matchedKey, sourceKind) {
  if (matchedKey == null) return 'content'
  return sourceKind === 'sole-entry' ? `content[${matchedKey}] (sole-entry)` : `content[${matchedKey}]`
}

function findContentMapEntry(contentMap, key) {
  if (!key || !contentMap || typeof contentMap !== 'object') return null
  if (Array.isArray(contentMap[key])) {
    return { key, items: contentMap[key] }
  }
  const target = normalizeContentKey(key)
  for (const [candidateKey, value] of Object.entries(contentMap)) {
    if (!Array.isArray(value)) continue
    if (contentMapKeyMatches(candidateKey, key) || normalizeContentKey(candidateKey) === target) {
      return { key: candidateKey, items: value }
    }
  }
  return null
}

function contentMapKeyMatches(candidateKey, key) {
  const a = normalizeContentKey(candidateKey)
  const b = normalizeContentKey(key)
  if (!a || !b) return false
  if (a === b) return true
  return stripShapePrefix(a) === stripShapePrefix(b)
}

function normalizeContentKey(value) {
  return String(value || '').trim().toLowerCase()
}

function stripShapePrefix(value) {
  return String(value || '').trim().replace(/^(shape|note|frame|op):/i, '')
}

function shapeSearchText(shape) {
  return [
    shape.id,
    shape.type,
    shape.content,
    shape.title,
    shape.contentPreview,
    shape.label,
    shape.alt,
    shape.visualSummary,
    shape.visualSummaryDetailed,
    shape.summary,
  ].filter(Boolean).join(' ').toLowerCase()
}

function rectFromShape(shape) {
  return normalizeRect({
    x: shape.x,
    y: shape.y,
    w: shape.w || shape.width,
    h: shape.h || shape.height,
  })
}

function unionRects(rects) {
  const valid = rects.filter(rect => rect && rect.w >= 0 && rect.h >= 0)
  if (!valid.length) return { x: 0, y: 0, w: 0, h: 0 }
  const left = Math.min(...valid.map(rect => rect.x))
  const top = Math.min(...valid.map(rect => rect.y))
  const right = Math.max(...valid.map(rect => rect.x + rect.w))
  const bottom = Math.max(...valid.map(rect => rect.y + rect.h))
  return {
    x: Math.round(left),
    y: Math.round(top),
    w: Math.round(right - left),
    h: Math.round(bottom - top),
  }
}

function normalizeRect(rect) {
  return {
    x: Math.round(rect.x || 0),
    y: Math.round(rect.y || 0),
    w: Math.round(rect.w ?? rect.width ?? 0),
    h: Math.round(rect.h ?? rect.height ?? 0),
  }
}

function normalizeSize(size) {
  return {
    w: clampInt(size.w ?? size.width ?? DEFAULT_NOTE_SIZE.w, 40, 1000),
    h: clampInt(size.h ?? size.height ?? DEFAULT_NOTE_SIZE.h, 40, 1000),
  }
}

function normalizeLayout(layout = DEFAULT_LAYOUT) {
  const side = normalizeSide(layout.side || layout.position || layout.placement || DEFAULT_LAYOUT.side)
  const defaultColumns = side === 'left' || side === 'right' ? 2 : DEFAULT_LAYOUT.columns
  return {
    type: ['grid', 'row', 'column'].includes(layout.type) ? layout.type : DEFAULT_LAYOUT.type,
    side,
    columns: clampInt(layout.columns ?? defaultColumns, 1, 12),
    gap: clampInt(layout.gap ?? DEFAULT_LAYOUT.gap, 0, 240),
    offsetX: clampInt(layout.offsetX ?? layout.offset ?? DEFAULT_LAYOUT.offsetX, -200, 600),
    offsetY: clampInt(layout.offsetY ?? DEFAULT_LAYOUT.offsetY, -200, 600),
  }
}

function normalizeSide(side) {
  const normalized = String(side || '').toLowerCase()
  if (normalized === 'top' || normalized === 'above') return 'above'
  if (normalized === 'right') return 'right'
  if (normalized === 'left') return 'left'
  return 'below'
}

function clampInt(value, min, max) {
  const n = Number.isFinite(Number(value)) ? Math.round(Number(value)) : min
  return Math.max(min, Math.min(max, n))
}

function resolveNoteStyle({ step, anchor, scene }) {
  const explicitColor = normalizeColor(step.color || step.style?.color || step.noteStyle?.color)
  if (explicitColor) return { color: explicitColor, source: 'explicit' }

  if (asksForDefaultStyle(step)) {
    return { ...DEFAULT_NOTE_STYLE, source: 'default' }
  }

  const selectedColor = consistentColor(scene.selectedShapes || [])
  if (selectedColor) return { color: selectedColor, source: 'selection' }

  const anchorColor = normalizeColor(shapeColor(anchor.shape))
  if (anchorColor) return { color: anchorColor, source: 'anchor' }

  const nearbyColor = nearestNoteColor(anchor.rect, scene.shapes || [])
  if (nearbyColor) return { color: nearbyColor, source: 'nearby' }

  return { ...DEFAULT_NOTE_STYLE, source: 'default' }
}

// The step turns colour matching off.
function asksForDefaultStyle(step) {
  return step.stylePolicy === 'default' || step.style?.match === 'none' || step.noteStyle?.match === 'none'
}

function nearestNoteColor(anchorRect, shapes) {
  const notes = shapes
    .filter(shape => shape.type === 'note')
    .map(shape => ({
      color: normalizeColor(shapeColor(shape)),
      distance: rectCenterDistance(anchorRect, rectFromShape(shape)),
    }))
    .filter(item => item.color)
    .sort((a, b) => a.distance - b.distance)
  return notes[0]?.color || null
}

function consistentColor(shapes) {
  const colors = uniqueStrings(shapes.map(shape => normalizeColor(shapeColor(shape))).filter(Boolean))
  return colors.length === 1 ? colors[0] : null
}

const COLOR_KEYS = ['color', 'fill', 'stroke']

// A shape's colour: its own color, fill or stroke, else the same in its props.
function shapeColor(shape) {
  return firstSetValue(shape, COLOR_KEYS) || firstSetValue(shape?.props, COLOR_KEYS) || null
}

function firstSetValue(source, keys) {
  for (const key of keys) {
    const value = source?.[key]
    if (value) return value
  }
  return null
}

function normalizeColor(value) {
  const color = typeof value === 'string' ? value.trim() : ''
  return color || null
}

function rectCenterDistance(a, b) {
  const ax = a.x + a.w / 2
  const ay = a.y + a.h / 2
  const bx = b.x + b.w / 2
  const by = b.y + b.h / 2
  return Math.hypot(ax - bx, ay - by)
}

function uniqueStrings(values) {
  return [...new Set(values.map(value => String(value || '').trim()).filter(Boolean))]
}
