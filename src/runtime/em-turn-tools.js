import { executeSkillTool, hasSkillHandler } from '../../server/agent-v2/index.js'
import { EDIT_TOOLS, refusedEdit } from '../../server/agent-v2/scene/editResult.js'
import { getEmJob } from '../../server/agent-v2/jobs/museJobStore.js'
import { getActiveTask } from '../../server/agent-v2/tasks/activeTaskStore.js'
import { findMarkdownSkill } from '../../server/agent-v2/skills/skillLoader.js'
import { withToolLog } from '../../server/agent-v2/recentToolLog.js'
import { applyScriptedBash } from './canvas-bash-script.js'
import { recallResearch } from './research-recall.js'
import { runReadPage } from './read-page.js'
import { linkJobToTask } from './muse-task.js'
import { offProfileAnswer, skillToolsFor } from './em-profiles.js'
import { filterChatLaneSkillTools, runManageRunningWorkTool } from './em-chat-lane.js'
import { runCheckInTool } from './check-ins.js'
import { runEditionsTool } from './local-editions.js'
import { changeOtherBoard, otherBoardNamed } from './em-other-board.js'

const BOARD_EDITS = new Set(EDIT_TOOLS)

/**
 * The one check after Em changes the board, whichever tool made the change
 * (Em trim, step 5; promise emboard-7):
 *   - the edit is counted for the turn (state.edits),
 *   - its answer carries the board read back after it, with the problems it
 *     made, like cut-off text (scene/editResult.js),
 *   - Em's next glance reads the board again instead of a stale copy,
 *   - and on the empowered profile a visible change comes back with the
 *     picture of what it changed, so Em judges the result herself.
 *
 * `picture` overrides which answers get the picture (canvas_bash_apply's
 * script batches get one even for words), `touched` the ids it falls back to.
 */
export async function landChange(toolCall, execute, deps, options) {
  const { state, editResults, empowered, canGlance } = deps
  const result = await state.edits.track(toolCall, () => editResults.run(toolCall, execute))
  if (!refusedEdit(result)) state.glance.noteBoardChanged()
  return empowered.answer(state.glance, canGlance, toolCall, result, options)
}

const LOCAL_RUNTIME_TOOLS = new Set(['check_in', 'editions'])

/** Local runtime extension tools handled directly in the runtime (check_in, editions). */
async function dispatchLocalRuntimeTool(toolCall, runtimeCtx) {
  if (toolCall.name === 'check_in') return runCheckInTool(toolCall.arguments || {}, runtimeCtx)
  if (toolCall.name === 'editions') return runEditionsTool(toolCall.arguments || {}, runtimeCtx)
  return null
}

/** A research job Em started shows as a checklist step, and starts now. */
async function trackResearchJob({ jobId, kv, userId, surfaceId, sse, ctx }) {
  ctx.jobRunner?.poke()
  const job = await getEmJob(kv, userId, jobId)
  if (!job) return
  const task = await linkJobToTask(kv, { userId, surfaceId, job }).catch(() => null)
  if (task) {
    sse.write({ type: 'task', task })
    ctx.events?.emit({ type: 'task', surfaceId, task })
  }
  await ctx.jobRunner?.announceBoardProgress?.(surfaceId).catch(() => {})
}

async function runCanvasBashTool(toolCall, deps) {
  const { profile, canvasBash, turn, executeCoreTool, guardedBridge } = deps
  if (toolCall.name === 'canvas_bash') {
    return canvasBash.run({ command: toolCall.arguments?.command, signal: turn.signal })
  }
  const land = (call, execute, options) => landChange(call, execute, deps, options)
  if (profile.scriptPower) {
    return applyScriptedBash({ toolCall, canvasBash, executeCoreTool, guardedBridge, land })
  }
  // One batch through the same approval card (counted on the batch), edit check and board read-back as Em's other edits.
  const plan = canvasBash.plan()
  const call = { ...toolCall, arguments: { shapeIds: plan.changes.map((change) => change.id) } }
  return land(call, () => executeCoreTool(call, () => canvasBash.apply({ clientBridge: guardedBridge, plan })), { picture: false })
}

async function runLocalRuntimeExtension(toolCall, deps) {
  const { vaultRoot, surfaceId, kv, state, guardedBridge, ctx } = deps
  const localResult = await dispatchLocalRuntimeTool(toolCall, {
    vaultRoot,
    surfaceId,
    kv,
    getStoreState: () => state.storeState,
    clientBridge: guardedBridge,
    jobRunner: ctx.jobRunner,
    poke: () => ctx.jobRunner?.poke(),
    now: typeof ctx.clock === 'function' ? ctx.clock() : new Date(),
    timeZone: ctx.timeZone,
    ctx,
  })
  state.whileWorking.saw(toolCall, localResult)
  return localResult
}

function attachUnlockedSkillTools(toolCall, skillResult, { profile, turnTools, offeredToolNames, chatLane }) {
  if (toolCall.name !== 'load_skill' || skillResult.error) return skillResult
  const rawUnlocked = skillToolsFor(profile, {
    companionTools: skillResult.companionTools,
    toolNames: findMarkdownSkill(skillResult.skill_id)?.toolNames,
    available: turnTools,
  })
  const unlocked = chatLane ? filterChatLaneSkillTools(rawUnlocked) : rawUnlocked
  if (!unlocked) return skillResult
  for (const schema of unlocked) {
    if (!offeredToolNames.includes(schema.function.name)) offeredToolNames.push(schema.function.name)
  }
  const { companionTools: _declared, ...rest } = skillResult
  return unlocked.length ? { ...rest, companionTools: unlocked } : rest
}

