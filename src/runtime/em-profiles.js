/**
 * Em profiles — which Em runs a turn.
 *
 * A profile decides three things in one place: the tools Em is offered, when
 * Em asks before changing the board, and the few prompt lines that go with
 * that. The turn journal records the profile on every row, so two profiles
 * can be compared on the same tasks (scripts/em-race).
 *
 * - `empowered`: the default local Em. The skills tools and asking rule, but each
 *   spatial edit answers with a picture of what it changed, glance stays open all
 *   turn, and the loop stops steering her (no advisory critic). Its prompt is
 *   server/agent-v2/prompt/em-prompt-empowered.md.
 * - `skills`: the control, opt in with A6_EM_PROFILE=skills. A few general tools,
 *   one change tool (change_board) that applies a whole step as one undo, and asks
 *   only before deleting several of the person's items. Loading a skill adds the
 *   tools that skill declares in its own SKILL.md for the rest of the turn (see
 *   skillToolsFor). Its prompt is the one file, server/agent-v2/prompt/em-prompt.md.
 */

import { schema as changeBoardSchema } from '../../server/agent-v2/tools/changeBoard.js'
import { imageTargetSchema as glanceImageSchema, empoweredGlanceSchema } from '../../server/agent-v2/tools/glance.js'
import { readSchema as observeReadSchema } from '../../server/agent-v2/tools/observeCanvas.js'
import { canvasBashApplyScriptSchema, canvasBashScriptSchema } from './canvas-bash-script.js'

// Empowered is the default local Em (Espen, 2026-11-22). skills stays the control arm, reachable
// through A6_EM_PROFILE=skills for A/B runs and as an instant rollback.
export const DEFAULT_EM_PROFILE = 'empowered'

const SKILLS_TOOLS = Object.freeze([
  // look
  'observe_canvas', 'glance', 'sample_colors',
  // change
  'change_board', 'canvas_bash', 'canvas_bash_apply',
  // make and fetch
  'create_canvas_image', 'web_search', 'read_page', 'capture_page',
  // remember, plan, and react
  'memory', 'recall_research', 'manage_task', 'load_skill', 'react_to_message',
])

// A shared tool in the shape skills offers it: glance on one image's id shows the image, since see_image is not here,
// and observe_canvas reads items in full (shapeIds), since read_shape_content is not here.
const SKILLS_SCHEMAS = Object.freeze({ glance: glanceImageSchema, observe_canvas: observeReadSchema })

// The empowered profile (the default): the same tools, but Em sees the result of every spatial edit with the edit,
// glances more, has structured canvas_bash (_json/open.json + _work/changes.json), and the loop stops steering her.
const EMPOWERED_SCHEMAS = Object.freeze({
  ...SKILLS_SCHEMAS,
  glance: empoweredGlanceSchema,
  canvas_bash: canvasBashScriptSchema,
  canvas_bash_apply: canvasBashApplyScriptSchema,
})

export const EM_PROFILES = Object.freeze({
  // The control arm (A6_EM_PROFILE=skills). Same tools every turn; loading a skill adds its builder tool for that turn.
  // Its prompt is the one file (src/runtime/localPrompt.js, emPrompt), so it has no lines of its own here.
  skills: Object.freeze({
    id: 'skills',
    tools: SKILLS_TOOLS,
    extraTools: [changeBoardSchema],
    schemas: SKILLS_SCHEMAS,
    approval: 'deletes',
    skillTools: true,
  }),
  // The default. Its prompt is server/agent-v2/prompt/em-prompt-empowered.md.
  empowered: Object.freeze({
    id: 'empowered',
    empowered: true,
    scriptPower: true,
    tools: SKILLS_TOOLS,
    extraTools: [changeBoardSchema],
    schemas: EMPOWERED_SCHEMAS,
    approval: 'deletes',
    skillTools: true,
  }),
})

/** The tool names a profile offers every turn, or null with no profile. */
export function profileOffers(profile) {
  if (!profile?.tools) return null
  return [...new Set([...profile.tools, ...(profile.extraTools || []).map((t) => t.function?.name || t.name)])]
}

/** The profile for a turn: the request's choice, else the server's (`A6_EM_PROFILE`), else empowered. */
export function resolveEmProfile({ requested = null, env = process.env } = {}) {
  for (const id of [requested, env?.A6_EM_PROFILE]) {
    const key = typeof id === 'string' ? id.trim().toLowerCase() : ''
    if (key && Object.prototype.hasOwnProperty.call(EM_PROFILES, key)) return EM_PROFILES[key]
  }
  return EM_PROFILES[DEFAULT_EM_PROFILE]
}

const nameOf = (tool) => tool?.function?.name

/** The tool schemas this profile offers, from everything the turn could offer. */
export function toolsForProfile(profile, tools = []) {
  if (!profile?.tools) return tools
  const allowed = new Set(profile.tools)
  const offered = [...tools, ...(profile.extraTools || [])].filter((tool) => allowed.has(nameOf(tool)))
  const seen = new Set()
  return offered
    .filter((tool) => !seen.has(nameOf(tool)) && seen.add(nameOf(tool)))
    .map((tool) => profile.schemas?.[nameOf(tool)] || tool)
}

/**
 * A call to a tool this profile does not offer gets this answer instead of
 * running. Without it the model could reach every handler by name and the
 * profile would not be what was measured.
 */
export function offProfileAnswer(profile, toolName, offeredNames = []) {
  if (!profile?.tools || offeredNames.includes(toolName)) return null
  return {
    error: `${toolName} is not one of your tools. Do the same work with your own tools: most board changes go through change_board. If none of them can do it, tell the person plainly, without naming tools, and offer the nearest thing. Your tools are: ${offeredNames.join(', ')}.`,
    code: 'tool_not_offered',
    confirmed: false,
  }
}

/**
 * The tools a just-loaded skill brings into the rest of the turn on this profile.
 *
 * A skill declares them in its own SKILL.md, two ways:
 * - `companionTools`: new schemas from its ```tools block (load_skill returns them).
 * - `toolNames`: tools that already exist, named in its frontmatter (`tools: a, b`),
 *   looked up in `available`, everything this turn could offer before the profile
 *   cut it down (so a tool the person's access turns off stays off).
 *
 * Returns [] on a profile without skill tools, else the schemas to offer.
 */
export function skillToolsFor(profile, { companionTools = [], toolNames = [], available = [] } = {}) {
  if (!profile?.skillTools) return []
  const named = toolNames
    .map((name) => available.find((tool) => nameOf(tool) === name))
    .filter(Boolean)
  const seen = new Set()
  return [...(Array.isArray(companionTools) ? companionTools : []), ...named]
    .filter((tool) => nameOf(tool) && !seen.has(nameOf(tool)) && seen.add(nameOf(tool)))
}
