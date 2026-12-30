import { createLivingWork, createSurfaceStore, createTaskRegistry, executeToolCall } from '../../server/agent-v2/index.js'
import { criticRequestText, critiqueOutcome, shouldCritique } from '../../server/agent-v2/critic/outcomeCritic.js'
import { jevAllowsElsewhere, startJevShadow, waitForJevWithinBudget } from '../../server/agent-v2/preflight/jevShadow.js'
import { createNod, nodAfterMs, nodEnabled, nodQuietMs } from '../../server/agent-v2/nod.js'
import { composeNodLine } from '../../server/agent-v2/nodLine.js'
import { createEditResultTracker } from '../../server/agent-v2/scene/editResult.js'
import { recallCaptureStories, storyFollowUpNote } from '../../server/agent-v2/captureStories.js'
import { applyBoardNoteToUserMessage, describeBoardSinceLastReply } from '../../server/agent-v2/memory/boardSinceLastReply.js'
import { createEditLedger, describeEditsNotLanded, joinBoardNote } from '../../server/agent-v2/memory/editsLanded.js'
import { historyForModel, userContentWithGlance } from '../../server/agent-v2/memory/boardGlance.js'
import { currentTaskStepIndex, formatActiveTaskForPrompt, getActiveTask } from '../../server/agent-v2/tasks/activeTaskStore.js'
import { EMPOWERED_GLANCE_CAP } from '../../server/agent-v2/tools/glance.js'
import { emPromptStamp } from '../../server/agent-v2/prompt/emPrompt.js'
import { buildBoardIndex } from '../../shared/boardIndex.js'

import { setBoardAway } from './action-registry.js'
import { createClientBridge } from './client-bridge.js'
import { applySelectionToUserMessage, buildLocalSystemPrompt, systemMessagesFor } from './localPrompt.js'
import { applyLocalNowToUserMessage, describeLocalNow, machineTimeZone } from './local-now.js'
import { resolveDecisionTarget, resolveDeepModel, resolveVisionModel } from './openaiCompatible.js'
import { parseEffortTag } from './effort-tag.js'
import { createChatGptDecider } from './byok/chatgpt-decisions.js'
import { createVaultKv } from './vault-kv.js'
import { createEmTurnReactions } from './em-turn-reactions.js'
import { feedbackCheckinEnabled, leadUserMessageWith, startFeedbackCheckin } from './feedback-checkin.js'
import { appDataPaths } from '../lib/paths.js'
import { createTurnTiming } from './turn-timing.js'
import { buildStoreState } from './store-state.js'
import { createCanvasBashSession } from './canvas-bash.js'
import { readBoardTitle } from './board-title.js'
import { applyResearchLineToUserMessage, researchHooks, researchRecordTurnLine } from './research-recall.js'
import { sourcesReadTurnLine } from '../vault/source-cache.js'
import { formatNotesPrompt, notesChangeTool } from './notes-prompt.js'
import { recordEmTurn } from './turn-journal.js'
import { buildLocalMemoryPrompt } from './local-memory.js'
import { localCapabilityAccess, localSkillRouting } from './local-skills.js'
import { capturePagesEnabled } from './capture-pages.js'
import { appendCaptureTelemetry, captureTelemetryEnabled } from './capture-telemetry.js'
import { disabledBuiltinsForVault, MAX_USER_SKILLS, userSkillsForTurn } from './saved-skills.js'
import { readBoardMark, readEditLedger } from './board-mark.js'
import { describeLastMoves } from './last-moves.js'
import { watchBoardWhileWorking } from './board-live.js'
import { createLocalGlance, glanceAvailable, glanceBoardReader } from './glance.js'
import { empoweredTurn } from './empowered-turn.js'
import { beginTurn, createTaskSkipWatcher, getRunningWorkSnapshot, turnMessagesNote } from './muse-task.js'
import { formatRunningWorkPrompt } from './em-chat-lane.js'
import { withBulkApproval } from './bulk-approval.js'
import { approvalRuleFor, readBoardAsk } from './board-ask-setting.js'
import { profileOffers, resolveEmProfile } from './em-profiles.js'
import { createEmTrace, traceSettings } from './em-trace.js'
import { noteTraceResult, readBetaTester } from './beta-tester.js'
import { betaOrigin } from '../sync/cloud-auth.js'
import { editionsEnabledForVault } from './experimental-settings.js'
import { applyCommentToUserMessage, commentTurn, describeCommentTurn } from './comment-turn.js'
import { createQuietMeter } from './turn-quiet.js'
import { applyElsewhereToUserMessage, describeElsewhere } from './elsewhere.js'
import { createSseWriter, outcomeCriticEnabled, resolveLocalImageSource, resolveTurnModelName } from './em-turn-llm.js'
import { surfaceHref } from '../../shared/surfaceRoute.js'
import { resolveLandingTurn } from './landing-turn.js'

