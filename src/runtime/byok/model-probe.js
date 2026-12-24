/**
 * Live connection & model probe for Settings → Em → Test (`POST /api/muse/test`).
 *
 * Sends a tiny, low-token round-trip against the active provider so the person
 * can confirm their key/sign-in and chosen models (Conversation, plus Deep if
 * set to a different model) actually answer, and see latency or the exact error.
 */
import { emProvider } from '../keys.js'
import {
  OPENROUTER_CHAT_URL,
  resolveDeepModel,
  resolveLocalLlmTarget,
} from '../openaiCompatible.js'
import { streamChatGptResponse, takesReasoningEffort } from './chatgpt-responses.js'

const PROBE_PROMPT = [{ role: 'user', content: 'Reply with OK.' }]
const DEFAULT_TIMEOUT_MS = 15_000

function probeEffortFor(target, model, reasoningMode) {
  if (target.kind === 'openai-compatible') return null
  if (target.kind === 'chatgpt') {
    if (!takesReasoningEffort(model)) return null
    return reasoningMode === 'deep_research' ? 'high' : 'low'
  }
  return reasoningMode === 'deep_research' ? 'high' : 'low'
}

async function probeChatCompletions({ url, apiKey, model, effort, fetchImpl, signal }) {
  const headers = { 'content-type': 'application/json' }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`
  const body = {
    model,
    messages: PROBE_PROMPT,
    max_tokens: 16,
    stream: false,
    ...(effort && url === OPENROUTER_CHAT_URL ? { reasoning: { effort } } : {}),
  }
  const res = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const detail = data?.error?.message || data?.message || `HTTP ${res.status}`
    throw new Error(detail)
  }
  if (!Array.isArray(data?.choices) || !data.choices.length) {
    throw new Error('Model returned no answer')
  }
}

async function runSingleProbe({ target, role, model, effort, fetchImpl, timeoutMs }) {
  const started = Date.now()
  const signal = AbortSignal.timeout(timeoutMs)
  try {
    if (target.kind === 'chatgpt') {
      await streamChatGptResponse({
        accessToken: target.apiKey,
        model,
        messages: PROBE_PROMPT,
        reasoningEffort: effort || undefined,
        signal,
        fetchImpl,
      })
    } else {
      await probeChatCompletions({
        url: target.url,
        apiKey: target.apiKey,
        model,
        effort,
        fetchImpl,
        signal,
      })
    }
    return { role, model, effort, ok: true, ms: Date.now() - started }
  } catch (error) {
    const raw = String(error?.detail || error?.message || error || 'Request failed').replace(/\s+/g, ' ').trim()
    return { role, model, effort, ok: false, ms: Date.now() - started, error: raw.slice(0, 200) }
  }
}

/**
 * Probe the active provider's conversation model (and deep model when different).
 * Never returns keys or tokens.
 */
export async function probeModelKeys(keys, { env = process.env, fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const target = resolveLocalLlmTarget(keys, env)
  const provider = emProvider(keys)
  if (target.kind === 'none') {
    return { ok: false, provider: '', checks: [], error: 'Sign in with ChatGPT, or add an API key or local model URL first.' }
  }

  const jobs = [
    { role: 'conversation', model: target.model, effort: probeEffortFor(target, target.model, 'fast') },
  ]
  const deepModel = resolveDeepModel(keys, env)
  if (deepModel && deepModel !== target.model) {
    jobs.push({ role: 'deep', model: deepModel, effort: probeEffortFor(target, deepModel, 'deep_research') })
  }

  const checks = await Promise.all(jobs.map((job) => runSingleProbe({ target, ...job, fetchImpl, timeoutMs })))
  return {
    ok: checks.every((check) => check.ok),
    provider,
    checks,
  }
}
