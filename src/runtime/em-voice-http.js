import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { buildSceneGraph, createSurfaceStore } from '../../server/agent-v2/index.js'
import { appDataPaths } from '../lib/paths.js'
import { loadProfile } from '../storage/profile.js'
import { readAdminDevConfig } from './admin-dev.js'
import { readBetaTester } from './beta-tester.js'
import { readBoardTitle } from './board-title.js'
import {
  buildRealtimeSessionConfig,
  createRealtimeWebRtcCall,
  REALTIME_MODEL_CHOICES,
  REALTIME_VOICES,
  resolveRealtimeModel,
  resolveRealtimeVoice,
  resolveVoiceAuth,
} from './byok/openai-realtime.js'
import { MAX_KEPT_TRACES, sanitizeForTrace } from './em-trace.js'
import { buildEmVoiceInstructions, buildVoiceTranscriptionPrompt, EM_VOICE_TOOLS, formatLiveLocationBlock } from './em-voice-prompt.js'
import { generateVoiceCallSummary } from './em-voice-summary.js'
import { voiceModeEnabled } from './experimental-settings.js'
import { buildHome } from './home-http.js'
import { loadModelKeys } from './keys.js'
import { buildLocalMemoryPrompt } from './local-memory.js'
import { MAX_LARGE_JSON_BYTES, readJsonBody } from './request.js'
import { buildStoreState } from './store-state.js'
import { createVaultKv } from './vault-kv.js'
import { saveVoiceGist } from './voice-gist.js'

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function buildVoiceStatus(keys, enabled) {
  const auth = resolveVoiceAuth(keys)
  return {
    enabled: Boolean(enabled),
    available: Boolean(auth),
    hasOpenAiKey: Boolean(keys.openaiSaved || keys.chatgpt?.via === 'api-key'),
    hasChatGpt: Boolean(keys.chatGptAccount?.accessToken),
    authVia: auth?.via || '',
    model: resolveRealtimeModel(keys),
    voice: resolveRealtimeVoice(keys),
    summaryEnabled: keys.voiceSummary !== false,
    voices: REALTIME_VOICES,
    modelChoices: REALTIME_MODEL_CHOICES,
  }
}

async function handleVoiceStatus(res, vaultRoot, ctx) {
  const [keys, enabled] = await Promise.all([
    loadModelKeys(vaultRoot, ctx),
    voiceModeEnabled(vaultRoot, ctx),
  ])
  sendJson(res, 200, buildVoiceStatus(keys, enabled))
  return true
}

function voiceSurfaceId(body) {
  if (body?.location?.kind === 'desk' || body?.surfaceId === '') return ''
  return String(body?.surfaceId || body?.canvasId || 'home').trim() || 'home'
}

function normalizeLocation(body, surfaceId) {
  if (body?.location && typeof body.location === 'object') return body.location
  return { kind: surfaceId ? 'board' : 'desk', surfaceId }
}

async function loadDeskSummary(vaultRoot, ctx) {
  const home = await buildHome(vaultRoot, { ctx }).catch(() => null)
  if (!home) return { boards: [], days: [] }
  return {
    boards: (home.boards || []).filter((b) => !b.archived).slice(0, 12),
    days: (home.days || []).slice(-7),
  }
}

async function loadBoardContextExtras(vaultRoot, surfaceId, body, surfaceStore, ctx) {
  const [boardTitle, history] = await Promise.all([
    readBoardTitle(vaultRoot, surfaceId, ctx).catch(() => null),
    surfaceStore.getConversation('local', surfaceId).catch(() => []),
  ])
  const storeState = buildStoreState(body?.canvasContext || {})
  const scene = buildSceneGraph(storeState, { budget: 'compact' })
  const recent = Array.isArray(body?.recentConversation) && body.recentConversation.length ? body.recentConversation : history
  return { boardTitle: boardTitle || '', scene, viewport: body?.canvasContext?.viewport || null, recentConversation: recent }
}

async function requireVoiceEnabled(res, vaultRoot, ctx) {
  const enabled = await voiceModeEnabled(vaultRoot, ctx)
  if (enabled) return true
  sendJson(res, 403, {
    error: 'Turn on Voice mode in Settings → Beta features first.',
    code: 'voice_disabled',
  })
  return false
}