// Whether OpenAI's Decisions route refused the ChatGPT sign-in: asked once per run (chatgpt-decisions.js).
const chatGptDecisions = { decisionsRefused: false }

/** Update lightweight Work-Lane progress so a concurrent Chat Lane knows what is running. */
function observeWorkLaneEvent(state, event) {
  if (state.chatLane || !state.turn?.updateActivity) return
  if (event.type === 'thinking' && event.text) state.turn.updateActivity({ latestTrace: event.text })
  else if (event.type === 'action_request') state.turn.updateActivity({ latestTrace: event.actionType || event.action || '' })
  else if (event.type === 'approval_request') state.turn.updateActivity({ approvalPending: true })
  else if (event.type === 'approval_settled') state.turn.updateActivity({ approvalPending: false })
}

/** Local AbortController lifecycle for a concurrent Chat-Lane turn (never touches Work-Lane registry). */
function beginChatLaneTurn() {
  const controller = new AbortController()
  return {
    signal: controller.signal,
    abort: () => controller.abort(),
    takeMessages: () => [],
    updateActivity: () => {},
    end: () => {},
  }
}

/** The window is gone: no board-away hold can end, so release it and stop the turn. */
function endTurnOnHangUp(turn, surfaceId, chatLane) {
  if (!chatLane) setBoardAway(surfaceId, false)
  turn.abort()
}

function nowDate(ctx) {
  return typeof ctx.clock === 'function' ? ctx.clock() : new Date()
}

function nowMs(ctx) {
  return typeof ctx.clock === 'function' ? ctx.clock().getTime() : Date.now()
}

function shapeCountFor(state) {
  return state.assembled?.scene?.shapeCount ?? Object.keys(state.storeState?.shapes || {}).length
}

/** Build the journal row payload from live turn state. */
function buildJournalPayload(meta, state, partial) {
  return {
    turnId: meta.turnId,
    traceId: meta.trace.traceId || null,
    toolsOffered: state.toolsOffered,
    surfaceId: meta.surfaceId,
    userId: meta.userId,
    ms: Date.now() - meta.startedAt,
    timing: meta.timing.summary(),
    profile: meta.profile.id,
    prompt: meta.promptStamp,
    approvals: state.approvalsAsked,
    nod: state.nod?.summary() || null,
    firstProgressMs: state.firstProgressMs,
    firstContentMs: state.firstContentMs,
    ...meta.quiet.summary(),
    userMessage: meta.userMessage,
    recoveredHistory: state.recoveredHistory,
    shapeCount: shapeCountFor(state),
    historyCount: (state.effectiveHistory.length || 0) + 1,
    memory: state.memory,
    boardNote: state.boardNoteCounts,
    editsLanded: state.editsNoteCounts,
    boardWhileWorking: state.whileWorking?.counts() || null,
    glance: state.glance?.counts() || null,
    threadSurfaceId: meta.threadSurfaceId,
    comment: state.pinNote.counts,
    elsewhere: state.elsewhere,
    ...partial,
  }
}

/** Create the initial SSE writer, quiet meter, and mutable turn state bag. */
export function createTurnStream(res, startedAt) {
  const quiet = createQuietMeter({ startedAt })
  const state = {
    toolsOffered: [],
    firstContentMs: null,
    firstProgressMs: null,
    sse: null,
    nod: null,
    pinNote: describeCommentTurn(null),
    recoveredHistory: false,
    storeState: null,
    assembled: null,
    effectiveHistory: [],
    historyLoaded: false,
    boardNow: null,
    emReactions: null,
    foldedMessages: [],
    conversationPersisted: false,
    landedEdit: false,
    memory: null,
    boardNoteCounts: null,
    editsNoteCounts: null,
    edits: null,
    whileWorking: null,
    glance: null,
    elsewhere: null,
    turn: null,
    approvalsAsked: 0,
    clientBridge: null,
    boardTitle: '',
    surfaceId: null,
    events: null,
    chatLane: false,
  }
  const rawSse = createSseWriter(res, (event) => {
    if (event.type === 'thinking' && state.firstProgressMs == null) state.firstProgressMs = Date.now() - startedAt
    if (event.type === 'content' && state.firstContentMs == null) state.firstContentMs = Date.now() - startedAt
    if (event.type === 'approval_settled' && state.surfaceId && !state.chatLane) {
      state.events?.emit({ type: 'turn_attention_cleared', reason: 'approval', surfaceId: state.surfaceId })
    }
    observeWorkLaneEvent(state, event)
    quiet.observe(event)
  })
  state.sse = rawSse
  return { rawSse, quiet, state }
}

