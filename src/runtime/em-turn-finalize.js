import { isBlankMessage } from '../../shared/museMessage.js'
import { surfaceHref } from '../../shared/surfaceRoute.js'
import { voiceWorkRecordLabel } from '../../shared/voiceModels.js'
import { resolveConversationModel, resolveLocalLlmTarget } from './openaiCompatible.js'
import { writeEditLedger } from './board-mark.js'
import { movesThisTurn } from './last-moves.js'
import { markTaskStopped } from './muse-task.js'
import { emReasoningFor, turnOutcome } from './em-turn-llm.js'
import { landingPersistHistory, markLandingGiven } from './landing-turn.js'

const MISSING_PACKAGE_NOTICE = 'This A6.app build is missing a packaged file, so Em cannot run. Quit A6.app and any a6 serve on port 7340, then from a checkout: npm install && npm run desktop.'
export const FAILED_TURN_UNCHANGED_NOTICE = 'Em ran into an issue before finishing. The board is unchanged — try again.'
export const FAILED_TURN_LANDED_NOTICE = 'Em ran into an issue before finishing. What landed on the board is still there — you can undo it or try again.'

/** Plain, honest user-facing notice for an unexpected failed turn (no raw stack traces or internal text). */
export function failedTurnNotice(error, { landed = false } = {}) {
  const raw = String(error?.message || error || '').trim()
  if (error?.name === 'BadBaseUrlError' && raw) return raw
  if (/cannot find module/i.test(raw) || /\.asar\b/i.test(raw)) return MISSING_PACKAGE_NOTICE
  return landed ? FAILED_TURN_LANDED_NOTICE : FAILED_TURN_UNCHANGED_NOTICE
}

function buildPersistHistory({
  effectiveHistory,
  userMessage,
  startedAt,
  looked,
  turnReactions,
  foldedMessages,
  stopped,
  nod,
  content,
  turnId,
  toolTraceFields,
}) {
  const visibleReply = nod.visible(content)
  return [
    // `reacted` is for Em's eyes only; the row's own `reactions` is the record.
    ...effectiveHistory.map(({ reacted: _reacted, ...row }) => row),
    // `at`: when each message was sent, shown on hover in the chat.
    { role: 'user', content: userMessage, at: startedAt, ...(looked ? { looked } : {}), ...turnReactions.rowFields },
    // Sent mid-turn and read by Em before this reply: saved in the order sent.
    // Em's ✓ for a change that landed goes on the latest (em-turn-reactions.js).
    ...foldedMessages.map((item, index) => ({
      role: 'user',
      content: item.text,
      at: item.at,
      midTurn: true,
      ...(index === foldedMessages.length - 1 ? turnReactions.latestFields : {}),
    })),
    // What the person saw: the nod (if it was shown), then the answer.
    {
      role: 'assistant',
      content: stopped ? `${visibleReply}\n\n(Stopped.)`.trim() : visibleReply,
      at: Date.now(),
      turnId,
      ...toolTraceFields,
    },
  ]
}

function buildCompletedJournalFields({ result, outcome, modelEffort, reasoningMode, model, effortOverride, stopped, conversationPersisted }) {
  const telemetry = result.intentTelemetry
  return {
    ...outcome,
    ...(model ? { model } : {}),
    tools: result.toolsUsed || [],
    rounds: result.rounds,
    conversationPersisted: Boolean(conversationPersisted),
    jev: telemetry?.jev ? { ...telemetry.jev, modelEffort } : null,
    reasoningMode: reasoningMode || telemetry?.reasoningMode,
    ...(effortOverride ? { effortOverride } : {}),
    skills: telemetry?.skillLoads || null,
    critic: telemetry?.outcomeCritic || null,
    // Journal only: the counts are not sent to the panel or put in chat.
    corrections: result.corrections,
    ...(stopped ? { stopped: true } : {}),
  }
}