async function loadVoiceContext(vaultRoot, surfaceId, body, ctx) {
  const kv = createVaultKv(vaultRoot, ctx)
  const surfaceStore = createSurfaceStore(kv)
  const location = normalizeLocation(body, surfaceId)
  const [profile, memory, branch] = await Promise.all([
    loadProfile(vaultRoot).catch(() => ({ name: '' })),
    buildLocalMemoryPrompt({ vaultRoot, surfaceStore, userId: 'local', surfaceId, ctx }).catch(() => ({ text: '' })),
    surfaceId
      ? loadBoardContextExtras(vaultRoot, surfaceId, body, surfaceStore, ctx)
      : loadDeskSummary(vaultRoot, ctx).then((deskSummary) => ({ deskSummary })),
  ])
  return {
    boardTitle: branch.boardTitle || '',
    userName: profile?.name || '',
    memoryPrompt: memory?.text || '',
    scene: branch.scene || { shapes: [], shapeCount: 0 },
    viewport: branch.viewport || null,
    recentConversation: Array.isArray(branch.recentConversation) ? branch.recentConversation : [],
    fullCanvas: body?.fullCanvas !== false,
    location,
    deskSummary: branch.deskSummary || null,
  }
}

function sessionErrorStatus(error) {
  const s = Number(error?.status)
  if (s === 400 || s === 401 || s === 403 || s === 429) return s
  return 502
}

async function handleVoiceSession(req, res, vaultRoot, ctx) {
  if (!(await requireVoiceEnabled(res, vaultRoot, ctx))) return true
  const body = await readJsonBody(req, { maxBytes: MAX_LARGE_JSON_BYTES })
  const sdpOffer = typeof body?.sdpOffer === 'string' ? body.sdpOffer : ''
  if (!sdpOffer.includes('v=')) {
    sendJson(res, 400, { error: 'Missing valid WebRTC SDP offer', code: 'invalid_sdp' })
    return true
  }
  const keys = await loadModelKeys(vaultRoot, ctx)
  const auth = resolveVoiceAuth(keys)
  if (!auth) {
    sendJson(res, 400, {
      error: 'Add an OpenAI API key in Settings → Em to talk with Em.',
      code: 'voice_needs_openai_key',
    })
    return true
  }

  const surfaceId = voiceSurfaceId(body)
  const voiceCtx = await loadVoiceContext(vaultRoot, surfaceId, body, ctx)
  const model = resolveRealtimeModel(keys, body.model)
  const voice = resolveRealtimeVoice(keys, body.voice)
  const instructions = buildEmVoiceInstructions(voiceCtx)
  const sessionConfig = buildRealtimeSessionConfig({
    model,
    voice,
    instructions,
    tools: EM_VOICE_TOOLS,
    eagerness: body.eagerness || 'low',
    transcriptionPrompt: buildVoiceTranscriptionPrompt(voiceCtx),
  })

  try {
    const answer = await createRealtimeWebRtcCall({
      token: auth.token,
      via: auth.via,
      sdpOffer,
      sessionConfig,
      allowFallback: !body.model && !keys.voiceModel,
      fetchImpl: ctx?.voiceFetch || fetch,
    })
    sendJson(res, 200, {
      sdpAnswer: answer.sdpAnswer,
      callId: answer.callId,
      model: answer.model,
      voice,
      authVia: auth.via,
      summaryEnabled: keys.voiceSummary !== false,
    })
  } catch (error) {
    sendJson(res, sessionErrorStatus(error), {
      error: error?.message || 'Could not start live voice session',
      code: error?.code || 'voice_session_failed',
    })
  }
  return true
}

/**
 * Return a compact location snapshot so navigation updates append a tail
 * `[NOW VIEWING]` system note instead of mutating `session.update.instructions`
 * (which would invalidate OpenAI's 80× prompt cache).
 */
async function handleVoiceContext(req, res, vaultRoot, ctx) {
  if (!(await requireVoiceEnabled(res, vaultRoot, ctx))) return true
  const body = await readJsonBody(req, { maxBytes: MAX_LARGE_JSON_BYTES })
  const surfaceId = voiceSurfaceId(body)
  const voiceCtx = await loadVoiceContext(vaultRoot, surfaceId, body, ctx)
  const locationSnapshot = formatLiveLocationBlock(voiceCtx)
  sendJson(res, 200, {
    ok: true,
    locationSnapshot,
    boardTitle: voiceCtx.boardTitle,
    location: voiceCtx.location,
  })
  return true
}

function resolveSummaryBoardTitle(body, surfaceId, vaultRoot, ctx) {
  const explicit = typeof body?.boardTitle === 'string' ? body.boardTitle.trim() : ''
  if (explicit) return Promise.resolve(explicit)
  if (!surfaceId) return Promise.resolve('')
  return readBoardTitle(vaultRoot, surfaceId, ctx).catch(() => '')
}

function summaryMetaFromBody(body) {
  return {
    boardsVisited: Array.isArray(body?.boardsVisited) ? body.boardsVisited : [],
    durationSec: Number(body?.durationSec) || 0,
    estimatedCostUsd: Number(body?.estimatedCostUsd) || 0,
    model: typeof body?.model === 'string' ? body.model : '',
    voice: typeof body?.voice === 'string' ? body.voice : '',
    workEvents: Array.isArray(body?.workEvents) ? body.workEvents : [],
  }
}