function clipVoiceContextText(text, maxChars) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  return clean.length > maxChars ? `${clean.slice(0, maxChars - 1)}…` : clean
}

function normalizeVoiceContext(raw) {
  return raw && typeof raw === 'object' ? raw : null
}

function formatVoiceTurnLine(turn) {
  if (!turn || (turn.role !== 'user' && turn.role !== 'assistant') || typeof turn.text !== 'string' || !turn.text.trim()) return ''
  return `${turn.role === 'user' ? 'User' : 'Em'}: ${clipVoiceContextText(turn.text, 320)}`
}

function formatVoiceWorkLine(item) {
  if (!item || typeof item.reply !== 'string' || !item.reply.trim()) return ''
  const landed = item.landedEdit === true ? 'landed on board' : item.landedEdit === false ? 'text only, no board changes' : 'finished'
  return `- [${item.kind || 'build'}, ${landed}] "${clipVoiceContextText(item.instruction, 140)}": ${clipVoiceContextText(item.reply, 800)}`
}

function formatVoiceContextBlock(voiceContext) {
  if (!voiceContext || typeof voiceContext !== 'object') return ''
  const turnLines = (Array.isArray(voiceContext.turns) ? voiceContext.turns.slice(-10) : []).map(formatVoiceTurnLine).filter(Boolean)
  const workLines = (Array.isArray(voiceContext.workOutputs) ? voiceContext.workOutputs.slice(-2) : []).map(formatVoiceWorkLine).filter(Boolean)
  if (!turnLines.length && !workLines.length) return ''
  const parts = ['### Recent live voice context (ephemeral — not written to sidebar)']
  if (turnLines.length) parts.push(...turnLines)
  if (workLines.length) parts.push('Prior voice-worker results this call:', ...workLines)
  return parts.join('\n')
}

/** Headless voice-worker contract injected only when `boot.voiceWork` is true. */
export function buildVoiceWorkSystemMessage(voiceWorkKind = '', voiceContext = null) {
  const lines = [
    'Voice mode worker context: you are running as Em’s canvas and research worker during a live voice call. Fast spoken back-and-forth stays ephemeral, while substantive research and build tasks are recorded cleanly in the board’s Em sidebar thread, and the person is primarily looking at the board.',
    '- Skip round-1 planning preambles (do not write "I’ll look for…" before calling tools); call tools right away.',
    '- Keep your final reply concise, human-readable, and self-contained for the board’s sidebar thread record.',
    '- Place research, reading lists, and substantive synthesis directly on the board (prefer `load_skill("research-report")` then `search_and_create_document` for cited web research so it completes in one focused pass and lands on the canvas, unless the person asked for a spoken-only quick fact or small note).',
    '- If you make no board change (for example, a clarifying question or a spoken-only lookup), put the concrete facts, exact names, key takeaways, and URLs directly in your final reply so Voice Em can relay them accurately.',
  ]
  if (voiceWorkKind === 'research') {
    lines.push('- This task is research: prefer placing one cited document on the board rather than writing an unplaced essay.')
  }
  const contextBlock = formatVoiceContextBlock(voiceContext)
  if (contextBlock) lines.push('', contextBlock)
  return { role: 'system', content: lines.join('\n') }
}

/** Bootstrap vault services, profile, capabilities, trace, and journal helpers for a turn. */
function landingInputMessage(landing, fallback) {
  // A landing with no message from the person: Em reads the landing note as her input (landing-turn.js).
  return landing?.mode === 'own' && landing.note ? landing.note : fallback
}

