/**
 * OpenAI GA Realtime WebRTC client (server-brokered SDP exchange).
 *
 * The user's OpenAI API key (or ChatGPT sign-in token) never leaves this
 * runtime: the browser creates an RTCPeerConnection SDP offer, sends it to
 * A6's local HTTP server, and this module exchanges it with OpenAI's
 * `/v1/realtime/calls` endpoint using `multipart/form-data`.
 */

import {
  DEFAULT_REALTIME_MODEL,
  DEFAULT_REALTIME_VOICE,
  DEFAULT_RETENTION_RATIO,
  DEFAULT_TRANSCRIPTION_MODEL,
  REALTIME_MODEL_CHOICES,
  REALTIME_MODEL_PREFERENCE,
  REALTIME_VOICES,
} from '../../../shared/voiceModels.js'

export {
  DEFAULT_REALTIME_MODEL,
  DEFAULT_REALTIME_VOICE,
  DEFAULT_RETENTION_RATIO,
  DEFAULT_TRANSCRIPTION_MODEL,
  REALTIME_MODEL_CHOICES,
  REALTIME_MODEL_PREFERENCE,
  REALTIME_VOICES,
}

export const OPENAI_REALTIME_CALLS_URL = 'https://api.openai.com/v1/realtime/calls'

function firstNonEmpty(...values) {
  for (const val of values) {
    const clean = typeof val === 'string' ? val.trim() : ''
    if (clean) return clean
  }
  return ''
}

function firstModelList(...candidates) {
  for (const list of candidates) {
    if (Array.isArray(list) && list.length) return list
  }
  return []
}

function resolveApiKeyAuth(keys) {
  const token = firstNonEmpty(
    keys.openaiSaved,
    keys.chatgpt?.via === 'api-key' ? keys.chatgpt.accessToken : '',
  )
  if (!token) return null
  return {
    token,
    via: 'api-key',
    models: firstModelList(keys.openaiSavedModels, keys.chatgpt?.models),
  }
}

function resolveChatGptAuth(keys) {
  const token = firstNonEmpty(keys.chatGptAccount?.accessToken, keys.chatgpt?.accessToken)
  if (!token) return null
  return {
    token,
    via: 'chatgpt',
    models: firstModelList(keys.chatGptAccount?.models, keys.chatgpt?.models),
  }
}

/** Pick the best available OpenAI credential for Realtime voice, preferring an explicit OpenAI API key. */
export function resolveVoiceAuth(keys = {}) {
  return resolveApiKeyAuth(keys) || resolveChatGptAuth(keys)
}

/** Pick the Realtime model to use for a session. */
export function resolveRealtimeModel(keys = {}, requestedModel = '') {
  const explicit = String(requestedModel || keys.voiceModel || '').trim()
  if (explicit) return explicit
  const auth = resolveVoiceAuth(keys)
  const listed = auth?.models || []
  const preferred = REALTIME_MODEL_PREFERENCE.find((id) => listed.includes(id))
  if (preferred) return preferred
  const listedRealtime = listed.find((id) => /^gpt-realtime/i.test(id))
  return listedRealtime || DEFAULT_REALTIME_MODEL
}

/** Pick the Realtime voice to use for a session. */
export function resolveRealtimeVoice(keys = {}, requestedVoice = '') {
  const candidate = String(requestedVoice || keys.voiceName || '').trim().toLowerCase()
  return REALTIME_VOICES.includes(candidate) ? candidate : DEFAULT_REALTIME_VOICE
}

/** Build the GA `session` JSON object for WebRTC `/v1/realtime/calls`. */
export function buildRealtimeSessionConfig({
  model = DEFAULT_REALTIME_MODEL,
  voice = DEFAULT_REALTIME_VOICE,
  instructions = '',
  tools = [],
  eagerness = 'low',
  retentionRatio = DEFAULT_RETENTION_RATIO,
  transcriptionPrompt = '',
} = {}) {
  const cleanPrompt = typeof transcriptionPrompt === 'string' ? transcriptionPrompt.trim().slice(0, 240) : ''
  const transcription = cleanPrompt
    ? { model: DEFAULT_TRANSCRIPTION_MODEL, prompt: cleanPrompt }
    : { model: DEFAULT_TRANSCRIPTION_MODEL }
  const session = {
    type: 'realtime',
    model,
    output_modalities: ['audio'],
    truncation: { type: 'retention_ratio', retention_ratio: retentionRatio },
    audio: {
      input: {
        noise_reduction: { type: 'near_field' },
        transcription,
        turn_detection: {
          type: 'semantic_vad',
          eagerness,
          create_response: true,
          interrupt_response: true,
        },
      },
      output: { voice },
    },
  }
  if (typeof instructions === 'string' && instructions.trim()) {
    session.instructions = instructions.trim()
  }
  if (Array.isArray(tools) && tools.length) {
    session.tools = tools
    session.tool_choice = 'auto'
  }
  return session
}

/** Build a multipart form payload with plain string `sdp` and `session` fields for `/v1/realtime/calls`. */
export function buildRealtimeCallForm(sdpOffer, sessionConfig) {
  const form = new FormData()
  form.set('sdp', String(sdpOffer))
  form.set('session', JSON.stringify(sessionConfig))
  return form
}

