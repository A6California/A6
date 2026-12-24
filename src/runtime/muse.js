// Must stay first: shared research modules read their model env when they load.
import './local-model-defaults.js'
import { randomUUID } from 'node:crypto'
import { runAgentLoop } from '../../server/agent-v2/index.js'
import { buildMeetGreetPrompt } from '../../server/agent/shared/meetGreetPrompt.js'
import { jevEffortArm, jevWaitBudgetMs } from '../../server/agent-v2/preflight/jevShadow.js'
import { joinRoundNotes } from '../../server/agent-v2/memory/boardWhileWorking.js'
import { isBlankMessage } from '../../shared/museMessage.js'

import { loadModelKeys, emStatus } from './keys.js'
import { toolsForProfile } from './em-profiles.js'
import { filterChatLaneTools } from './em-chat-lane.js'
import { localTurnTools } from './local-turn-tools.js'
import { MAX_LARGE_JSON_BYTES, readJsonBody } from './request.js'
import { handleEmAuxRoutes } from './em-routes.js'
import {
  buildTurnLlm,
  createLocalLlm,
  LOCAL_JEV_WAIT_BUDGET_MS,
  openRouterEmReasoning,
  outcomeCriticEnabled,
  resolveLocalImageSource,
  turnOutcome,
} from './em-turn-llm.js'
import {
  assembleTurnMessages,
  createTurnRuntime,
  createTurnStream,
  initTurnBootstrap,
  prepareBoardContext,
  startTurnPreflight,
} from './em-turn-setup.js'
import { createTurnToolHandler } from './em-turn-tools.js'
import { finalizeCompletedTurn, finalizeFailedTurn } from './em-turn-finalize.js'
import { getRunningWorkSnapshot } from './muse-task.js'
import { tryHandleBareCancelTurn } from './background-cancel.js'
import { holdLandingContent } from './landing-turn.js'

export {
  LOCAL_JEV_WAIT_BUDGET_MS,
  openRouterEmReasoning,
  outcomeCriticEnabled,
  resolveLocalImageSource,
  turnOutcome,
}

function hasNonEmptyHistory(rows) {
  if (!Array.isArray(rows)) return false
  return rows.some((row) => row
    && row.meetGreet !== true
    && (row.role === 'user' || row.role === 'assistant')
    && typeof row.content === 'string'
    && row.content.trim().length > 0)
}

async function hasExistingThreadConversation({ body, surfaceStore, userId, threadSurfaceId }) {
  if (hasNonEmptyHistory(body.chatHistory)) return true
  if (!surfaceStore?.getConversation) return false
  const stored = await surfaceStore.getConversation(userId, threadSurfaceId).catch(() => [])
  return hasNonEmptyHistory(stored)
}

async function runMeetGreetTurn({ body, keys, sse, env, ctx, surfaceStore, userId, threadSurfaceId }) {
  if (await hasExistingThreadConversation({ body, surfaceStore, userId, threadSurfaceId })) {
    sse.write({ type: 'done', toolsUsed: [], conversationPersisted: false, meetGreet: true, skipped: 'existing-conversation' })
    sse.end()
    return true
  }
  const config = buildMeetGreetPrompt(body.profile || body.userProfile || null)
  const llm = typeof ctx?.llm === 'function'
    ? ctx.llm
    : await createLocalLlm(keys, sse, env, ctx?.promptCache)
  const result = await llm({ messages: config.messages, tools: [] })
  if (result.content && !result.streamed) sse.write({ type: 'content', content: result.content })
  sse.write({ type: 'done', toolsUsed: [], conversationPersisted: false, meetGreet: true })
  sse.end()
  return true
}

function voiceTurnConflict(boot) {
  if (boot.chatLane) return false
  const activeTurn = getRunningWorkSnapshot(boot.surfaceId)
  return Boolean(activeTurn && (boot.voiceWork || activeTurn.voiceWork))
}

function sendEarlyError(sse, message) {
  sse.write({ type: 'error', message })
  sse.write({ type: 'done', toolsUsed: [], conversationPersisted: false })
  sse.end()
  return true
}

function makeRoundStartHandler({ state, runtime, preflight }) {
  if (state.chatLane) {
    return async ({ round }) => (round > 1 ? preflight.nod.note() : null)
  }
  const editLanded = () => Boolean(state.edits?.finish().entries.some((entry) => entry.confirmed === true))
  return async ({ round }) => {
    const notes = round > 1
      ? joinRoundNotes(await runtime.taskSkipNote(), state.whileWorking.note(), preflight.nod.note(), await runtime.checkin.offerNote(editLanded()))
      : await runtime.checkin.answerNote()
    const folded = runtime.readTurnMessages()
    const note = joinRoundNotes(notes, folded)
    // The person's own new message: Em's words beside her next tool call answer it in chat.
    return folded ? { note, answer: true } : note
  }
}