export async function initTurnBootstrap({ body, keys, vaultRoot, ctx, startedAt, turnId, quiet, state }) {
  const localEnv = ctx.env || process.env
  const userId = body.userId || 'local'
  const surfaceId = body.surfaceId || body.canvasId || 'home'
  const chatLane = body.lane === 'chat' && Boolean(getRunningWorkSnapshot(surfaceId))
  state.surfaceId = surfaceId
  state.events = ctx.events || null
  state.chatLane = chatLane
  const pinTurn = commentTurn(body, surfaceId)
  const threadSurfaceId = pinTurn?.threadSurfaceId || surfaceId
  const rawMessage = body.userMessage || body.message || ''
  const rawUserMessage = typeof rawMessage === 'string' ? rawMessage.trim() : rawMessage
  const effortTag = parseEffortTag(rawUserMessage)

  const kv = createVaultKv(vaultRoot, ctx)
  const surfaceStore = createSurfaceStore(kv)
  const livingWork = createLivingWork({ surfaceStore })
  // The landing lookup runs alongside the other setup reads, so it never delays Em's first word.
  const [landing, canGlance, capturePages, editions, disabledSkills, betaTester] = await Promise.all([
    resolveLandingTurn({ body, kv, userId, surfaceId, env: localEnv, now: nowDate(ctx) }).catch(() => null),
    glanceAvailable(keys, localEnv, { fetchImpl: ctx.modelCapabilitiesFetch }),
    capturePagesEnabled(vaultRoot, ctx),
    editionsEnabledForVault(vaultRoot, ctx),
    disabledBuiltinsForVault(vaultRoot),
    readBetaTester(vaultRoot, ctx),
  ])
  const userMessage = landingInputMessage(landing, effortTag.cleanedText)
  const capabilityAccess = localCapabilityAccess({
    userId,
    boardGlance: canGlance,
    capturePages,
    editions,
    disabledSkills,
  })
  const profile = resolveEmProfile({ requested: body.emProfile, env: localEnv })
  const promptStamp = emPromptStamp(profile.id)
  const empowered = empoweredTurn(profile, { glanceCap: EMPOWERED_GLANCE_CAP })
  const modelName = effortTag.override === 'high'
    ? resolveDeepModel(keys, localEnv)
    : resolveTurnModelName(keys, localEnv)
  const timing = createTurnTiming({ model: modelName })

  const trace = createEmTrace({
    settings: traceSettings(keys, {
      betaTester: betaTester.enabled,
      a6Origin: betaOrigin(localEnv),
      installId: betaTester.installId,
      dir: localEnv.A6_TRACE_DIR,
      keepDir: appDataPaths(vaultRoot, localEnv).traces,
    }),
    ...(ctx.traceFetch ? { fetchImpl: ctx.traceFetch } : {}),
    tags: [profile.id],
  })

  // Sent after the reply, never awaited by the person: a trace that fails to send changes nothing for them.
  const sendTrace = (row, extra) => {
    if (!trace.enabled) return
    const sending = trace.finish({
      userMessage,
      surfaceId,
      metadata: { ...(row || {}), model: modelName, userPreview: undefined },
      ...extra,
    }).catch(() => null)
    sending.then((sent) => noteTraceResult(vaultRoot, sent, ctx)).then(() => ctx.onTraceSent?.()).catch(() => {})
  }

  const meta = { turnId, trace, surfaceId, userId, startedAt, timing, profile, promptStamp, quiet, userMessage, threadSurfaceId }
  const journal = (partial) => recordEmTurn(vaultRoot, buildJournalPayload(meta, state, partial), ctx)

  return {
    localEnv, userId, surfaceId, chatLane, voiceWork: body.voiceWork === true, voiceWorkKind: typeof body.voiceWorkKind === 'string' ? body.voiceWorkKind.trim() : '', voiceContext: normalizeVoiceContext(body.voiceContext), pinTurn, threadSurfaceId, rawUserMessage, userMessage, effortTag,
    kv, surfaceStore, livingWork, canGlance, capturePages, capabilityAccess,
    profile, promptStamp, empowered, modelName, timing, trace, sendTrace, journal, landing,
  }
}

