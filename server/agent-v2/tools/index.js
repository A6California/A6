/**
 * Core Tools — the flat list of Em's tools and their handlers.
 *
 * The Em profile (src/runtime/em-profiles.js) picks which of them a turn
 * offers. The board is changed with change_board; the older create_shape,
 * update_shape, delete_shapes, connect_shapes and place tools are gone.
 *
 * Skills (compound capabilities loaded on demand) live in ../skills/
 * and can inject additional tools when the model loads them.
 */

import { resolveNamedArgs } from './resolveNames.js'
import * as observeCanvas from './observeCanvas.js'
import * as navigateCanvas from './navigateCanvas.js'
import * as glance from './glance.js'
import * as readShapeContent from './readShapeContent.js'
import * as webSearch from './webSearch.js'
import * as memory from './memory.js'
import { filterCompanionToolsForAccess } from '../access/capabilityPolicy.js'

// Legacy individual memory tools — kept for backward compat handlers
import * as saveMemory from './saveMemory.js'
import * as recallMemory from './recallMemory.js'
import * as enqueueCanvasJob from './enqueueCanvasJob.js'
import * as editShapeContent from './editShapeContent.js'
import * as transformContent from './transformContent.js'
import * as saveCustomSkill from './saveCustomSkill.js'
import * as executeCanvasProgram from './executeCanvasProgram.js'
import * as mindMap from './mindMap.js'
import * as styleCards from './styleCards.js'
import * as logFeedback from './logFeedback.js'
import * as reportBug from './reportBug.js'
import * as followUpBug from './followUpBug.js'
import * as manageTask from './manageTask.js'
import * as capturePage from './capturePage.js'
import * as referenceHunt from './referenceHunt.js'
import * as changeBoard from './changeBoard.js'
import * as reactToMessage from './reactToMessage.js'
import * as sampleColors from './sampleColors.js'
import { validateCoreToolArgs } from './toolArgsValidation.js'

// The anchor finders: the annotate skill brings them; they are not core tools.
import * as findImageVisualAnchors from './findImageVisualAnchors.js'
import * as findTextAnchors from './findTextAnchors.js'

const TOOL_MODULES = [
  observeCanvas,
  navigateCanvas,
  glance,
  readShapeContent,
  editShapeContent,
  transformContent,
  executeCanvasProgram,
  webSearch,
  memory,
  saveCustomSkill,
  enqueueCanvasJob,
  mindMap,
  logFeedback,
  reportBug,
  followUpBug,
  manageTask,
  capturePage,
  referenceHunt,
  reactToMessage,
  sampleColors,
]

/**
 * OpenAI-format tool schemas for the LLM.
 * Pass this to the model's `tools` parameter on every turn.
 */
// Reading a style is a step in many chains (see capabilities/toolMap.js), so
// it is always offered rather than unlocked by a skill.
const STYLE_TOOL_SCHEMAS = [styleCards.readSchema, styleCards.listSchema]

export const CORE_TOOLS = [
  ...TOOL_MODULES.map(m => m.schema),
  mindMap.readSchema,
  ...STYLE_TOOL_SCHEMAS,
]

/** Core tools visible to the model for this request. Limited companion tools load via skills. */
export function getCoreToolsForUser({ capabilityAccess } = {}) {
  const baseCore = [...TOOL_MODULES.map(m => m.schema), mindMap.readSchema, ...STYLE_TOOL_SCHEMAS]
  // With an explicit access map, every protected tool follows its capability.
  if (capabilityAccess) return filterCompanionToolsForAccess(baseCore, capabilityAccess)
  // glance needs a host that can draw it; only an explicit access map turns it on.
  // glance and capture_page stay off until the host turns the capability on.
  return baseCore.filter((tool) => {
    const name = tool?.function?.name
    return name !== glance.schema.function.name
      && name !== capturePage.schema.function.name
      && name !== referenceHunt.schema.function.name
  })
}

const handlerMap = Object.fromEntries(
  TOOL_MODULES.map(m => [m.schema.function.name, m.handler])
)

// mind_map registers via TOOL_MODULES; read_map is the module's second tool.
handlerMap[mindMap.readSchema.function.name] = mindMap.readHandler

handlerMap[logFeedback.schema.function.name] = logFeedback.handler
handlerMap['send_feedback'] = logFeedback.handler
handlerMap['record_feedback'] = logFeedback.handler

// Style tools — schemas are core (above); the read-style skill adds guidance.
handlerMap[styleCards.readSchema.function.name] = styleCards.readHandler
handlerMap[styleCards.listSchema.function.name] = styleCards.listHandler

// change_board: offered only by the lean Em profile (src/runtime/em-profiles.js).
handlerMap[changeBoard.schema.function.name] = changeBoard.handler

// Compatibility for older skill instructions / conversation traces.
handlerMap[enqueueCanvasJob.legacySchema.function.name] = enqueueCanvasJob.handler

// The skill-injected anchor finders.
for (const mod of [findImageVisualAnchors, findTextAnchors]) {
  handlerMap[mod.schema.function.name] = mod.handler
}

// Backward-compat aliases for legacy memory tool names
handlerMap['save_memory'] = saveMemory.handler
handlerMap['recall_memory'] = recallMemory.handler

// Aliases for common LLM hallucinations of tool names
handlerMap['navigate'] = handlerMap['navigate_canvas']
handlerMap['observe'] = handlerMap['observe_canvas']
handlerMap['get_shape_content'] = handlerMap['read_shape_content']
handlerMap['read_content'] = handlerMap['read_shape_content']
handlerMap['edit_content'] = handlerMap['edit_shape_content']
handlerMap['edit_text'] = handlerMap['edit_shape_content']
handlerMap['transform'] = handlerMap['transform_content']
handlerMap['format_content'] = handlerMap['transform_content']

/**
 * Execute a tool call. Returns the result object (success or error).
 *
 * @param {Object} toolCall - { name, arguments }
 * @param {Object} ctx - Shared context: { clientBridge, surfaceStore, userId, surfaceId, getStoreState }
 */
// Mind-map tools have their own name rule for ideas (mindMap.js).
const NAME_FREE_TOOLS = new Set(['mind_map', 'read_map'])

export async function executeToolCall(toolCall, ctx) {
  const fn = handlerMap[toolCall.name]
  if (!fn) return { error: `Unknown tool: ${toolCall.name}` }

  const validation = validateCoreToolArgs(toolCall.name, toolCall.arguments || {})
  if (validation) {
    return { status: 'error', error: 'Validation failed', errors: validation.errors }
  }

  // A6-585 phase 3: a part's name works wherever its id does.
  let args = toolCall.arguments || {}
  if (!NAME_FREE_TOOLS.has(toolCall.name)) {
    const resolved = resolveNamedArgs(args, ctx?.getStoreState?.()?.shapes)
    if (resolved.error) return { status: 'error', confirmed: false, ...resolved }
    args = resolved.args
  }

  try {
    return await fn(args, ctx)
  } catch (err) {
    console.error(`[Tool:${toolCall.name}] Error:`, err.message)
    return { error: err.message }
  }
}

/**
 * Merge additional tool schemas (from loaded skills) with core tools.
 * Returns a new array — does not mutate CORE_TOOLS.
 */
export function mergeSkillTools(skillSchemas = [], { userEmail, capabilityAccess } = {}) {
  const base = getCoreToolsForUser({ userEmail, capabilityAccess })
  if (!skillSchemas.length) return base
  return [...base, ...skillSchemas]
}
