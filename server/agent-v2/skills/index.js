/**
 * Skills — Progressive Capability Loading
 *
 * Markdown skills: Anthropic-style SKILL.md under skills/<id>/SKILL.md
 *   Level 1 — name + description in YAML frontmatter (skill directory in system prompt)
 *   Level 2 — body loaded via load_skill tool
 *
 * Compound skills — server handlers (e.g. search_and_create_document) always available as tools.
 */

import { asksForPageImages, asksForStories } from '../captureIntent.js'
import { buildResearchCanvasHtml } from '../capabilities/research.js'
import { searchWeb } from '../fetchers/index.js'
import {
  generateAndUploadImage,
  composeAndUploadImage,
  isComposeImageRequest,
  studyFrame,
  normalizeSourceShapeIds,
  resolveCanvasImageUrl,
  ASPECT_RATIO_MAP,
} from '../capabilities/imageGen.js'
import { discoverMarkdownSkills, findMarkdownSkill } from './skillLoader.js'
import {
  canAccessSkill,
  filterAccessibleSkills,
  filterCompanionToolsForAccess,
  resolveIdentityCapabilityAccess,
  skillAccessError,
} from '../access/capabilityPolicy.js'
import { findUserSkill } from './userSkills.js'
import { openRouterKeyFromCtx } from '../../account/openRouterKeyHelpers.js'
import { validateCompoundSkillArgs } from './skillArgsValidation.js'
import { resolveDocumentPlacement } from '../tools/placement/resolveDocumentPlacement.js'
import { createBoardItem } from '../tools/boardStep.js'
import { enrichImagePrompt } from './imagePromptStyle.js'

function normalizeImagePlacementArgs(placement = {}) {
  const next = { ...(placement || {}) }
  const hasExplicitXY = Number.isFinite(next.x) || Number.isFinite(next.y)
  if (!next.placementMode && !hasExplicitXY) {
    next.placementMode = 'grid'
  }
  return next
}

/** A coordinate the call gave, else centred on the view along `axis`, else 100. */
function axisOrigin(value, viewportCenter, axis, size) {
  if (Number.isFinite(value)) return value
  return viewportCenter ? Math.round(viewportCenter[axis] - size / 2) : 100
}

function finiteOr(value, fallback) {
  return Number.isFinite(value) ? value : fallback
}

function gridImagePlacement(placement, width, height, viewportCenter) {
  const gridCols = Number.isFinite(placement.gridCols) ? Math.max(1, Math.round(placement.gridCols)) : 3
  const gap = Number.isFinite(placement.gap) ? Math.max(0, placement.gap) : 40
  const gridIndex = Number.isFinite(placement.gridIndex) ? Math.max(0, Math.floor(placement.gridIndex)) : 0
  const col = gridIndex % gridCols
  const row = Math.floor(gridIndex / gridCols)
  const originX = axisOrigin(placement.originX, viewportCenter, 'x', width)
  const originY = axisOrigin(placement.originY, viewportCenter, 'y', height)
  return {
    x: Math.round(originX + col * (width + gap)),
    y: Math.round(originY + row * (height + gap)),
    w: width,
    h: height,
  }
}

function resolveImagePlacementForSync(placement, ar, viewportCenter) {
  const width = finiteOr(placement.w, ar.w)
  const height = finiteOr(placement.h, ar.h)
  const hasExplicitXY = Number.isFinite(placement.x) || Number.isFinite(placement.y)
  const placementMode = hasExplicitXY ? 'absolute' : (placement.placementMode || 'grid')

  if (placementMode === 'grid') return gridImagePlacement(placement, width, height, viewportCenter)

  return {
    x: axisOrigin(placement.x, viewportCenter, 'x', width),
    y: axisOrigin(placement.y, viewportCenter, 'y', height),
    w: width,
    h: height,
  }
}

/** The client did not confirm it placed the shape. */
function placementUnconfirmed(created) {
  return !created || created._synthetic || created.error || created.success === false || created.confirmed === false
}

// ── Compound skill metadata (no SKILL.md — tool is the entry point) ─────────

export const COMPOUND_SKILL_DIRECTORY = [
  {
    id: 'search_and_create_document',
    name: 'Research to Canvas',
    description:
      'Search the web and create a formatted document on the canvas. Handles the full pipeline: search → extract → format HTML → write to canvas.',
    trigger: 'User wants research results placed on their canvas as a document.',
  },
  // create_canvas_image is always available; enqueue_research_report_job is a
  // core tool with deep-research as optional editorial/process guidance.
]