/** Begin the turn lifecycle, nod writer, Jev shadow preflight, and elsewhere read. */
export function startTurnPreflight({ req: _req, res, body, keys, boot, rawSse, startedAt, vaultRoot, ctx, state }) {
  const { surfaceId, userMessage, localEnv, chatLane, voiceWork } = boot
  const turn = chatLane ? beginChatLaneTurn() : beginTurn(surfaceId, { startedAt, userMessage, voiceWork })
  state.turn = turn
  // The client hung up before the reply finished: treat it as Stop.
  // A board-away hold ends too, so actions waiting on the gone window time out.
  res.on('close', () => { if (!res.writableEnded) endTurnOnHangUp(turn, surfaceId, chatLane) })

  const selectedShapes = Array.isArray(body.canvasContext?.selectedShapes) ? body.canvasContext.selectedShapes : []
  const selectedIds = Array.isArray(body.canvasContext?.selectedIds) ? body.canvasContext.selectedIds : []

  const nod = createNod({
    out: rawSse,
    enabled: nodEnabled(localEnv) && boot.landing?.mode !== 'own',
    signal: turn.signal,
    startedAt,
    afterMs: nodAfterMs(localEnv),
    quietMs: nodQuietMs(localEnv),
    composeLine: keys.helper && (typeof ctx.llm !== 'function' || ctx.nodFetch)
      ? ({ activity, signal }) => composeNodLine({
        text: userMessage,
        history: state.effectiveHistory,
        activity,
        apiKey: keys.helper,
        fetchImpl: ctx.nodFetch,
        signal,
      }) : null,
  })
  state.nod = nod
  state.sse = nod.writer
  const emReactions = createEmTurnReactions({ sse: state.sse })
  state.emReactions = emReactions

  const decisionTarget = resolveDecisionTarget(keys)
  const jevShadow = startJevShadow({
    text: userMessage,
    selectionCount: Math.max(selectedShapes.length, selectedIds.length),
    selectionTypes: [...new Set(selectedShapes.map((shape) => shape?.type).filter(Boolean))],
    apiKey: decisionTarget.apiKey,
    ...(decisionTarget.kind === 'chatgpt' ? { classify: createChatGptDecider(decisionTarget, chatGptDecisions) } : {}),
    fetchImpl: ctx.jevFetch,
    env: localEnv,
  })

  const elsewhereRead = describeElsewhere({
    vaultRoot,
    surfaceId,
    message: userMessage,
    now: nowDate(ctx),
  }).catch(() => ({ text: '', counts: { boards: 0, items: 0 } }))

  return { turn, selectedShapes, nod, emReactions, jevShadow, elsewhereRead }
}

/** Snapshot the board, diff against the last mark/edit ledger, and wire live watchers. */
export async function prepareBoardContext({ body, boot, vaultRoot, ctx, state }) {
  const { surfaceId, pinTurn, canGlance, empowered } = boot
  const storeState = buildStoreState(body.canvasContext)
  state.storeState = storeState
  const boardNow = buildBoardIndex(storeState)
  state.boardNow = boardNow
  const [boardMark, lastEdits] = await Promise.all([
    readBoardMark(vaultRoot, surfaceId, ctx),
    readEditLedger(vaultRoot, surfaceId, ctx),
  ])
  const boardSince = describeBoardSinceLastReply(boardMark, boardNow, { viewport: body.canvasContext?.viewport })
  state.boardNoteCounts = boardSince.counts ? { given: Boolean(boardSince.text), ...boardSince.counts } : null

  // Em's own edits from its last reply that are not on the board. The mark
  // counts only if the client wrote it after that reply ended.
  const editsNote = describeEditsNotLanded(lastEdits, {
    mark: boardMark?.at && lastEdits?.at && boardMark.at >= lastEdits.at ? boardMark : null,
    current: boardNow,
  })
  state.editsNoteCounts = editsNote.counts ? { given: editsNote.lines.length > 0, ...editsNote.counts } : null
  state.edits = createEditLedger({ index: boardNow })
  state.whileWorking = boot.chatLane
    ? { note: () => null, saw: () => {}, counts: () => null, close: () => {} }
    : watchBoardWhileWorking({ surfaceId, key: body.boardLiveKey, start: boardNow })
  state.pinNote = describeCommentTurn(pinTurn, boardNow, storeState)

  const glanceRefresh = glanceBoardReader({
    readBoard: (params) => state.clientBridge.readBoard(params),
    readBoardSnapshot: (params) => state.clientBridge.readBoardSnapshot(params),
    getStoreState: () => state.storeState,
    buildIndex: buildBoardIndex,
  })
  state.glance = createLocalGlance({
    sse: state.sse,
    enabled: canGlance,
    previous: boardMark,
    current: boardNow,
    viewport: body.canvasContext?.viewport,
    focus: state.pinNote.focus,
    surfaceId,
    refresh: glanceRefresh,
    toolCap: empowered.glanceToolCap,
    ctx,
  })

  return { storeState, boardNow, boardSince, lastEdits, editsNote }
}

