import { CAPABILITY } from '../../server/agent-v2/access/capabilityPolicy.js'
import { buildSceneGraph } from '../../server/agent-v2/scene/sceneContract.js'
import { getSkillListPrompt } from '../../server/agent-v2/skills/index.js'
import { buildCapabilityTable, capabilitiesFor } from '../../server/agent-v2/capabilities/toolMap.js'
import { buildEmPrompt, readEmpoweredPromptFile } from '../../server/agent-v2/prompt/emPrompt.js'
import { describeBoardAmounts } from '../../server/agent-v2/scene/boardAmounts.js'
import {
  formatViewportVisibilitySections,
  visibilityTagForShape,
} from '../../server/agent-v2/scene/viewportVisibility.js'
import {
  appendImageCaptionIndex,
  resolveImageCaption,
  shortImageCaption,
} from '../../server/agent-v2/scene/imageCaptionPrompt.js'

/**
 * Local Em's system prompt: the one prompt file (server/agent-v2/prompt/em-prompt.md)
 * as the stable half, then vault memory, the active task and the live scene.
 *
 * `buildSystemPrompt` takes a scene that is already built. `buildLocalSystemPrompt`
 * builds the scene from vault store state, then calls it.
 */

// When this turn's model cannot take pictures (no glance).
export const CAPTION_ONLY_IMAGE_POLICY = [
  '### Image semantics',
  'When **Image captions (cached)** are present, they are all you can know about an image this turn. If a question needs what is inside an image beyond its caption, say you cannot look at images with this model.',
].join('\n')

const SEE_IMAGE_NAME = /`see_image`|\bsee_image\b/g

/** Capability text for Em, who reads images with glance instead of see_image. */
export function withGlanceForImages(text) {
  return String(text || '').replace(SEE_IMAGE_NAME, (name) => (name.startsWith('`') ? '`glance` (on the image\'s id)' : 'glance (on the image\'s id)'))
}

const READ_SHAPE_CONTENT_NAME = /`read_shape_content`|\bread_shape_content\b/g

/** Capability and notes text for Em, who reads items in full with observe_canvas (shapeIds). */
export function withObserveForReading(text) {
  return String(text || '').replace(READ_SHAPE_CONTENT_NAME, (name) => (name.startsWith('`') ? '`observe_canvas` (shapeIds)' : 'observe_canvas (shapeIds)'))
}

export function buildLocalSceneContext(storeState) {
  const scene = buildSceneGraph(storeState || {}, { budget: 'compact' })
  return {
    scene,
    sceneContext: {
      summaryComplete: true,
      shapeCount: scene.shapeCount,
      allShapes: Object.values(storeState?.shapes || {}),
      imageIds: Object.keys(storeState?.imageSources || {}),
    },
  }
}

function otherArtifactIndexLines(shapes, viewport) {
  return (shapes || []).map((s) => {
    const caption = s.type === 'image' ? resolveImageCaption(s) : null
    const label = s.content || s.contentPreview || s.title || s.label || caption || ''
    const previewText = shortImageCaption(label, 60)
    const preview = previewText ? ` "${previewText}"` : ''
    const visibility = visibilityTagForShape(s, viewport)
    const visibilitySuffix = visibility === 'unknown' ? '' : ` [${visibility}]`
    return `${s.id} [${s.type}] pos(${Math.round(s.x ?? 0)},${Math.round(s.y ?? 0)}) ${Math.round(s.w ?? s.width ?? 0)}×${Math.round(s.h ?? s.height ?? 0)}${preview}${visibilitySuffix}`
  })
}

function joinLines(parts) {
  return parts.filter((line) => line !== undefined && line !== null).join('\n')
}

/**
 * The system prompt in two halves. `stable` holds only text that is the same
 * from turn to turn (the prompt file, capability table, skill list); the model
 * provider caches it together with the tool schemas. `live` holds everything
 * that moves (memory, daily note, active task, scene, viewport, notes). Keep
 * anything that changes per turn, per day or per board edit out of `stable`,
 * or every turn pays the full prompt again.
 */