/** @deprecated use COMPOUND_SKILL_DIRECTORY */
export const SKILL_DIRECTORY = COMPOUND_SKILL_DIRECTORY

/**
 * Normalize a user skill name to the same slug key used for built-in ids.
 */
export function normalizeUserSkillSlug(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
}

/**
 * True when a user skill slug collides with a built-in markdown skill id/name.
 * load_skill prefers built-ins; colliding user skills must not appear in the
 * directory (UXR A6-217 failure #3).
 */
export function userSkillCollidesWithBuiltin(name) {
  const slug = normalizeUserSkillSlug(name)
  if (!slug) return false
  return Boolean(findMarkdownSkill(slug))
}

/**
 * Enabled standalone user skills that do not collide with a built-in id/name.
 * Skills with `extends` augment a built-in skill rather than standing alone.
 */
export function filterNonCollidingUserSkills(userSkills = []) {
  return (userSkills || []).filter(
    (s) => s && s.enabled && s.name && !s.extends && !userSkillCollidesWithBuiltin(s.name)
  )
}

/** Enabled user skills extending a given built-in skill id, sorted by name. */
export function extensionsForBuiltin(userSkills = [], builtinId) {
  const target = normalizeUserSkillSlug(builtinId)
  if (!target) return []
  return (userSkills || [])
    .filter((s) => s && s.enabled && normalizeUserSkillSlug(s.extends) === target && s.body)
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
}

function appendBuiltinExtensions(baseBody, extensions) {
  if (!extensions.length) return baseBody
  const blocks = extensions.map((ext) => `## Personal preferences (${ext.name})\n\n${ext.body}`)
  return `${baseBody}\n\n---\n\n${blocks.join('\n\n')}`
}

function builtinDescriptionWithExtensions(skill, userSkills) {
  const desc = skill.description || '(no description)'
  const exts = extensionsForBuiltin(userSkills, skill.id)
  if (!exts.length) return desc
  return `${desc} (Includes your custom preferences: ${exts.map((e) => e.name).join(', ')}.)`
}

/** A list line's label: the name, and the id beside it only when the two differ. */
function skillListLabel(name, id) {
  return name === id ? `**${id}**` : `**${name}** (\`${id}\`)`
}

/**
 * Only the skill lists (no intro): the one-file Em prompt (server/agent-v2/prompt/em-prompt.md)
 * says how to use skills in its own words and places this list under them.
 */
export function getSkillListPrompt({ userSkills = [], userEmail, userId, capabilityAccess, offers = null } = {}) {
  const access = capabilityAccess || resolveIdentityCapabilityAccess({ userEmail, userId })
  const mdSkills = filterAccessibleSkills(discoverMarkdownSkills(), access)
  const enabledUserSkills = filterNonCollidingUserSkills(userSkills)
  const compound = offers ? COMPOUND_SKILL_DIRECTORY.filter((s) => offers.includes(s.id)) : COMPOUND_SKILL_DIRECTORY
  const lines = []
  const list = (title, items, idOf, descOf = (s) => s.description || '(no description)') => {
    if (!items.length) return
    if (lines.length) lines.push('')
    lines.push(`### ${title}`, ...items.map((s) => `- ${skillListLabel(s.name, idOf(s))}: ${descOf(s)}`))
  }
  list('Skills', mdSkills, (s) => s.id, (s) => builtinDescriptionWithExtensions(s, userSkills))
  list('Their own skills', enabledUserSkills, (s) => s.name)
  list('Tools that run a whole task in one call', compound, (s) => s.id)
  return lines.join('\n')
}

/**
 * Format the skill directory for injection into the system prompt.
 * Merges discovered SKILL.md metadata + compound skills + user-authored skills.
 *
 * @param {{ userSkills?: Array<{name, description, enabled}>, userEmail?: string, userId?: string, capabilityAccess?: object }} [options]
 */