function emitCompletedTurnSse({ sse, stopped, stoppedTask, looked, turnReactions, toolsUsed, turnModelFields, conversationPersisted, landedEdit }) {
  if (stopped) sse.write({ type: 'task', task: stoppedTask })
  if (looked) sse.write({ type: 'glance', looked })
  turnReactions.emitEnd()
  sse.write({
    type: 'done',
    toolsUsed: toolsUsed || [],
    conversationPersisted: Boolean(conversationPersisted),
    landedEdit: Boolean(landedEdit),
    ...turnModelFields,
    ...(stopped ? { stopped: true } : {}),
  })
}

function emitTurnFinishedEvent({ chatLane, stopped, surfaceId, state, ctx }) {
  if (chatLane || !ctx?.events?.emit) return
  if (stopped) {
    ctx.events.emit({ type: 'turn_attention_cleared', surfaceId })
    return
  }
  ctx.events.emit({
    type: 'turn_done',
    surfaceId,
    boardTitle: state.boardTitle || '',
    href: surfaceHref(surfaceId),
    landed: Boolean(state.landedEdit),
  })
}

function buildTurnModelFields({ model, effort, effortOverride }) {
  if (!model) return {}
  return {
    model,
    ...(effort ? { effort } : {}),
    ...(effortOverride ? { effortOverride } : {}),
  }
}

/** Final model + effort metadata for the reply row, SSE done event, and journal. */
function resolveCompletedTurnModel({ state, boot, result, keys, localEnv }) {
  const model = state.turnModel?.model || boot.modelName || resolveConversationModel(keys, localEnv)
  const reasoningMode = state.turnModel?.reasoningMode || result.intentTelemetry?.reasoningMode
  const fallbackEffort = emReasoningFor(resolveLocalLlmTarget(keys, localEnv), model, reasoningMode)?.effort ?? null
  const effort = state.turnModel?.effort ?? fallbackEffort
  const effortOverride = boot.effortTag?.override || null
  return { model, reasoningMode, effort, effortOverride, turnModelFields: buildTurnModelFields({ model, effort, effortOverride }) }
}

async function persistEditLedgerAndReactions({ state, board, preflight, foldedMessages, stopped, vaultRoot, surfaceId, chatLane, ctx }) {
  if (chatLane) {
    state.edits = null
    state.landedEdit = false
    return preflight.emReactions.finish({ landed: false, latestIsFolded: false })
  }
  const ledger = state.edits.finish({ stopped })
  await writeEditLedger(vaultRoot, surfaceId, { ...ledger, moves: movesThisTurn(board.boardNow, state.storeState) }, ctx).catch(() => {})
  // Em's reactions on your message: any expressive glyph she gave, plus ✓ when a board change landed.
  const landed = !stopped && ledger.entries.some((entry) => entry.confirmed === true)
  state.landedEdit = landed
  const turnReactions = preflight.emReactions.finish({ landed, latestIsFolded: foldedMessages.length > 0 })
  state.edits = null
  return turnReactions
}

/** Keep tiny clean quick edits out of the Em sidebar while persisting research, builds, and non-landing/clarifying turns. */
export function shouldPersistVoiceWork({ voiceWork, voiceWorkKind = '', landedEdit = false, stopped = false, ok = true } = {}) {
  if (!voiceWork) return true
  if (voiceWorkKind === 'quick_edit' && landedEdit === true && !stopped && ok) return false
  return true
}

/**
 * Shape persisted rows for a voice-delegated task: drop the synthetic internal
 * user instruction row at `baseLength` and tag Em's reply with a quiet eyebrow
 * so the sidebar never shows a fake bubble "from the user".
 */
export function voicePersistHistory(rows, { voiceWork = false, voiceWorkKind = '' } = {}, baseLength = 0) {
  if (!voiceWork || !Array.isArray(rows) || !rows.length) return rows
  const next = rows.filter((row, index) => !(index === baseLength && row?.role === 'user'))
  const last = next[next.length - 1]
  if (last?.role === 'assistant') {
    next[next.length - 1] = {
      ...last,
      fromVoice: true,
      workLabel: voiceWorkRecordLabel(voiceWorkKind),
    }
  }
  return next
}