function extractCallId(headers) {
  const location = headers?.get?.('location') || ''
  if (!location) return ''
  return location.split('/').filter(Boolean).pop() || ''
}

function parseErrorText(raw) {
  const text = String(raw || '').trim()
  if (!text) return ''
  try {
    const parsed = JSON.parse(text)
    return String(parsed?.error?.message || parsed?.message || text).trim()
  } catch {
    return text
  }
}

function isModelUnavailable(status, message, model = '') {
  if (status === 404) return true
  if (status !== 400 && status !== 403) return false
  const text = String(message || '')
  const mentionsModel = /\bmodel\b/i.test(text) || Boolean(model && text.includes(model))
  return mentionsModel && /does not exist|not found|not supported|invalid|unknown|unavailable|access/i.test(text)
}

function fallbackCandidates(initialModel, allowFallback) {
  if (!allowFallback) return [initialModel]
  const start = REALTIME_MODEL_PREFERENCE.indexOf(initialModel)
  const rest = start >= 0 ? REALTIME_MODEL_PREFERENCE.slice(start + 1) : REALTIME_MODEL_PREFERENCE
  return [initialModel, ...rest.filter((m) => m !== initialModel)]
}

function redactSecrets(text) {
  return String(text || '')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]+/g, 'sk-[redacted]')
}

function buildVoiceError(status, message, via) {
  if ((status === 401 || status === 403) && via === 'chatgpt') {
    const err = new Error('Live voice needs an OpenAI API key in Settings → Em (your ChatGPT sign-in does not cover Realtime voice).')
    err.code = 'voice_needs_openai_key'
    err.status = status
    return err
  }
  if (status === 401) {
    const err = new Error('OpenAI rejected your API key. Check Settings → Em.')
    err.code = 'voice_unauthorized'
    err.status = status
    return err
  }
  if (status === 403) {
    const err = new Error('Your OpenAI account cannot access this Realtime model.')
    err.code = 'voice_unauthorized'
    err.status = status
    return err
  }
  if (status === 429) {
    const err = new Error('OpenAI rate limit or quota reached — try again in a moment.')
    err.code = 'voice_rate_limited'
    err.status = status
    return err
  }
  const clean = redactSecrets(message).slice(0, 240)
  const suffix = clean ? `: ${clean}` : ''
  const err = new Error(`OpenAI Realtime failed (${status})${suffix}`)
  err.code = 'voice_upstream_error'
  err.status = status
  return err
}

const UPSTREAM_CALL_TIMEOUT_MS = 20_000

function withTimeoutSignal(incomingSignal, timeoutMs = UPSTREAM_CALL_TIMEOUT_MS) {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    const err = new Error('OpenAI Realtime request timed out.')
    err.name = 'TimeoutError'
    controller.abort(err)
  }, timeoutMs)
  const onAbort = () => controller.abort(incomingSignal.reason)
  if (incomingSignal) {
    if (incomingSignal.aborted) onAbort()
    else incomingSignal.addEventListener?.('abort', onAbort, { once: true })
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      incomingSignal?.removeEventListener?.('abort', onAbort)
    },
  }
}

async function postRealtimeCall({ token, sdpOffer, sessionConfig, fetchImpl, signal }) {
  const timed = withTimeoutSignal(signal)
  try {
    const res = await fetchImpl(OPENAI_REALTIME_CALLS_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: buildRealtimeCallForm(sdpOffer, sessionConfig),
      signal: timed.signal,
    })
    const text = await res.text()
    return { res, text }
  } finally {
    timed.cleanup()
  }
}

/**
 * Exchange a browser SDP offer for OpenAI's WebRTC SDP answer via `POST /v1/realtime/calls`.
 * Steps down through `REALTIME_MODEL_PREFERENCE` if the newest model isn't enabled on the key.
 */
export async function createRealtimeWebRtcCall({
  token,
  via = 'api-key',
  sdpOffer,
  sessionConfig,
  allowFallback = true,
  fetchImpl = fetch,
  signal,
}) {
  if (!token) throw buildVoiceError(401, 'Missing OpenAI credential', via)
  if (!sdpOffer || typeof sdpOffer !== 'string' || !sdpOffer.includes('v=')) {
    const err = new Error('Invalid WebRTC SDP offer')
    err.code = 'invalid_sdp'
    err.status = 400
    throw err
  }

  const candidates = fallbackCandidates(sessionConfig?.model || DEFAULT_REALTIME_MODEL, allowFallback)
  let lastError = null

  for (let i = 0; i < candidates.length; i += 1) {
    const model = candidates[i]
    const nextSession = { ...sessionConfig, model }
    const { res, text } = await postRealtimeCall({ token, sdpOffer, sessionConfig: nextSession, fetchImpl, signal })
    if (res.ok) {
      if (!text.includes('v=')) {
        const err = new Error('OpenAI Realtime returned an unexpected SDP answer')
        err.code = 'invalid_sdp_answer'
        err.status = 502
        throw err
      }
      return { sdpAnswer: text, callId: extractCallId(res.headers), model }
    }
    const msg = parseErrorText(text)
    lastError = buildVoiceError(res.status, msg, via)
    if (i < candidates.length - 1 && isModelUnavailable(res.status, msg, model)) continue
    throw lastError
  }

  throw lastError
}