export function getSkillDirectoryPrompt({ userSkills = [], userEmail, userId, capabilityAccess, offers = null } = {}) {
  const access = capabilityAccess || resolveIdentityCapabilityAccess({ userEmail, userId })
  const mdSkills = filterAccessibleSkills(discoverMarkdownSkills(), access)
  const enabledUserSkills = filterNonCollidingUserSkills(userSkills)
  // A compound tool is listed only when this turn offers it (Em Policy P5).
  const compound = offers ? COMPOUND_SKILL_DIRECTORY.filter((s) => offers.includes(s.id)) : COMPOUND_SKILL_DIRECTORY
  if (!mdSkills.length && !enabledUserSkills.length && !compound.length) return ''

  const parts = [skillDirectoryIntro(compound.length > 0)]
  pushSkillSection(parts, '### Markdown skills', mdSkills, (s) => `- **${s.name}** (\`${s.id}\`): ${s.description || '(no description)'}`)
  pushSkillSection(parts, '### User skills', enabledUserSkills, (s) => `- **${s.name}** (\`${s.name}\`): ${s.description || '(no description)'}`)
  pushSkillSection(parts, '### Compound tools', compound, (s) => `- **${s.name}** (\`${s.id}\`): ${s.description}`)
  return parts.join('\n')
}

function skillDirectoryIntro(hasCompound) {
  return `## Skills (load when needed)

${hasCompound ? 'You have **markdown skills** (procedural recipes) and **compound tools** (single-call workflows).' : 'You have **markdown skills** (procedural recipes). Loading one can bring the tools it teaches.'}

**Markdown skills** — When the user's task matches a skill description below, call **load_skill** with the \`skill_id\` in parentheses *before* answering or mutating the canvas. Read the returned **instructions**, then use **change_board**, **observe_canvas**, and other core tools as described. Do not skip load_skill when the task clearly matches a markdown skill — improvising without the skill body misses data-first rules and honesty clauses.
${hasCompound ? `
**Compound tools** — Call the tool by name directly (no load_skill).
` : ''}
User skills must not reuse a built-in skill id; colliding names are reserved for built-ins.`
}

function pushSkillSection(parts, title, items, lineOf) {
  if (!items.length) return
  parts.push('', title, ...items.map(lineOf))
}

/**
 * Exact skill identities visible to this request. Used by benchmark provenance;
 * bodies are deliberately omitted because the injected directory hash captures
 * prompt drift without copying user-authored instructions into trajectories.
 */
export function getVisibleSkillInventory({ userSkills = [], userEmail, userId, capabilityAccess } = {}) {
  const access = capabilityAccess || resolveIdentityCapabilityAccess({ userEmail, userId })
  const builtIn = filterAccessibleSkills(discoverMarkdownSkills(), access)
    .map(skill => skill.id)
    .sort()
  const userAuthored = filterNonCollidingUserSkills(userSkills)
    .map(skill => normalizeUserSkillSlug(skill.name))
    .filter(Boolean)
    .sort()
  const compound = COMPOUND_SKILL_DIRECTORY.map(skill => skill.id).sort()
  return { builtIn, userAuthored, compound }
}

// load_skill's one-line note with a built-in skill.
const SKILL_NOTE = 'Follow these instructions with the tools you have. Board changes go through change_board, one call per step.'

// ── Tool schemas: load_skill, compound tools ───────────────────

