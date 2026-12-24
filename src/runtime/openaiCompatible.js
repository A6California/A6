import { CHATGPT_RESPONSES_URL, gptModelId, pickChatGptDecisionModel, pickChatGptModel } from './byok/chatgpt-responses.js'

/**
 * The OpenRouter model Em uses when Settings has no preferred model.
 * Change this one line to move the default. Tests and the Settings page read it from here.
 */
export const DEFAULT_OPENROUTER_MODEL = 'openai/gpt-6-luna'
export const DEFAULT_LOCAL_MODEL = 'llama3.2'
/** Same model for pictures: GPT-6 Luna takes image input on OpenRouter. */
export const DEFAULT_VISION_OPENROUTER_MODEL = DEFAULT_OPENROUTER_MODEL
export const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions'

export function isUsableModelId(id) {
  const s = String(id || '').trim()
  if (!s) return false
  if (/^(muse|a6|hawkhill)$/i.test(s)) return false
  if (s.includes('/')) return true
  return /^(gemini-|gpt-|o[1-9]|claude-|llama|grok|qwen|mistral|deepseek)/i.test(s)
}

/**
 * Older builds could call Google AI directly with a bare id such as
 * `gemini-2.0-flash`. OpenRouter needs a slug, so a bare Gemini id falls back
 * to the OpenRouter default.
 */
function isBareGeminiId(id) {
  return /^gemini-/i.test(id)
}

export function resolveConversationModel(keys = {}, env = process.env) {
  const raw = String(keys.preferredModel || env.A6_MODEL || '').trim()
  // Signed in with ChatGPT: a GPT model the person's plan covers.
  if (keys.chatgpt?.accessToken) return pickChatGptModel(raw, keys.chatgpt.models)
  if (isUsableModelId(raw) && !(keys.openrouter && isBareGeminiId(raw))) return raw
  if (keys.openrouter) return DEFAULT_OPENROUTER_MODEL
  if (keys.baseUrl) return DEFAULT_LOCAL_MODEL
  return DEFAULT_OPENROUTER_MODEL
}

export function resolveLocalLlmTarget(keys = {}, env = process.env) {
  const model = resolveConversationModel(keys, env)
  return resolveProviderTarget(keys, model)
}

/**
 * The model used for `#high` turns and automatic deep-research turns.
 * Empty stays on the everyday conversation model (at high effort).
 */
export function resolveDeepModel(keys = {}, env = process.env) {
  const raw = String(keys.deepModel || '').trim()
  if (!raw) return resolveConversationModel(keys, env)
  if (keys.chatgpt?.accessToken) return gptModelId(raw) || resolveConversationModel(keys, env)
  if (isUsableModelId(raw) && !(keys.openrouter && isBareGeminiId(raw))) return raw
  return resolveConversationModel(keys, env)
}

/** Everyday model for normal/deliberate turns, Deep model when deep_research (or `#high`) is active. */
export function resolveModelForReasoning(keys = {}, env = process.env, reasoningMode = 'fast') {
  return reasoningMode === 'deep_research'
    ? resolveDeepModel(keys, env)
    : resolveConversationModel(keys, env)
}

export function resolveVisionModel(keys = {}, env = process.env) {
  const raw = String(keys.visionModel || env.A6_DESCRIBE_IMAGE_MODEL || env.VISION_MODEL || '').trim()
  if (keys.chatgpt?.accessToken) return pickChatGptModel(raw || keys.preferredModel, keys.chatgpt.models)
  if (isUsableModelId(raw) && !(keys.openrouter && isBareGeminiId(raw))) return raw
  if (keys.openrouter) return DEFAULT_VISION_OPENROUTER_MODEL
  if (keys.baseUrl) return resolveConversationModel(keys, env)
  return DEFAULT_VISION_OPENROUTER_MODEL
}

export function resolveVisionLlmTarget(keys = {}, env = process.env) {
  return resolveProviderTarget(keys, resolveVisionModel(keys, env))
}

/**
 * Where Em's fast turn decisions run. They are only useful when they land in
 * about half a second, before Em's first model call.
 *
 * - OpenRouter: its decision model (Jev).
 * - ChatGPT plan with an OpenRouter key also saved: Jev through that key. OpenAI
 *   refuses plan sign-ins on its own decision model, and a full-size GPT takes
 *   over two seconds (measured live), so the key is the fast way.
 * - ChatGPT plan alone: OpenAI's decision model in case OpenAI opens it, then
 *   the plan's small GPT if the account lists one (`model`), else no decision.
 */
export function resolveDecisionTarget(keys = {}) {
  if (keys.chatgpt?.accessToken) {
    if (keys.openrouterSaved) return { kind: 'openrouter', apiKey: keys.openrouterSaved }
    const model = pickChatGptDecisionModel(keys.chatgpt.models, '')
    return { kind: 'chatgpt', url: CHATGPT_RESPONSES_URL, apiKey: keys.chatgpt.accessToken, model }
  }
  if (keys.openrouter) return { kind: 'openrouter', apiKey: keys.openrouter }
  return { kind: 'none' }
}

/** A ChatGPT sign-in wins, then an OpenRouter key, then a local model URL. */
function resolveProviderTarget(keys, model) {
  if (keys.chatgpt?.accessToken) {
    return { kind: 'chatgpt', url: CHATGPT_RESPONSES_URL, apiKey: keys.chatgpt.accessToken, model }
  }
  if (keys.openrouter) {
    return { kind: 'openrouter', url: OPENROUTER_CHAT_URL, apiKey: keys.openrouter, model }
  }
  if (keys.baseUrl) {
    return {
      kind: 'openai-compatible',
      url: `${String(keys.baseUrl).replace(/\/$/, '')}/chat/completions`,
      apiKey: '',
      model,
    }
  }
  return { kind: 'none' }
}

export async function completeOpenAiCompatible({ url, apiKey, model, messages, tools, toolChoice, signal }) {
  const headers = { 'content-type': 'application/json' }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`
  const res = await fetch(url, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({
      model,
      messages,
      tools: tools?.length ? tools : undefined,
      tool_choice: toolChoice,
      stream: false,
    }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const detail = data.error?.message || data.message || `HTTP ${res.status}`
    let host = url
    try { host = new URL(url).host } catch { /* keep url */ }
    throw new Error(`Model request failed (${host}, model ${model}): ${detail}`)
  }
  const msg = data.choices?.[0]?.message || {}
  return {
    content: msg.content || '',
    toolCalls: (msg.tool_calls || []).map((call) => ({
      id: call.id,
      name: call.function?.name,
      arguments: typeof call.function?.arguments === 'string'
        ? JSON.parse(call.function.arguments || '{}')
        : (call.function?.arguments || {}),
    })),
  }
}