export function buildSystemPromptParts({
  memoryPrompt = '',
  activeTaskPrompt = '',
  runningWorkPrompt = '',
  scene = { shapes: [], shapeCount: 0 },
  viewport = null,
  zoomLevel: _zoomLevel,
  capabilityAccess,
  customSkills = [],
  notesPrompt = '',
  emProfile = null,
  offers = null,
  skillTools = false,
  boardTitle,
  boardFacts,
} = {}) {
  return {
    stable: oneFileStable({ capabilityAccess, customSkills, offers, skillTools, emProfile }),
    live: livePart({ memoryPrompt, activeTaskPrompt, runningWorkPrompt, scene, viewport, capabilityAccess, notesPrompt, boardTitle, boardFacts }),
  }
}

/** The stable half from server/agent-v2/prompt/em-prompt.md: one file, one version. */
function oneFileStable({ capabilityAccess, customSkills, offers, skillTools, emProfile }) {
  const text = buildEmPrompt({
    ...(emProfile === 'empowered' ? { text: readEmpoweredPromptFile() } : {}),
    capabilityTable: withObserveForReading(withGlanceForImages(buildCapabilityTable(capabilitiesFor(offers, { skillTools })))),
    skillsList: getSkillListPrompt({ userSkills: customSkills, userEmail: 'local', userId: 'local', capabilityAccess, offers }),
  })
  // A model that cannot take pictures this turn hears so; the file assumes it can look.
  return capabilityAccess?.[CAPABILITY.BOARD_GLANCE] === true ? text : `${text}\n\n${CAPTION_ONLY_IMAGE_POLICY}`
}

/**
 * The scene as Em reads it. The board's own title goes first; the page name
 * goes, since a board has one page and its name ("Idea") is not what the
 * person calls the board (S7-1).
 */
export function sceneForPrompt(scene, boardTitle) {
  if (!boardTitle) return scene
  const { page, ...rest } = scene
  const { name: _name, ...pageWithoutName } = page || {}
  return { board: { title: boardTitle }, ...rest, ...(page ? { page: pageWithoutName } : {}) }
}

/** The line that names the open board, or none when its title is not known. */
function boardTitleLines(boardTitle) {
  return boardTitle ? [`The open board is "${boardTitle}".`] : []
}

function sceneHeadingLines({ scene, boardTitle }) {
  return [
    '## Current scene',
    // The prompt file says the rest in Your tools (Looking, The grid); say it once.
    'The board as it was when this message arrived.',
    ...boardTitleLines(boardTitle),
    JSON.stringify(sceneForPrompt(scene, boardTitle)),
  ]
}

function boardFactsFor(storeState) {
  return describeBoardAmounts(storeState?.shapes)
}

/** Sums in code, not in the model's head (S10, Em Policy P7). */
function boardFactLines(boardFacts) {
  return boardFacts?.length ? ['', ...boardFacts] : []
}

function livePart({ memoryPrompt, activeTaskPrompt, runningWorkPrompt, scene, viewport, capabilityAccess, notesPrompt, boardTitle, boardFacts }) {
  const shapes = scene.shapes || []
  const live = [
    ...(memoryPrompt ? [memoryPrompt, ''] : []),
    // Same place as hosted em-v2: the durable task outlives the chat tail.
    ...(activeTaskPrompt ? [activeTaskPrompt, ''] : []),
    ...(runningWorkPrompt ? [runningWorkPrompt, ''] : []),
    ...sceneHeadingLines({ scene, boardTitle }),
  ]

  if (viewport) {
    live.push(...formatViewportVisibilitySections(shapes, viewport))
  }

  live.push(...boardFactLines(boardFacts))

  appendImageCaptionIndex(live, shapes, {
    look: capabilityAccess?.[CAPABILITY.BOARD_GLANCE] === true ? 'glance' : 'none',
  })

  live.push('', '### Other artifacts (summary — use observe_canvas for full content)')
  const indexLines = otherArtifactIndexLines(shapes, viewport)
  if (indexLines.length) live.push(indexLines.join('\n'))
  else live.push('(none)')

  if (notesPrompt) live.push('', withObserveForReading(notesPrompt))

  return joinLines(live)
}