/** Persist history, edit ledger, journal row, trace, and closing SSE events after `runAgentLoop`. */
export async function finalizeCompletedTurn({
  result,
  state,
  boot,
  board,
  preflight,
  foldedMessages,
  keys,
  vaultRoot,
  startedAt,
  turnId,
  ctx,
}) {
  const { kv, surfaceStore, userId, surfaceId, threadSurfaceId, userMessage, empowered, localEnv, journal, sendTrace, chatLane } = boot
  const stopped = Boolean(result.aborted || preflight.turn.signal.aborted)
  const turnReactions = await persistEditLedgerAndReactions({
    state, board, preflight, foldedMessages, stopped, vaultRoot, surfaceId, chatLane, ctx,
  })
  const stoppedTask = stopped && !chatLane ? await markTaskStopped(kv, { userId, surfaceId }).catch(() => null) : null

  state.glance.noteImageRoundsSaved(result.glanceImageRoundsSaved)
  const looked = state.glance.historyLine()
  const turnMeta = resolveCompletedTurnModel({ state, boot, result, keys, localEnv })
  const persistHistory = buildPersistHistory({
    effectiveHistory: state.effectiveHistory,
    userMessage: boot.rawUserMessage || userMessage,
    startedAt,
    looked,
    turnReactions,
    foldedMessages,
    stopped,
    nod: preflight.nod,
    content: result.content,
    turnId,
    toolTraceFields: empowered.replyFields(result.toolResults),
  })
  const outcome = turnOutcome(result)
  const allowPersist = shouldPersistVoiceWork({
    voiceWork: boot.voiceWork,
    voiceWorkKind: boot.voiceWorkKind,
    landedEdit: state.landedEdit,
    stopped,
    ok: outcome.ok,
  })
  const landedSaved = allowPersist
    ? landingPersistHistory(persistHistory, boot.landing, state.effectiveHistory.length, result.content)
    : null
  const saved = voicePersistHistory(
    landedSaved,
    { voiceWork: boot.voiceWork, voiceWorkKind: boot.voiceWorkKind },
    state.effectiveHistory.length,
  )
  if (saved) await surfaceStore.saveConversation(userId, threadSurfaceId, saved)
  state.conversationPersisted = Boolean(saved)
  await markLandingGiven(kv, boot.landing).catch(() => {})

  const journalRow = await journal(buildCompletedJournalFields({
    result,
    outcome,
    modelEffort: turnMeta.effort,
    reasoningMode: turnMeta.reasoningMode,
    model: turnMeta.model,
    effortOverride: turnMeta.effortOverride,
    stopped,
    conversationPersisted: state.conversationPersisted,
  }))
  sendTrace(journalRow, { reply: preflight.nod.visible(result.content), ok: outcome.ok })
  emitCompletedTurnSse({
    sse: state.sse,
    stopped,
    stoppedTask,
    looked,
    turnReactions,
    toolsUsed: result.toolsUsed,
    turnModelFields: turnMeta.turnModelFields,
    conversationPersisted: state.conversationPersisted,
    landedEdit: state.landedEdit,
  })
  emitTurnFinishedEvent({ chatLane, stopped, surfaceId, state, ctx })
}

async function flushFailedEditLedger({ state, boot, vaultRoot, ctx }) {
  if (boot?.chatLane) {
    state.edits = null
    return false
  }
  let landed = Boolean(state.landedEdit)
  if (!state.edits) return landed
  const ledger = state.edits.finish({ stopped: Boolean(state.turn?.signal?.aborted) })
  landed = landed || ledger.entries.some((entry) => entry.confirmed === true)
  const moves = state.boardNow && state.storeState ? movesThisTurn(state.boardNow, state.storeState) : []
  await writeEditLedger(vaultRoot, boot.surfaceId, { ...ledger, moves }, ctx).catch(() => {})
  state.edits = null
  state.landedEdit = landed
  return landed
}

