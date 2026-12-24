import { randomUUID } from 'node:crypto'
import { EDIT_TOOLS } from '../../server/agent-v2/scene/editResult.js'
import { activeStepIndex } from '../services/museTaskPlan.js'
import { addTurnMessage, markTaskStopped, stopTurn } from './muse-task.js'

/**
 * Concurrent Chat Lane while a Work-Lane turn is already running on a board.
 *
 * The open board stays single-writer (so layout settlement, live glance, and
 * single-step undo stay intact). While a work turn owns board mutations, a
 * concurrent chat turn runs with read-only + off-board tools plus one
 * coordination tool (`manage_running_work`) so the person can keep talking
 * freely about anything — and optionally steer, stop, or queue a follow-up.
 */

export const CHAT_LANE_BLOCKED_TOOLS = Object.freeze(new Set([
  ...EDIT_TOOLS,
  'change_board',
  'canvas_bash_apply',
  'create_canvas_image',
  'manage_task',
  'execute_canvas_program',
  'enqueue_research_report_job',
]))

export const MANAGE_RUNNING_WORK_TOOL = Object.freeze({
  type: 'function',
  function: {
    name: 'manage_running_work',
    description:
      'Coordinate the long-running work already active on this board while you chat. '
      + 'Use ONLY when the person asks to adjust the running work ("steer"), cancel it ("stop"), '
      + 'or run a follow-up board change right after it finishes ("queue_followup"). '
      + 'Do not call this for ordinary conversation, unrelated questions, or status checks.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['steer', 'stop', 'queue_followup'],
          description: 'How to coordinate the running work.',
        },
        message: {
          type: 'string',
          description: 'Required for "steer" and "queue_followup": concise note describing what to adjust or do next.',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
})

const toolName = (tool) => tool?.function?.name || tool?.name || ''

/** Strip board-mutating tools and add `manage_running_work` for a concurrent chat turn. */
export function filterChatLaneTools(tools = []) {
  const safe = (Array.isArray(tools) ? tools : []).filter((tool) => !CHAT_LANE_BLOCKED_TOOLS.has(toolName(tool)))
  if (!safe.some((tool) => toolName(tool) === 'manage_running_work')) {
    safe.push(MANAGE_RUNNING_WORK_TOOL)
  }
  return safe
}

/** Never let `load_skill` unlock board-mutating tools on a concurrent chat turn. */
export function filterChatLaneSkillTools(unlocked = []) {
  return (Array.isArray(unlocked) ? unlocked : []).filter((tool) => !CHAT_LANE_BLOCKED_TOOLS.has(toolName(tool)))
}

function activeTaskStatusLine(activeTask) {
  if (!activeTask?.steps?.length) return ''
  const title = activeTask.title || activeTask.goal || 'Active task'
  const idx = activeStepIndex(activeTask.steps)
  const step = idx >= 0 ? activeTask.steps[idx] : null
  if (!step) return `- Task: "${title}"`
  return `- Task: "${title}" (step ${idx + 1} of ${activeTask.steps.length}: ${step.description})`
}

function waitingStatusLine(snapshot) {
  const flags = []
  if (snapshot.waitingForBoard) flags.push('waiting for this board to be open again')
  if (snapshot.approvalPending) flags.push('waiting on the person to approve a change')
  return flags.length ? `- Status: ${flags.join('; ')}` : ''
}

/** Live system prompt block describing the active work turn on this board. */
export function formatRunningWorkPrompt(snapshot, activeTask = null) {
  if (!snapshot) return ''
  const lines = [
    '## Running work on this board',
    'Another turn of yours is already working on this board in parallel while you talk here:',
  ]
  if (snapshot.userMessage) {
    lines.push(`- Request: "${snapshot.userMessage}" (running ${snapshot.elapsedSec}s)`)
  } else {
    lines.push(`- Active board work (running ${snapshot.elapsedSec}s)`)
  }
  const taskLine = activeTaskStatusLine(activeTask)
  if (taskLine) lines.push(taskLine)
  if (snapshot.latestTrace) lines.push(`- Latest activity: ${snapshot.latestTrace}`)
  const waitLine = waitingStatusLine(snapshot)
  if (waitLine) lines.push(waitLine)
  lines.push(
    'Talk freely and answer directly right now (unrelated questions, brainstorming, or a quick status check).',
    'Board-editing tools are paused in this reply until the running work finishes.',
    'Only call `manage_running_work` if the person wants to adjust the running work (`steer`), cancel it (`stop`), or queue a board edit to run right after (`queue_followup`).',
  )
  return lines.join('\n')
}

async function handleSteerAction(surfaceId, message) {
  const clean = String(message || '').trim()
  if (!clean) return { ok: false, action: 'steer', error: 'A message is required to steer the running work.' }
  const id = `steer-${randomUUID().slice(0, 8)}`
  const accepted = addTurnMessage(surfaceId, { id, text: clean, internal: true })
  if (!accepted) {
    return {
      ok: false,
      action: 'steer',
      error: 'No running work could take that note (it may have just finished).',
    }
  }
  return {
    ok: true,
    action: 'steer',
    id,
    note: 'Delivered to the running work; it will pick this up at its next step.',
  }
}

async function handleStopAction({ surfaceId, kv, userId, sse }) {
  const stopped = stopTurn(surfaceId)
  const task = stopped ? await markTaskStopped(kv, { userId, surfaceId }).catch(() => null) : null
  if (task) sse?.write({ type: 'task', task })
  return {
    ok: stopped,
    action: 'stop',
    stopped,
    ...(stopped ? { note: 'Stopped the running work.' } : { error: 'No running work was active to stop.' }),
  }
}

function handleQueueFollowupAction(message, sse) {
  const clean = String(message || '').trim()
  if (!clean) return { ok: false, action: 'queue_followup', error: 'A message is required to queue a follow-up.' }
  const id = `followup-${randomUUID().slice(0, 8)}`
  sse?.write({ type: 'work_followup', id, text: clean })
  return {
    ok: true,
    action: 'queue_followup',
    id,
    queued: clean,
    note: 'Queued to run on the board as soon as the current work finishes.',
  }
}

/** Execute `manage_running_work` on a concurrent chat turn. */
export async function runManageRunningWorkTool(args, { surfaceId, kv, userId, sse }) {
  const action = String(args?.action || '').trim().toLowerCase()
  if (action === 'steer') return handleSteerAction(surfaceId, args?.message)
  if (action === 'stop') return handleStopAction({ surfaceId, kv, userId, sse })
  if (action === 'queue_followup') return handleQueueFollowupAction(args?.message, sse)
  return { ok: false, error: 'Unsupported action. Use steer, stop, or queue_followup.' }
}