/** The whole system prompt as one string. Scene tests import this name. */
export function buildSystemPrompt(options = {}) {
  const { stable, live } = buildSystemPromptParts(options)
  return `${stable}\n\n${live}`
}

function selectedShapesFrom(scene) {
  if (Array.isArray(scene?.selectedShapes) && scene.selectedShapes.length) {
    return scene.selectedShapes
  }
  if (Array.isArray(scene?.selection) && scene.selection.length && Array.isArray(scene.shapes)) {
    const ids = new Set(scene.selection)
    return scene.shapes.filter((shape) => ids.has(shape.id))
  }
  return []
}

function selectedShapeHint(shape) {
  if (!shape) return ''
  return String(
    shape.content
    || shape.visualSummary
    || shape.title
    || shape.contentPreview
    || shape.label
    || shape.alt
    || '',
  ).replace(/\s+/g, ' ').trim()
}

/**
 * Hosted em-v2 prepends [SELECTED] onto the user turn so "this" / "it"
 * sit next to the live selection. Persist the raw chat text, not this prefix.
 */
export function applySelectionToUserMessage(userMessage, scene) {
  const text = String(userMessage || '')
  const selected = selectedShapesFrom(scene)
  if (!text.trim() || selected.length === 0) return text

  const count = selected.length
  const selectedImages = selected.filter((shape) => shape?.type === 'image')
  const selLines = selected.slice(0, 6).map((shape) => {
    const hint = selectedShapeHint(shape)
    const preview = hint ? `: "${hint.slice(0, 80)}"` : ''
    const id = shape.id ? ` (id: ${shape.id})` : ''
    return `  • ${shape.type || 'shape'}${preview}${id}`
  })
  const noun = count === 1 ? 'shape' : `${count} shapes`
  const deictics = count === 1
    ? '"this", "it", "that" → the shape below'
    : '"these"/"them" → the set below; "this" may mean one of them — use labels/summaries to pick which'
  const hints = [
    `[SELECTED ${noun.toUpperCase()} — ${deictics}]`,
    ...selLines,
    `[In focus: they have this selected right now. It may be what is on their mind even if the message does not mention it.]`,
  ]
  if (count === 1) {
    hints.push(
      `[Act on the selection above when the user says "this" or similar — do not ask for clarification]`,
    )
  } else if (selectedImages.length >= 2) {
    hints.push(
      `[Compose tip: if keeping a real face, put only that one image id in sourceShapeIds; use the other as referenceShapeId or describe it — do not dump every selected image into sourceShapeIds]`,
    )
  } else {
    hints.push(
      `[When the user says "this", map to the matching selected id using type/label; ask once only if truly ambiguous]`,
    )
  }

  return [...hints, '', text].join('\n')
}

export function buildLocalSystemPrompt({
  memoryPrompt = '',
  activeTaskPrompt = '',
  runningWorkPrompt = '',
  storeState,
  capabilityAccess,
  customSkills = [],
  viewport = null,
  notesPrompt = '',
  emProfile = null,
  offers = null,
  skillTools = false,
  boardTitle,
} = {}) {
  const { scene, sceneContext } = buildLocalSceneContext(storeState)
  const { stable, live } = buildSystemPromptParts({
    memoryPrompt,
    activeTaskPrompt,
    runningWorkPrompt,
    scene,
    viewport,
    capabilityAccess,
    customSkills,
    notesPrompt,
    emProfile,
    offers,
    skillTools,
    boardTitle,
    boardFacts: boardFactsFor(storeState),
  })
  return { prompt: `${stable}\n\n${live}`, stablePrompt: stable, livePrompt: live, scene, sceneContext }
}

/** The leading system messages for an Em turn: stable first, live second. */
export function systemMessagesFor(assembled) {
  return [
    { role: 'system', content: assembled.stablePrompt },
    { role: 'system', content: assembled.livePrompt },
  ]
}