async function loadFailedBaseHistory(state, boot) {
  if (state.historyLoaded) return Array.isArray(state.effectiveHistory) ? state.effectiveHistory : []
  const stored = await boot.surfaceStore?.getConversation?.(boot.userId, boot.threadSurfaceId).catch(() => null)
  if (Array.isArray(stored)) return stored
  return Array.isArray(state.effectiveHistory) ? state.effectiveHistory : []
}

function buildFailedPersistHistory({ baseHistory, boot, state, notice, startedAt, turnId }) {
  const looked = state.glance?.historyLine?.() || null
  const foldedMessages = Array.isArray(state.foldedMessages) ? state.foldedMessages : []
  const turnReactions = state.emReactions
    ? state.emReactions.finish({ landed: false, latestIsFolded: foldedMessages.length > 0 })
    : { rowFields: {} }
  return [
    ...baseHistory.map(({ reacted: _reacted, ...row }) => row),
    { role: 'user', content: boot.userMessage, at: startedAt, ...(looked ? { looked } : {}), ...turnReactions.rowFields },
    ...foldedMessages.map((item) => ({
      role: 'user',
      content: item.text,
      at: item.at,
      midTurn: true,
    })),
    {
      role: 'assistant',
      content: notice,
      at: Date.now(),
      ...(turnId ? { turnId } : {}),
    },
  ]
}

async function persistFailedConversation({ state, boot, notice, startedAt, turnId }) {
  if (state.conversationPersisted) return true
  if (boot.voiceWork && boot.voiceWorkKind === 'quick_edit') return false
  // A landing nobody asked for: a failure is not worth a row in their chat.
  if (boot.landing?.mode === 'own') return false
  if (!boot.surfaceStore || isBlankMessage(boot.userMessage)) return false
  const baseHistory = await loadFailedBaseHistory(state, boot)
  const rawPersistHistory = buildFailedPersistHistory({ baseHistory, boot, state, notice, startedAt, turnId })
  const persistHistory = voicePersistHistory(
    rawPersistHistory,
    { voiceWork: boot.voiceWork, voiceWorkKind: boot.voiceWorkKind },
    baseHistory.length,
  )
  try {
    await boot.surfaceStore.saveConversation(boot.userId, boot.threadSurfaceId, persistHistory)
    state.conversationPersisted = true
    return true
  } catch {
    return false
  }
}

function emitFailedTurnSse({ state, notice, conversationPersisted, boot, ctx }) {
  const looked = state.glance?.historyLine?.() || null
  if (looked) state.sse.write({ type: 'glance', looked })
  state.sse.write({ type: 'error', message: notice })
  state.sse.write({ type: 'done', toolsUsed: [], conversationPersisted })
  if (!boot?.chatLane) ctx?.events?.emit({ type: 'turn_attention_cleared', surfaceId: boot?.surfaceId })
}

/** Flush any unpersisted edit ledger, persist the failed turn thread, log the error, and close the SSE turn cleanly. */
export async function finalizeFailedTurn({ error, state, boot, vaultRoot, startedAt = Date.now(), turnId = boot?.turnId || null, ctx }) {
  const landed = await flushFailedEditLedger({ state, boot, vaultRoot, ctx })
  const notice = failedTurnNotice(error, { landed })
  const conversationPersisted = await persistFailedConversation({ state, boot, notice, startedAt, turnId })
  const rawError = error?.message || String(error || 'Unknown error')
  const failedRow = await boot.journal({
    ok: false,
    error: rawError,
    conversationPersisted,
  })
  boot.sendTrace(failedRow, { ok: false, error: rawError })
  emitFailedTurnSse({ state, notice, conversationPersisted, boot, ctx })
}