async function resolveLocalVoiceTraceDir(vaultRoot, ctx) {
  const localEnv = ctx?.env || process.env
  const override = String(localEnv.A6_TRACE_DIR || '').trim().replace(/^~(?=[/\\]|$)/, homedir())
  if (override) return override
  const [beta, adminDev] = await Promise.all([
    readBetaTester(vaultRoot, ctx).catch(() => ({ enabled: false })),
    readAdminDevConfig(ctx).catch(() => ({ enabled: false })),
  ])
  if (!beta?.enabled && !adminDev?.enabled) return ''
  return appDataPaths(vaultRoot, localEnv, ctx?.platform).traces
}

async function pruneOldVoiceTraces(dir, keep = MAX_KEPT_TRACES) {
  try {
    const names = (await readdir(dir))
      .filter((name) => name.startsWith('voice-call-') && name.endsWith('.json'))
      .sort()
    await Promise.all(names.slice(0, Math.max(0, names.length - keep)).map((name) => rm(join(dir, name), { force: true })))
  } catch { /* best effort */ }
}

async function maybeWriteLocalVoiceTrace(vaultRoot, record, ctx) {
  const dir = await resolveLocalVoiceTraceDir(vaultRoot, ctx)
  if (!dir) return null
  const at = new Date()
  const stamp = at.toISOString().replace(/[:.]/g, '-')
  const filePath = join(dir, `voice-call-${stamp}-${randomUUID()}.json`)
  const payload = sanitizeForTrace({ v: 1, kind: 'voice-call', at: at.toISOString(), ...record })
  await mkdir(dir, { recursive: true })
  await writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  await pruneOldVoiceTraces(dir)
  return filePath
}

async function handleVoiceSummary(req, res, vaultRoot, ctx) {
  if (!(await requireVoiceEnabled(res, vaultRoot, ctx))) return true
  const body = await readJsonBody(req, { maxBytes: MAX_LARGE_JSON_BYTES })
  const surfaceId = String(body?.surfaceId || '').trim()
  const turns = Array.isArray(body?.turns) ? body.turns : []
  if (!turns.length) {
    sendJson(res, 400, { error: 'No conversation turns provided.' })
    return true
  }
  const [keys, boardTitle] = await Promise.all([
    loadModelKeys(vaultRoot, ctx).catch(() => ({})),
    resolveSummaryBoardTitle(body, surfaceId, vaultRoot, ctx),
  ])
  if (keys.voiceSummary === false) {
    sendJson(res, 403, {
      error: 'Call-end summaries are turned off in Settings → Em.',
      code: 'voice_summary_disabled',
    })
    return true
  }
  const meta = summaryMetaFromBody(body)
  const summary = await generateVoiceCallSummary({
    keys,
    boardTitle: boardTitle || '',
    boardsVisited: meta.boardsVisited,
    turns,
    ctx,
  })
  if (!summary) {
    sendJson(res, 400, { error: 'No usable conversation turns provided.' })
    return true
  }
  if (surfaceId && summary.gist) {
    await saveVoiceGist(vaultRoot, { surfaceId, boardTitle: boardTitle || '', gist: summary.gist }, ctx).catch(() => {})
  }
  await maybeWriteLocalVoiceTrace(vaultRoot, {
    surfaceId,
    boardTitle: boardTitle || '',
    model: meta.model,
    voice: meta.voice,
    durationSec: meta.durationSec,
    estimatedCostUsd: meta.estimatedCostUsd,
    boardsVisited: meta.boardsVisited,
    turns,
    workEvents: meta.workEvents,
    summary,
  }, ctx).catch(() => {})
  sendJson(res, 200, { ok: true, ...summary, boardTitle: boardTitle || '', durationSec: meta.durationSec, estimatedCostUsd: meta.estimatedCostUsd })
  return true
}

/** Local HTTP router for `/api/em/voice/*`. */
export async function handleEmVoiceApi(req, res, vaultRoot, ctx = {}) {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const pathname = url.pathname
  if (req.method === 'GET' && pathname === '/api/em/voice/status') {
    return handleVoiceStatus(res, vaultRoot, ctx)
  }
  if (req.method === 'POST' && pathname === '/api/em/voice/session') {
    return handleVoiceSession(req, res, vaultRoot, ctx)
  }
  if (req.method === 'POST' && pathname === '/api/em/voice/context') {
    return handleVoiceContext(req, res, vaultRoot, ctx)
  }
  if (req.method === 'POST' && pathname === '/api/em/voice/summary') {
    return handleVoiceSummary(req, res, vaultRoot, ctx)
  }
  return false
}