async function loadEffectiveHistory({ body, boot, state }) {
  const { empowered, surfaceStore, userId, threadSurfaceId } = boot
  const history = Array.isArray(body.chatHistory) ? body.chatHistory : []
  state.effectiveHistory = await empowered.history(history, () => surfaceStore.getConversation(userId, threadSurfaceId))
  state.historyLoaded = true
  if (history.length) return
  const recovered = await surfaceStore.getConversation(userId, threadSurfaceId).catch(() => [])
  if (!recovered?.length) return
  state.effectiveHistory = recovered
  state.recoveredHistory = true
}

async function resolveElsewhereText({ elsewhereRead, jevShadow, jevBudgetMs, state }) {
  const elsewhereNote = await elsewhereRead
  if (!elsewhereNote.text) return ''
  await waitForJevWithinBudget(jevShadow, jevBudgetMs)
  const gate = jevAllowsElsewhere(jevShadow.peek())
  state.elsewhere = { given: gate.share, reason: gate.reason, ...elsewhereNote.counts }
  return gate.share ? elsewhereNote.text : ''
}

/** Load memory, skills, history, and build the model's message list. */
export async function assembleTurnMessages({ body, boot, board, preflight, jevBudgetMs, vaultRoot, ctx, state }) {
  const { surfaceStore, kv, userId, surfaceId, userMessage, capabilityAccess, profile, empowered } = boot
  const autoGlancePromise = Promise.resolve().then(() => state.glance.auto())
  autoGlancePromise.catch(() => {})

  const [, memoryPrompt, activeTask, userSkills, boardTitle, searchLine, sourcesLine, elsewhereText] = await Promise.all([
    loadEffectiveHistory({ body, boot, state }),
    buildLocalMemoryPrompt({
      vaultRoot,
      surfaceStore,
      userId,
      surfaceId,
      now: nowDate(ctx),
      ctx,
      ...(ctx.timeZone ? { timeZone: ctx.timeZone } : {}),
    }),
    getActiveTask(kv, userId, surfaceId).catch(() => null),
    userSkillsForTurn(vaultRoot, body.customSkills),
    readBoardTitle(vaultRoot, surfaceId, ctx),
    researchRecordTurnLine(vaultRoot, surfaceId),
    sourcesReadTurnLine(vaultRoot, surfaceId),
    resolveElsewhereText({
      elsewhereRead: preflight.elsewhereRead,
      jevShadow: preflight.jevShadow,
      jevBudgetMs,
      state,
    }),
  ])
  state.memory = memoryPrompt.stats

  const runningWorkPrompt = boot.chatLane ? formatRunningWorkPrompt(getRunningWorkSnapshot(surfaceId), activeTask) : ''
  const assembled = buildLocalSystemPrompt({
    boardTitle,
    memoryPrompt: memoryPrompt.text,
    activeTaskPrompt: formatActiveTaskForPrompt(activeTask),
    runningWorkPrompt,
    storeState: board.storeState,
    capabilityAccess,
    customSkills: userSkills,
    viewport: body.canvasContext?.viewport || null,
    notesPrompt: formatNotesPrompt(board.storeState, body.notes, { changeTool: notesChangeTool(profile.tools) }),
    emProfile: profile.id,
    offers: profileOffers(profile),
    skillTools: Boolean(profile.skillTools),
  })
  state.assembled = assembled

  const storyNote = storyFollowUpNote(userMessage, recallCaptureStories(surfaceId))
  const researchLine = [searchLine, sourcesLine].filter(Boolean).join('\n')
  const foldNote = boot.landing?.mode === 'fold' ? boot.landing.note : ''
  const baseUserText = [userMessage, storyNote, foldNote].filter(Boolean).join('\n\n')
  const boardNote = joinBoardNote(board.boardSince.text, [...board.editsNote.lines, ...describeLastMoves(board.lastEdits)])
  const localNow = describeLocalNow(nowDate(ctx), ctx.timeZone || machineTimeZone())
  const contextualUserMessage = applyLocalNowToUserMessage(
    applyResearchLineToUserMessage(
      applyBoardNoteToUserMessage(
        applyElsewhereToUserMessage(
          applySelectionToUserMessage(baseUserText, assembled.scene),
          elsewhereText,
        ),
        boardNote,
      ),
      researchLine,
    ),
    localNow,
  )
  const autoGlance = await autoGlancePromise
  const messages = [
    ...systemMessagesFor(assembled),
    ...(boot.voiceWork ? [buildVoiceWorkSystemMessage(boot.voiceWorkKind, boot.voiceContext)] : []),
    ...historyForModel(state.effectiveHistory, { includeToolTrace: empowered.on }),
    { role: 'user', content: userContentWithGlance(applyCommentToUserMessage(contextualUserMessage, state.pinNote.line), autoGlance) },
  ]
  return { activeTask, userSkills, boardTitle, assembled, messages }
}