async function cancelLinkedTaskJobs({ toolCall, toolResult, linkedJobIds, ctx }) {
  if (toolCall.name !== 'manage_task' || toolCall.arguments?.action !== 'cancel') return
  if (toolResult?.status !== 'cancelled' || !linkedJobIds.length) return
  if (typeof ctx.jobRunner?.cancelJob !== 'function') return
  const now = typeof ctx.clock === 'function' ? ctx.clock() : new Date()
  for (const jobId of linkedJobIds) {
    await ctx.jobRunner.cancelJob(jobId, { now }).catch(() => {})
  }
}

async function runCoreTool(toolCall, deps) {
  const { toolCtx, executeCoreTool, kv, userId, surfaceId, ctx, state, editResults } = deps
  // The person may have skipped a step since Em last read the task.
  let linkedJobIds = []
  if (toolCall.name === 'manage_task') {
    toolCtx.activeTask = null
    if (toolCall.arguments?.action === 'cancel') {
      const task = await getActiveTask(kv, userId, surfaceId).catch(() => null)
      linkedJobIds = (task?.steps || []).map((step) => step.dependencyJobId).filter(Boolean)
    }
  }
  const toolResult = BOARD_EDITS.has(toolCall.name)
    ? await landChange(toolCall, () => executeCoreTool(toolCall), deps)
    : await state.edits.track(toolCall, () => editResults.run(toolCall, () => executeCoreTool(toolCall)))
  state.whileWorking.saw(toolCall, toolResult)
  if (toolCall.name === 'enqueue_research_report_job' && toolResult?.jobId) {
    await trackResearchJob({ jobId: toolResult.jobId, kv, userId, surfaceId, sse: state.sse, ctx })
  }
  await cancelLinkedTaskJobs({ toolCall, toolResult, linkedJobIds, ctx })
  return toolResult
}

async function runReadPageTool(toolCall, { vaultRoot, surfaceId, ctx }) {
  return runReadPage(toolCall.arguments || {}, {
    vaultRoot,
    surfaceId,
    ...(typeof ctx?.readPageFetch === 'function' ? { fetchImpl: ctx.readPageFetch } : {}),
    allowLoopback: ctx?.allowLoopback === true,
    now: () => (typeof ctx?.clock === 'function' ? ctx.clock().getTime() : Date.now()),
  })
}

async function dispatchTurnToolCall(toolCall, deps) {
  const { profile, offeredToolNames, state, editResults, vaultRoot, surfaceId, toolCtx, empowered } = deps
  const notOffered = offProfileAnswer(profile, toolCall.name, offeredToolNames)
  if (notOffered) return notOffered

  // Before anything that watches the open board: this call does not touch it.
  const otherBoard = otherBoardNamed(toolCall, surfaceId)
  if (otherBoard) {
    return changeOtherBoard(otherBoard, toolCall.arguments, { vaultRoot, ctx: deps.ctx, sse: state.sse, signal: deps.turn.signal, onAsk: deps.onAsk })
  }

  state.glance.sawToolCall(toolCall)
  empowered.sawToolCall(toolCall)
  editResults.saw(toolCall)

  if (toolCall.name === 'manage_running_work') {
    return runManageRunningWorkTool(toolCall.arguments || {}, {
      surfaceId,
      kv: deps.kv,
      userId: deps.userId,
      sse: state.sse,
    })
  }
  if (toolCall.name === 'canvas_bash' || toolCall.name === 'canvas_bash_apply') {
    return runCanvasBashTool(toolCall, deps)
  }
  if (toolCall.name === 'recall_research') {
    return recallResearch({ vaultRoot, surfaceId, query: toolCall.arguments?.query })
  }
  if (toolCall.name === 'read_page') {
    return runReadPageTool(toolCall, deps)
  }
  if (LOCAL_RUNTIME_TOOLS.has(toolCall.name)) {
    return runLocalRuntimeExtension(toolCall, deps)
  }

  // A skill tool that changes the board (an image, a document) gets the same check as any other change.
  const skillResult = BOARD_EDITS.has(toolCall.name) && hasSkillHandler(toolCall.name)
    ? await landChange(toolCall, () => executeSkillTool(toolCall, toolCtx), deps)
    : await executeSkillTool(toolCall, toolCtx)
  if (skillResult !== null) {
    state.whileWorking.saw(toolCall, skillResult)
    return attachUnlockedSkillTools(toolCall, skillResult, deps)
  }

  return runCoreTool(toolCall, deps)
}

/** Build the wrapped `onToolCall` callback passed to `runAgentLoop`. */
export function createTurnToolHandler(deps) {
  const { toolCtx, timing, trace } = deps
  return withToolLog(toolCtx, timing.wrapTool(trace.wrapTool(async function onToolCall(toolCall) {
    return dispatchTurnToolCall(toolCall, deps)
  })))
}