export const SKILL_TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'load_skill',
      description:
        'Load full instructions for a markdown skill (Level 2). Call when the user’s request matches a skill listed under "Markdown skills" in the system prompt. Returns the skill body to follow on subsequent turns using core tools.',
      parameters: {
        type: 'object',
        properties: {
          skill_id: {
            type: 'string',
            description:
              'Folder id from the directory (e.g. meeting-notes) or the skill name field from frontmatter.',
          },
        },
        required: ['skill_id'],
      },
    },
  },
  // create_canvas_image — Level 2 (always available; no load_skill required).
  // The image-generation SKILL.md body is still loadable for richer editorial guidance.
  {
    type: 'function',
    function: {
      name: 'create_canvas_image',
      description:
        'Start an AI image; it lands on the canvas when ready (20–60s). Default mode "generate" is text-to-image. Use mode "compose" when real photo likeness must be kept — pass those photos as sourceShapeIds. Use mode "study" to redraw one picture on the board in another look, as a quick working drawing. One call makes one image: for many images, start with one (a contact sheet for a set) and offer the rest.',
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description:
              'Image brief: subject, style, mood, lighting, composition. In compose mode, describe the target scene (the server preserves faces from sourceShapeIds).',
          },
          aspectRatio: {
            type: 'string',
            enum: ['square', 'landscape', 'portrait', 'wide'],
            description: 'square 1:1 (default), landscape 16:9, portrait 9:16, wide 3:2',
          },
          mode: {
            type: 'string',
            enum: ['generate', 'compose', 'study'],
            description:
              'generate (default): new image from prompt. compose: keep real faces/subjects from sourceShapeIds in a new scene. study: the same picture (sourceShapeIds: [its id]) redrawn in the look the prompt describes, same framing, quick and cheap, placed beside it at its size — a working drawing, such as an under-drawing to redraw as SVG.',
          },
          sourceShapeIds: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Compose mode: shape id(s) of the likeness photo(s) to keep. Prefer exactly one — the face/person to preserve. Only include multiple when the user wants several real people kept. Do not pass template/style images here.',
          },
          preserveSubjects: {
            type: 'boolean',
            description: 'Compose mode: keep likeness from source photos (default true).',
          },
          maskShapeId: {
            type: 'string',
            description:
              'Optional compose mask shape id. Mask edits are not supported yet: the mask is ignored and the result reports mask_unsupported.',
          },
          referenceShapeId: {
            type: 'string',
            description:
              'Optional style/layout reference (card template, mood). Not for likeness — put the face photo in sourceShapeIds instead.',
          },
          placement: {
            type: 'object',
            description:
              'Canvas position and size. When x/y are omitted, placement defaults to deterministic grid mode so concurrent image jobs land in unique slots.',
            properties: {
              x: { type: 'number' },
              y: { type: 'number' },
              w: { type: 'number' },
              h: { type: 'number' },
              placementMode: {
                type: 'string',
                enum: ['absolute', 'grid'],
                description: 'absolute uses x/y directly; grid computes coordinates from index/cols/gap.',
              },
              gridIndex: {
                type: 'number',
                description: 'Optional explicit 0-based slot index for grid placement.',
              },
              gridCols: {
                type: 'number',
                description: 'Number of columns in grid mode (default 3).',
              },
              gap: {
                type: 'number',
                description: 'Grid gutter in pixels (default 40).',
              },
              originX: {
                type: 'number',
                description: 'Grid anchor x for index 0 (default viewport-centered fallback).',
              },
              originY: {
                type: 'number',
                description: 'Grid anchor y for index 0 (default viewport-centered fallback).',
              },
            },
          },
          continuation: {
            type: 'object',
            description:
              'Required when this image is raw material for a broader task. Records why the image is being made and what Em must do automatically after it lands. Omit only for a standalone image request.',
            properties: {
              goal: { type: 'string', description: 'The user outcome this image supports.' },
              successCriteria: { type: 'array', items: { type: 'string' }, description: 'Observable tests for the broader result.' },
              nextSteps: { type: 'array', items: { type: 'string' }, description: 'Remaining steps after the image lands.' },
              nextAction: { type: 'string', description: 'Precise instruction for the automatic resume turn.' },
            },
            required: ['goal', 'nextAction'],
          },
        },
        required: ['prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_and_create_document',
      description:
        'Search the web and place a research document on the canvas. Default: full sectioned report (executive summary, analysis, implications, sources with links). Use mode "quick" only when the user wants a fast bullet summary, not a paper. You receive a short receipt — not the full HTML.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What to research' },
          title: { type: 'string', description: 'Title for the canvas document (shown as h1)' },
          mode: {
            type: 'string',
            enum: ['report', 'quick'],
            description:
              'report (default): long-form HTML with citations. quick: short bullets for trivia-only asks.',
          },
          placement: {
            type: 'object',
            description:
              'Optional size or explicit coordinates. Prefer omitting x/y — the server places near focus/content and avoids overlapping existing shapes. Only set x/y when the user names a specific spot.',
            properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } },
          },
        },
        required: ['query', 'title'],
      },
    },
  },
]

export { asksForPageImages } from '../captureIntent.js'

const PAGE_IMAGES_ERROR = Object.freeze({
  error: 'They asked for the page\'s real image files, not a generated picture. Call capture_page with target "assets" and the page URL. Do not generate an image.',
  code: 'PAGE_IMAGES',
})

function canvasImageMode(args, sourceIds) {
  const compose = isComposeImageRequest({ ...args, sourceShapeIds: sourceIds }) || args.mode === 'compose' || args.mode === 'study'
  return compose ? 'compose' : 'generate'
}

const STUDY_GAP = 40