function buildToolContext({ body, keys, boot, promptCtx, clientBridge, emReactions, vaultRoot, ctx, state }) {
  const { surfaceStore, livingWork, userId, surfaceId, threadSurfaceId, capabilityAccess, capturePages, userMessage, promptStamp, profile, modelName, trace, kv, localEnv } = boot
  const toolCtx = {
    clientBridge,
    surfaceStore,
    livingWork,
    userId,
    userEmail: 'local',
    surfaceId,
    threadSurfaceId,
    capabilityAccess,
    customSkills: promptCtx.userSkills,
    userSkills: promptCtx.userSkills,
    maxCustomSkills: MAX_USER_SKILLS,
    openRouterApiKey: keys.helper,
    visionModel: resolveVisionModel(keys, localEnv),
    ...(ctx.visionFetch ? { visionFetch: ctx.visionFetch } : {}),
    getStoreState: () => state.storeState,
    glanceTurn: state.glance,
    glanceReadsImages: true,
    capturePages,
    latestUserMessage: userMessage,
    ...(typeof ctx.capture === 'function' ? { capture: ctx.capture } : {}),
    ...(typeof ctx.search === 'function' ? { search: ctx.search } : {}),
    ...(ctx.huntLimits ? { huntLimits: ctx.huntLimits } : {}),
    ...(ctx.allowLoopback === true ? { allowLoopback: true } : {}),
    sseWriter: state.sse,
    recordEmReaction: emReactions.record,
    kv,
    vaultRoot,
    recordCaptureTelemetry: captureTelemetryEnabled(ctx.env)
      ? (entry) => appendCaptureTelemetry(vaultRoot, { ...entry, surfaceId, turnId: boot.turnId }, ctx)
      : undefined,
    feedbackLogPath: appDataPaths(vaultRoot, ctx.env, ctx.platform).feedback,
    model: modelName,
    turnId: boot.turnId,
    langsmithRunId: trace.traceId,
    reportBugLocal: {
      vaultRoot,
      env: ctx.env,
      platform: ctx.platform,
      fetchImpl: ctx.bugReportFetch,
      now: typeof ctx.clock === 'function' ? ctx.clock() : undefined,
      threadSurfaceId,
      turn: { turnId: boot.turnId, traceId: trace.traceId, profile: profile.id, model: modelName },
    },
    localRuntime: true,
    // The empowered profile checks its own spatial edits from the picture on each
    // edit's answer, so tools skip their second-model visual reviews (Em Policy P7).
    empowered: Boolean(profile.empowered),
    resolveLocalImageSource: (src) => resolveLocalImageSource(src, vaultRoot),
    viewport: body.canvasContext?.viewport || null,
    camera: state.storeState.camera || null,
    agentType: body.agentType || 'home',
    promptVersion: promptStamp,
    jobQueueOnly: true,
    taskRegistry: createTaskRegistry(),
    ...researchHooks(vaultRoot, surfaceId, { now: () => nowMs(ctx) }),
  }
  return toolCtx
}