async function executeEmTurn({ req, res, body, keys, boot, rawSse, startedAt, turnId, vaultRoot, ctx, state }) {
  const { empowered, localEnv, profile, capabilityAccess, userMessage, userId, canGlance } = boot
  const preflight = startTurnPreflight({ req, res, body, keys, boot, rawSse, startedAt, vaultRoot, ctx, state })
  const ownLanding = boot.landing?.mode === 'own'
  // Em's word on a landing is held until it ends, so a quiet one never shows (landing-turn.js).
  if (ownLanding) state.sse = holdLandingContent(state.sse)
  const jevBudgetMs = empowered.jevWaitMs(() => jevWaitBudgetMs(localEnv, { defaultMs: LOCAL_JEV_WAIT_BUDGET_MS }))
  const board = await prepareBoardContext({ body, boot, vaultRoot, ctx, state })
  const promptCtx = await assembleTurnMessages({ body, boot, board, preflight, jevBudgetMs, vaultRoot, ctx, state })

  // Everything this turn could offer; the profile cuts it down, and a loaded skill can name tools from it.
  const turnTools = localTurnTools({ capabilityAccess })
  const profileTools = toolsForProfile(profile, turnTools)
  // A landing note is talk, not a board change: the read-only chat-lane tools.
  const tools = boot.chatLane || ownLanding ? filterChatLaneTools(profileTools) : profileTools
  const offeredToolNames = tools.map((tool) => tool.function.name)
  state.toolsOffered = offeredToolNames

  const llm = await buildTurnLlm({
    keys,
    sse: state.sse,
    env: localEnv,
    ctx,
    timing: boot.timing,
    trace: boot.trace,
    modelName: boot.modelName,
    effortOverride: boot.effortTag?.override || null,
    onRoundTarget: (info) => { state.turnModel = info },
  })
  if (boot.effortTag?.override === 'high' && boot.modelName) {
    state.sse.write({ type: 'thinking', text: `Thinking deeply with ${boot.modelName}`, transient: true })
  }
  const runtime = await createTurnRuntime({ body, keys, boot, promptCtx, preflight, vaultRoot, ctx, state })
  const onToolCall = createTurnToolHandler({
    profile,
    chatLane: boot.chatLane,
    offeredToolNames,
    turnTools,
    state,
    editResults: runtime.editResults,
    canvasBash: runtime.canvasBash,
    executeCoreTool: runtime.executeCoreTool,
    onAsk: runtime.onAsk,
    guardedBridge: runtime.guardedBridge,
    toolCtx: runtime.toolCtx,
    timing: boot.timing,
    trace: boot.trace,
    turn: preflight.turn,
    kv: boot.kv,
    userId,
    surfaceId: boot.surfaceId,
    empowered,
    canGlance,
    vaultRoot,
    ctx,
  })

  const result = await runAgentLoop({
    messages: promptCtx.messages,
    tools,
    llm,
    latestUserMessage: userMessage,
    sseWriter: state.sse,
    userId,
    openRouterApiKey: keys.openrouter,
    jevShadow: preflight.jevShadow,
    jevArm: empowered.jevArm(() => jevEffortArm(localEnv)),
    thinHarness: empowered.on,
    jevWaitBudgetMs: jevBudgetMs,
    sceneContext: promptCtx.assembled.sceneContext,
    maxRounds: 20,
    effortOverride: boot.effortTag?.override || null,
    signal: preflight.turn.signal,
    onRoundStart: makeRoundStartHandler({ state, runtime, preflight }),
    nod: preflight.nod,
    boardIndex: board.boardNow,
    outcomeCritic: empowered.critic(runtime.outcomeCriticFn),
    ...runtime.skillRouting,
    onToolCall: onToolCall,
  })

  await finalizeCompletedTurn({
    result,
    state,
    boot,
    board,
    preflight,
    foldedMessages: runtime.foldedMessages,
    keys,
    vaultRoot,
    startedAt,
    turnId,
    ctx,
  })
}

async function handleEmTurn(req, res, vaultRoot, ctx) {
  const body = await readJsonBody(req, { maxBytes: MAX_LARGE_JSON_BYTES })
  const keys = await loadModelKeys(vaultRoot, ctx)
  const startedAt = Date.now()
  // One id per turn: on the journal row, the trace and Em's saved reply, so a 👎 on the reply finds its turn.
  const turnId = randomUUID()
  const { rawSse, quiet, state } = createTurnStream(res, startedAt)

  if (emStatus(keys) === 'needs-key') {
    return sendEarlyError(state.sse, 'Add a model key to think with Em')
  }

  const boot = await initTurnBootstrap({ body, keys, vaultRoot, ctx, startedAt, turnId, quiet, state })
  boot.turnId = turnId
  try {
    if (body.meetGreet === true) {
      return await runMeetGreetTurn({
        body,
        keys,
        sse: state.sse,
        env: boot.localEnv,
        ctx,
        surfaceStore: boot.surfaceStore,
        userId: boot.userId,
        threadSurfaceId: boot.threadSurfaceId,
      })
    }
    // A landing that is off, already given, or not for this job: nothing to say.
    if (boot.landing?.skip && boot.landing.mode === 'own') {
      state.sse.write({ type: 'done', toolsUsed: [], conversationPersisted: false, landing: true, landingQuiet: true })
      state.sse.end()
      return true
    }
    // Blank: no model call, no journal row, no saved history.
    if (isBlankMessage(boot.userMessage)) {
      return sendEarlyError(state.sse, 'No message provided')
    }
    if (voiceTurnConflict(boot)) {
      return sendEarlyError(state.sse, 'Em is already working on this board — wait a moment or stop that work first.')
    }
    const cancelled = await tryHandleBareCancelTurn({ body, boot, state, startedAt, turnId, ctx })
    if (!cancelled) {
      await executeEmTurn({ req, res, body, keys, boot, rawSse, startedAt, turnId, vaultRoot, ctx, state })
    }
  } catch (error) {
    await finalizeFailedTurn({ error, state, boot, vaultRoot, startedAt, turnId, ctx })
  }
  state.nod?.stop()
  state.turn?.end()
  state.whileWorking?.close()
  state.sse.end()
  return true
}

export async function handleEm(req, res, vaultRoot, ctx) {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (await handleEmAuxRoutes(req, res, url, vaultRoot, ctx)) return true
  if (req.method !== 'POST' || url.pathname !== '/api/muse/v2') return false
  return handleEmTurn(req, res, vaultRoot, ctx)
}