function findStudySource(storeState, sourceIds) {
  const shapes = storeState.shapes || {}
  if (shapes[sourceIds[0]]) return shapes[sourceIds[0]]
  const selected = storeState.selectedIds || []
  for (const id of selected) {
    if (shapes[id]?.type === 'image') return shapes[id]
  }
  return null
}

/**
 * A study keeps the frame of the picture it studies and sits to its right, the
 * same height: `{ ratio, w, h, x, y }`, or null when this is not a study.
 */
function studyOf(args, storeState, sourceIds) {
  if (args.mode !== 'study') return null
  const source = findStudySource(storeState, sourceIds)
  const w = source ? (source.w ?? source.props?.w) : undefined
  const h = source ? (source.h ?? source.props?.h) : undefined
  const frame = studyFrame(w, h)
  if (!source || !Number.isFinite(source.x) || !Number.isFinite(source.y)) return frame
  return { ...frame, x: source.x + (Number(w) || frame.w) + STUDY_GAP, y: source.y }
}

/**
 * Models often invent `shape:…` ids. If nothing resolved but exactly one image
 * is selected, use that — matches user intent for "this photo".
 */
function useSelectedImage(inputs, storeState) {
  const selectedImageIds = (storeState.selectedIds || []).filter(
    (id) => storeState.shapes?.[id]?.type === 'image',
  )
  if (selectedImageIds.length !== 1) return
  const url = resolveCanvasImageUrl(storeState, selectedImageIds[0])
  if (!url) return
  inputs.sourceImageUrls.push(url)
  inputs.unresolvedSourceIds = []
  inputs.usedSelectedFallback = true
  console.log('[create_canvas_image] compose fallback → selected image', selectedImageIds[0])
}

function collectImageInputs(inputs, storeState, args, mode, sourceIds) {
  if (args.referenceShapeId) inputs.referenceImageDataUrl = resolveCanvasImageUrl(storeState, args.referenceShapeId)
  if (mode !== 'compose') return
  for (const id of sourceIds) {
    const url = resolveCanvasImageUrl(storeState, id)
    if (url) inputs.sourceImageUrls.push(url)
    else inputs.unresolvedSourceIds.push(id)
  }
  if (inputs.sourceImageUrls.length === 0) useSelectedImage(inputs, storeState)
  if (args.maskShapeId) inputs.maskImageUrl = resolveCanvasImageUrl(storeState, args.maskShapeId)
}

/**
 * The images this call uses, read from the board now. Must use
 * resolveCanvasImageUrl: buildStoreState strips data: URLs to "[image]" and
 * keeps the real bytes in imageSources (same as see_image).
 */
function readImageInputs(ctx, args, mode, sourceIds) {
  const inputs = {
    referenceImageDataUrl: null,
    sourceImageUrls: [],
    maskImageUrl: null,
    unresolvedSourceIds: [],
    usedSelectedFallback: false,
  }
  let storeState = {}
  try {
    storeState = ctx.getStoreState?.() || {}
    collectImageInputs(inputs, storeState, args, mode, sourceIds)
  } catch { /* non-fatal */ }
  return { storeState, inputs }
}

function composeSourcesMissing(storeState, unresolvedSourceIds) {
  const availableImageIds = Object.values(storeState.shapes || {})
    .filter((s) => s?.type === 'image' && s.id)
    .map((s) => s.id)
    .slice(0, 20)
  return {
    status: 'error',
    error:
      'Compose mode requires sourceShapeIds that resolve to real image URLs. '
      + 'Pass native canvas ids like "image-abc123" as a JSON array (not a string). '
      + 'Inline data: images may still be uploading to Blob, or were stripped from the request. '
      + (unresolvedSourceIds.length
        ? `Unresolved: ${unresolvedSourceIds.join(', ')}. `
        : 'No sourceShapeIds resolved. ')
      + (availableImageIds.length
        ? `Available image ids: ${availableImageIds.join(', ')}`
        : 'No image shapes found in the current canvas context.'),
    unresolvedSourceIds,
    availableImageIds,
  }
}

/**
 * Local vault assets are not reachable by OpenRouter. Resolve only the
 * references this call actually uses, rather than loading every board image.
 */
async function resolveLocalImageInputs(inputs, resolve) {
  if (!resolve) return
  inputs.referenceImageDataUrl = await resolve(inputs.referenceImageDataUrl)
  inputs.sourceImageUrls = await Promise.all(inputs.sourceImageUrls.map(resolve))
  inputs.maskImageUrl = await resolve(inputs.maskImageUrl)
}