/** Build the client bridge, edit tracker, approval guard, bash session, and round helpers. */
export async function createTurnRuntime({ body, keys, boot, promptCtx, preflight, vaultRoot, ctx, state }) {
  const { kv, userId, surfaceId, capabilityAccess, profile, localEnv, timing, trace, userMessage } = boot
  const clientBridge = createClientBridge(state.sse, () => state.storeState, {
    ...(ctx.emActionTimeoutMs ? { actionTimeoutMs: ctx.emActionTimeoutMs } : {}),
    ...(ctx.emBatchTimeoutMs ? { batchTimeoutMs: ctx.emBatchTimeoutMs } : {}),
    surfaceId,
  })
  state.clientBridge = clientBridge

  const editResults = createEditResultTracker({
    readBoard: (params) => clientBridge.readBoard(params),
    startShapes: state.storeState.shapes,
    // A redraw of a picture answers with how close it is (redraw-closeness.js).
    notesFor: async (edit) => (await import('./redraw-closeness.js')).redrawNotes({ ...edit, vaultRoot }),
  })
  const toolCtx = buildToolContext({
    body,
    keys,
    boot,
    promptCtx,
    clientBridge,
    emReactions: preflight.emReactions,
    vaultRoot,
    ctx,
    state,
  })
  const skillRouting = localSkillRouting({ userSkills: toolCtx.userSkills, capabilityAccess })
  const taskSkipNote = createTaskSkipWatcher(kv, { userId, surfaceId, initialTask: promptCtx.activeTask })
  const checkin = await startFeedbackCheckin({
    kv,
    userId,
    now: () => nowMs(ctx),
    enabled: feedbackCheckinEnabled(localEnv),
  })
  // Em asked for feedback last turn: say so before this message, so the message itself stays the last thing read.
  leadUserMessageWith(promptCtx.messages, await checkin.answerNote())
  const canvasBash = createCanvasBashSession({
    vaultRoot,
    surfaceId,
    getStoreState: () => state.storeState,
    title: promptCtx.boardTitle,
    scriptPower: Boolean(profile.scriptPower),
  })
  state.boardTitle = promptCtx.boardTitle || ''
  const approvalRule = approvalRuleFor(profile.approval, await readBoardAsk(vaultRoot, surfaceId, ctx))
  const onAsk = () => {
    state.approvalsAsked += 1
    ctx.events?.emit({
      type: 'turn_attention',
      reason: 'approval',
      surfaceId,
      boardTitle: state.boardTitle,
      href: surfaceHref(surfaceId),
    })
  }
  const executeCoreTool = withBulkApproval(
    (toolCall) => executeToolCall(toolCall, toolCtx),
    {
      toolCtx,
      sseWriter: state.sse,
      signal: preflight.turn.signal,
      rule: approvalRule,
      onAsk,
      getStepKey: async () => {
        const task = await getActiveTask(kv, userId, surfaceId).catch(() => null)
        return task ? `${task.taskId}:${currentTaskStepIndex(task.steps)}` : 'turn'
      },
    },
  )
  const guardedBridge = executeCoreTool.guardBridge(clientBridge)
  toolCtx.clientBridge = guardedBridge

  const foldedMessages = []
  state.foldedMessages = foldedMessages
  const readTurnMessages = () => {
    const arrived = preflight.turn.takeMessages()
    if (!arrived.length) return null
    const visible = arrived.filter((item) => !item.internal)
    if (visible.length) {
      foldedMessages.push(...visible)
      state.sse.write({ type: 'turn_messages', messages: visible.map(({ id, text, at }) => ({ id, text, at })) })
    }
    return turnMessagesNote(arrived)
  }

  const modelCriticOn = outcomeCriticEnabled(localEnv) && (typeof ctx.llm !== 'function' || Boolean(ctx.criticFetch))
  const outcomeCriticFn = modelCriticOn
    ? timing.wrapCritic(trace.wrapCritic(async ({ actions, reply }) => {
      const selected = promptCtx.assembled.scene?.selectedShapes || preflight.selectedShapes
      if (!shouldCritique({ selectedShapes: selected, actions, reply })) return { skipped: true, reason: 'not-needed' }
      return critiqueOutcome({
        userText: criticRequestText(userMessage, foldedMessages),
        selectedShapes: selected,
        actions,
        reply,
        apiKey: keys.helper,
        fetchImpl: ctx.criticFetch,
        signal: preflight.turn.signal,
      })
    }))
    : null

  return {
    editResults,
    toolCtx,
    skillRouting,
    taskSkipNote,
    checkin,
    canvasBash,
    executeCoreTool,
    onAsk,
    guardedBridge,
    foldedMessages,
    readTurnMessages,
    outcomeCriticFn,
  }
}
