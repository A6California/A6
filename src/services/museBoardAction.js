/**
 * Human labels for Em sidebar traces.
 * Never leak raw tool / action type names into the panel.
 */

import { toolActivityLine, toolOutcomeLine } from '../../shared/emToolActivity.js'
import { BRIDGE_TRACE_LABELS, isSilentBridgeAction } from '../../shared/boardBridgeManifest.js'

const TOOL_ONLY_LABELS = Object.freeze({
  observe_canvas: 'Reading the board',
  observe: 'Reading the board',
  execute_canvas_program: 'Working on the board',
  read_shape_content: 'Reading from the board',
  read_content: 'Reading from the board',
  transform_content: 'Formatting text',
  load_skill: 'Loading a skill',
  web_search: 'Searching the web',
  recall_memory: 'Checking notes',
  recall: 'Checking notes',
  memory: 'Checking notes',
  mind_map: 'Updating the mind map',
  create_canvas_image: 'Making an image',
})

const ACTION_LABELS = Object.freeze({
  ...BRIDGE_TRACE_LABELS,
  ...TOOL_ONLY_LABELS,
})

export function isEngineerThinking(text) {
  const value = String(text || '').trim()
  return /^Intent:/i.test(value) || /classifier read:/i.test(value)
}

export function appendTrace(list, line) {
  const text = String(line || '').replace(/\s+/g, ' ').trim()
  const next = Array.isArray(list) ? list : []
  if (!text) return next
  if (next[next.length - 1] === text) return next
  return [...next, text]
}

function normalizeActionType(value) {
  return String(value || '')
    .trim()
    .replace(/[\s-]+/g, '_')
    .toLowerCase()
}

function describeCreateAction(params) {
  const grid = params.gridRef ? ` at ${params.gridRef}` : ''
  const kind = String(params.type || 'a shape').replace(/[_-]+/g, ' ')
  return `Placing ${kind}${grid}`
}

function describeNavigateAction(params) {
  return params.gridRef ? `Looking at ${params.gridRef}` : 'Moving the camera'
}

function describeLoadSkillAction(params) {
  if (!params.skill_id) return ACTION_LABELS.load_skill
  return `Loading the ${String(params.skill_id).replace(/[-_]+/g, ' ')} skill`
}

const DYNAMIC_DESCRIPTORS = Object.freeze({
  create_shape: describeCreateAction,
  create: describeCreateAction,
  place: describeCreateAction,
  navigate_canvas: describeNavigateAction,
  navigate: describeNavigateAction,
  load_skill: describeLoadSkillAction,
})

export function describeBoardAction(event) {
  const type = normalizeActionType(event?.actionType || event?.action || event?.type)
  // Silent bridge reads (e.g. mcp_board_state after an edit) have no sidebar line of their own.
  if (isSilentBridgeAction(type)) return ''
  const params = event?.params || event?.args || {}
  const dynamic = DYNAMIC_DESCRIPTORS[type]
  if (dynamic) return dynamic(params)
  return ACTION_LABELS[type] || 'Working on the board'
}

/**
 * Durable thinking lines for the sidebar. Transient heartbeats stay live-only.
 * "Using some_tool." fallbacks are rewritten so raw names never reach the panel.
 */
export function describeThinkingTrace(event) {
  const text = String(event?.text || '').replace(/\s+/g, ' ').trim()
  if (!text || isEngineerThinking(text)) return ''
  const using = text.match(/^Using ([a-z0-9_ -]+)\.?$/i)
  if (using) {
    const type = normalizeActionType(using[1])
    // A board action keeps its board words; any other tool gets its own line, not "Working on the board".
    return ACTION_LABELS[type] ? describeBoardAction({ actionType: type }) : toolActivityLine(type)
  }
  return text
}

/** What a finished search found, as one trace line ('' when there is nothing to add). */
export function describeToolOutcome(event) {
  return toolOutcomeLine(event?.name, event?.result, event?.success)
}