function makeCanvasImage({ mode, prompt, aspectRatio, inputs, preserveSubjects, study, ctx }) {
  const common = {
    prompt,
    aspectRatio,
    userId: ctx.userId,
    surfaceId: ctx.surfaceId,
    apiKey: ctx.openRouterApiKey,
    vaultRoot: ctx.vaultRoot,
  }
  if (mode !== 'compose') {
    return generateAndUploadImage({ ...common, referenceImageDataUrl: inputs.referenceImageDataUrl })
  }
  return composeAndUploadImage({
    ...common,
    sourceImageUrls: inputs.sourceImageUrls,
    styleImageUrl: inputs.referenceImageDataUrl,
    maskImageUrl: inputs.maskImageUrl,
    preserveSubjects: preserveSubjects !== false,
    study,
  })
}

const realSize = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null)

function placeCanvasImage(ctx, placement, aspectRatio, url, study) {
  const ar = study || (ASPECT_RATIO_MAP[aspectRatio] ?? ASPECT_RATIO_MAP.square)
  // A study always sits beside its picture at the picture's height, whatever placement was asked for.
  const beside = study && Number.isFinite(study.x)
  const at = beside
    ? { x: study.x, y: study.y, w: study.w, h: study.h }
    : resolveImagePlacementForSync(placement, ar, ctx.viewportCenter || null)
  // A size the call did not give, or gave as nothing, is the board's 300 box.
  return createBoardItem(ctx, 'image', { x: at.x, y: at.y, w: realSize(at.w) ?? 300, h: realSize(at.h) ?? 300, src: url })
}

function imageProgressText(mode, study) {
  if (study) return `I'm making a study of your picture…`
  return mode === 'compose' ? `I'm compositing your photo…` : `I'm generating your image…`
}

function canvasImageReceipt({ created, result, aspectRatio, mode, inputs, enrichedPrompt, prompt }) {
  const compose = mode !== 'generate'
  return {
    shapeId: created?.id || 'created',
    confirmed: true,
    url: result.url,
    modelUsed: result.modelUsed,
    aspectRatio,
    mode,
    transport: result.transport || (compose ? 'images-api' : 'chat'),
    inputReferenceCount: result.inputReferenceCount ?? (compose ? inputs.sourceImageUrls.length : 0),
    prompt: enrichedPrompt.slice(0, 120),
    ...(enrichedPrompt !== prompt ? { styleEnriched: true } : {}),
    ...(result.maskApplied != null ? { maskApplied: result.maskApplied } : {}),
    ...(result.warnings ? { warnings: result.warnings } : {}),
    ...(inputs.unresolvedSourceIds.length ? { unresolvedSourceIds: inputs.unresolvedSourceIds } : {}),
  }
}

const STORIES_NOT_SEARCH_ERROR = Object.freeze({
  error: 'They asked for stories from a page already captured. Call capture_page with the stories hrefs from that result (the Story links line). Do not search, and do not guess a URL.',
  code: 'STORIES_NOT_SEARCH',
})

function searchFoundSources(search) {
  return Boolean(search.rawExcerpt?.trim()) || (search.results || []).length > 0
}

/** What the report writer reads: this search's text and results, plus what earlier searches on this board found. */
function researchSourcesFromSearch(search, earlier) {
  return {
    rawText: search.rawExcerpt || '',
    structuredSources: [...(search.results || []), ...earlier],
    provider: search.provider || null,
  }
}

/**
 * Local runtime: save what this search found to the board's record, and hand the writer
 * what earlier searches on this board found, so the report agrees with them or says why not.
 */
async function recallAndRecordSearch(ctx, query, search) {
  const earlier = typeof ctx.recallResearch === 'function' ? await ctx.recallResearch(query).catch(() => []) : []
  if (typeof ctx.recordSearch === 'function') {
    await ctx.recordSearch({ query, provider: search.provider, engine: search.engine, results: search.results || [] })
  }
  return earlier
}

function researchDocumentPlacement(ctx, placement, report) {
  return resolveDocumentPlacement(
    ctx,
    {
      w: finiteOr(placement.w, report ? 560 : 500),
      h: finiteOr(placement.h, report ? 720 : 600),
    },
    {
      x: finiteOr(placement.x, undefined),
      y: finiteOr(placement.y, undefined),
    }
  )
}

/** The research page as the board's create reads it: place, size, text and the marker for its paper look. */
function researchDocumentConfig(resolved, title, html) {
  const titleTrim = String(title ?? '').trim()
  return {
    x: resolved.x,
    y: resolved.y,
    w: resolved.w,
    h: resolved.h,
    ...(titleTrim ? { title: titleTrim } : {}),
    content: html,
    // Same marker background jobs set in buildResearchArtifact — without it,
    // DocumentShape / TextDocumentComponent never apply `.a6-research-doc` paper styles.
    meta: { a6Kind: 'research-report', placementSource: resolved.source },
  }
}

function researchDocumentReceipt({ created, title, resolved, meta, search, html }) {
  return {
    documentId: created?.id || 'created',
    confirmed: true,
    title,
    mode: meta.mode,
    placement: {
      x: resolved.x,
      y: resolved.y,
      w: resolved.w,
      h: resolved.h,
      source: resolved.source,
      overlapsAvoided: resolved.overlapsAvoided,
    },
    ...(meta.fallback ? { note: 'Used compact fallback layout (synthesis or search was thin).', reason: meta.reason } : {}),
    ...(meta.oneLiner ? { oneLiner: meta.oneLiner } : {}),
    ...(meta.keyPoints ? { keyPointCount: meta.keyPoints.length } : {}),
    ...(meta.sourceUrlCount != null ? { sourceUrlCount: meta.sourceUrlCount } : {}),
    // The exact pages, so a later "list the sources" or a card's link is the page, not a guessed homepage.
    ...(meta.sources?.length ? { sources: meta.sources } : {}),
    ...(meta.provider || search.provider ? { searchProvider: meta.provider || search.provider } : {}),
    ...(search.providerError ? { searchProviderError: search.providerError } : {}),
    approxHtmlChars: html.length,
  }
}

function loadBuiltinSkill(sk, userSkills, access) {
  if (!canAccessSkill(sk.id, access)) return skillAccessError(sk.id, access)
  const extensions = extensionsForBuiltin(userSkills, sk.id)
  const note =
    sk.id === 'research-report'
      ? 'For one-step search + long report on the canvas, call search_and_create_document (report mode). Use this skill when you need citation/section rules while writing HTML yourself.'
      : SKILL_NOTE
  return {
    skill_id: sk.id,
    name: sk.name,
    instructions: appendBuiltinExtensions(sk.body, extensions),
    note,
    ...(extensions.length ? { extendedBy: extensions.map((e) => e.name) } : {}),
    ...(sk.tools?.length
      ? { companionTools: filterCompanionToolsForAccess(sk.tools, access) }
      : {}),
  }
}

function loadUserSkill(us, access) {
  return {
    skill_id: us.name,
    name: us.name,
    instructions: us.body,
    note: 'User-authored skill. Follow these instructions using your core tools.',
    ...(Array.isArray(us.tools) && us.tools.length
      ? { companionTools: filterCompanionToolsForAccess(us.tools, access) }
      : {}),
  }
}

const SKILL_HANDLERS = {
  async create_canvas_image(args, ctx) {
    if (asksForPageImages(ctx?.latestUserMessage)) return { ...PAGE_IMAGES_ERROR }
    const { prompt, aspectRatio = 'square', preserveSubjects = true } = args
    const sourceIds = normalizeSourceShapeIds(args.sourceShapeIds)
    const mode = canvasImageMode(args, sourceIds)
    // Compose: do NOT apply A6 editorial baseline — it fights identity lock by
    // rewriting the brief as generic "magazine photo" language.
    const enrichedPrompt = mode === 'compose' ? String(prompt || '').trim() : enrichImagePrompt(prompt)
    const placement = normalizeImagePlacementArgs(args.placement)

    const { storeState, inputs } = readImageInputs(ctx, args, mode, sourceIds)
    if (mode === 'compose' && inputs.sourceImageUrls.length === 0) {
      return composeSourcesMissing(storeState, inputs.unresolvedSourceIds)
    }
    await resolveLocalImageInputs(inputs, ctx.resolveLocalImageSource)

    const study = studyOf(args, storeState, sourceIds)
    ctx.sseWriter?.write({ type: 'progress', text: imageProgressText(mode, study) })
    const result = await makeCanvasImage({ mode, prompt: enrichedPrompt, aspectRatio, inputs, preserveSubjects, study, ctx })

    const created = await placeCanvasImage(ctx, placement, aspectRatio, result.url, study)
    if (placementUnconfirmed(created)) {
      return { error: created?.error || 'The image was saved locally, but canvas placement was not confirmed. Please retry.', url: result.url }
    }
    return canvasImageReceipt({ created, result, aspectRatio: study ? study.ratio : aspectRatio, mode: study ? 'study' : mode, inputs, enrichedPrompt, prompt })
  },

  load_skill(args, ctx) {
    const skillId = args.skill_id
    const userSkills = ctx?.userSkills || []
    const access = ctx?.capabilityAccess
      || resolveIdentityCapabilityAccess({ userEmail: ctx?.userEmail, userId: ctx?.userId })

    // Built-in markdown skill first (wins on id/name collision — predictable).
    const sk = findMarkdownSkill(skillId)
    if (sk) return loadBuiltinSkill(sk, userSkills, access)

    // User-authored skill (an extension invoked directly resolves to its built-in target).
    const us = findUserSkill(userSkills, skillId)
    if (us && us.extends) {
      return SKILL_HANDLERS.load_skill({ skill_id: us.extends }, ctx)
    }
    if (us) return loadUserSkill(us, access)

    const knownIds = [
      ...discoverMarkdownSkills().map(s => s.id),
      ...userSkills.filter(s => s.enabled).map(s => s.name),
    ]
    return {
      error: `Unknown skill: "${skillId}". Known skill ids: ${knownIds.length ? knownIds.join(', ') : '(none)'}. Check the skill list in the system prompt.`,
    }
  },

  async search_and_create_document(args, ctx) {
    if (asksForStories(ctx?.latestUserMessage)) return { ...STORIES_NOT_SEARCH_ERROR }
    const apiKey = openRouterKeyFromCtx(ctx)
    if (!apiKey) return { error: 'OpenRouter API key not configured. Add one in Settings → Em.' }

    const { query, title, placement = {}, mode } = args
    const effectiveMode = mode === 'quick' ? 'quick' : 'report'
    const report = effectiveMode === 'report'

    // Same gather path as durable deep-research jobs: Tavily when TAVILY_API_KEY is set,
    // otherwise OpenRouter web plugin. Passing rawExcerpt + structured results keeps Sources
    // on titled direct URLs instead of Gemini vertexaisearch redirects.
    const search = await searchWeb(query, {
      apiKey,
      maxResults: report ? 10 : 6,
      extractPoints: !report,
    })
    if (!searchFoundSources(search)) {
      return { error: 'Research could not retrieve sources. Try a narrower topic or check your connection.' }
    }

    const earlier = await recallAndRecordSearch(ctx, query, search)
    const { html, meta } = await buildResearchCanvasHtml({
      title,
      query,
      apiKey,
      mode: effectiveMode,
      ...researchSourcesFromSearch(search, earlier),
    })

    const resolved = researchDocumentPlacement(ctx, placement, report)
    const created = await createBoardItem(ctx, 'document', researchDocumentConfig(resolved, title, html))
    if (placementUnconfirmed(created)) {
      return { error: created?.error || 'The report was written, but canvas placement was not confirmed. Please retry.' }
    }
    return researchDocumentReceipt({ created, title, resolved, meta, search, html })
  },
}

/** Is this a skill tool (one executeSkillTool runs)? */
export function hasSkillHandler(name) {
  return Object.hasOwn(SKILL_HANDLERS, name)
}

/**
 * Execute a skill tool call. Returns null if not a skill tool.
 */
export async function executeSkillTool(toolCall, ctx) {
  const fn = SKILL_HANDLERS[toolCall.name]
  if (!fn) return null

  // Clone so coercion (e.g. sourceShapeIds JSON string → array) does not mutate the loop transcript.
  const args = { ...(toolCall.arguments || {}) }
  const validation = validateCompoundSkillArgs(toolCall.name, args)
  if (validation) {
    return {
      status: 'error',
      error: 'Validation failed',
      message: validation.errors.join('; '),
      errors: validation.errors,
    }
  }

  try {
    return await fn(args, ctx)
  } catch (err) {
    console.error(`[Skill:${toolCall.name}] Error:`, err.message)
    return { error: err.message }
  }
}

// Re-export for tests and tooling
export { discoverMarkdownSkills, findMarkdownSkill, parseSkillMarkdown } from './skillLoader.js'
