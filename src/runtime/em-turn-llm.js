import { callChat, callChatStreaming, defaultReasoningForModel } from '../../server/agent/shared/openRouterClient.js'
import { cappedEmThinking, resolveEmReasoningForModel } from '../../server/agent-v2/reasoningEffortPolicy.js'
import { completeOpenAiCompatible, resolveConversationModel, resolveLocalLlmTarget, resolveModelForReasoning } from './openaiCompatible.js'
import { streamChatGptResponse, takesReasoningEffort } from './byok/chatgpt-responses.js'
import { applyEffortOverride } from './effort-tag.js'
import { createPromptCache } from './promptCache.js'
import { readAsset } from '../vault/assets.js'

// One per runtime process: it knows which cached prompt prefixes the provider still holds.
const sharedPromptCache = createPromptCache()

// Live Jev reads took 300–490 ms on the founder's Mac, so 300 ms missed every turn.
export const LOCAL_JEV_WAIT_BUDGET_MS = 550

/** The outcome critic is on unless A6_OUTCOME_CRITIC=0. */
export function outcomeCriticEnabled(env = process.env) {
  return String(env?.A6_OUTCOME_CRITIC ?? '1').trim() !== '0'
}

/** Board images live in the vault as a6-asset:// refs; image models need the bytes. */
export async function resolveLocalImageSource(src, vaultRoot) {
  if (typeof src !== 'string' || !src.startsWith('a6-asset://')) return src
  const hash = src.slice('a6-asset://'.length).split('?')[0]
  const asset = await readAsset(vaultRoot, hash)
  if (!asset) throw new Error('Selected image is missing from the local vault')
  const ext = asset.abs.split('.').pop()?.toLowerCase()
  const mime = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' }[ext]
  if (!mime) throw new Error('Selected local image has an unsupported format')
  return `data:${mime};base64,${asset.bytes.toString('base64')}`
}

export function sseHeaders() {
  return {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
  }
}

const SSE_PING_MS = 25_000

export function createSseWriter(res, onWrite = () => {}) {
  // Long or board-away turns stay open past Node's default 5-minute requestTimeout.
  res.setTimeout?.(0)
  res.req?.setTimeout?.(0)
  res.writeHead(200, sseHeaders())
  // After Stop the client has hung up; later writes are dropped, not thrown.
  const closed = () => res.destroyed || res.writableEnded
  const ping = setInterval(() => {
    if (closed()) {
      clearInterval(ping)
      return
    }
    res.write(': ping\n\n')
  }, SSE_PING_MS)
  ping.unref?.()
  const stopPing = () => clearInterval(ping)
  res.on?.('close', stopPing)
  return {
    write(event) {
      onWrite(event)
      if (closed()) return
      res.write(`data: ${JSON.stringify(event)}\n\n`)
    },
    end() {
      stopPing()
      if (closed()) return
      res.write('data: [DONE]\n\n')
      res.end()
    },
  }
}

/**
 * ok and error for the turn log. A model round that failed ends the turn with
 * an error line in the reply, not a throw, so it was logged as fine (A6-629).
 */
export function turnOutcome(result) {
  const failed = result?.roundError
  if (!failed) return { ok: true }
  const status = failed.status ? ` HTTP ${failed.status}` : ''
  return { ok: false, error: `round ${failed.round}${status}: ${failed.message}` }
}

/** The policy's setting, else the model's own default, else a cap so thinking cannot use the whole round. */
export function openRouterEmReasoning(model, reasoningMode) {
  return resolveEmReasoningForModel({ model, reasoningMode })
    ?? defaultReasoningForModel(model)
    ?? cappedEmThinking(reasoningMode)
}

/** The reasoning policy names models the way OpenRouter does (`openai/gpt-…`). */
export function emReasoningFor(target, model, reasoningMode) {
  if (target.kind === 'openai-compatible') return undefined
  // On OpenAI (a ChatGPT plan or an OpenAI key) every model that takes a thinking effort gets the
  // levels the policy sets for Terra, so picking another model does not quietly drop them.
  if (target.kind === 'chatgpt') {
    return resolveEmReasoningForModel({ model: takesReasoningEffort(model) ? 'openai/gpt-5.6-terra' : `openai/${model}`, reasoningMode })
  }
  // The same setting the OpenRouter call sends, so the turn log records it.
  return openRouterEmReasoning(model, reasoningMode)
}

export function resolveTurnModelName(keys, env) {
  try {
    const target = resolveLocalLlmTarget(keys, env)
    return target.kind === 'openai-compatible' ? target.model : resolveConversationModel(keys, env)
  } catch {
    return null
  }
}

export function traceProviderFor(keys) {
  if (keys.provider === 'chatgpt' || keys.provider === 'openai') return 'openai'
  if (keys.provider === 'local') return 'local'
  return 'openrouter'
}

async function runOpenAiCompatibleRound(target, sseWriter, { messages, tools, toolChoice, holdContent }) {
  const completed = await completeOpenAiCompatible({
    url: target.url,
    apiKey: target.apiKey,
    model: target.model,
    messages,
    tools,
    toolChoice,
  })
  if (completed.content && !holdContent) sseWriter.write({ type: 'content', content: completed.content })
  return { ...completed, streamed: !holdContent }
}

async function runChatGptRound(target, sseWriter, { messages, tools, toolChoice, holdContent, reasoningMode, signal }) {
  const result = await streamChatGptResponse({
    accessToken: target.apiKey,
    model: target.model,
    messages,
    tools,
    toolChoice,
    reasoningEffort: emReasoningFor(target, target.model, reasoningMode)?.effort,
    signal,
    onContent: (content) => {
      if (signal?.aborted || holdContent) return
      sseWriter.write({ type: 'content', content })
    },
  })
  return {
    content: result.content,
    toolCalls: result.toolCalls,
    streamed: !holdContent,
    ...(result.usage ? { usage: result.usage } : {}),
  }
}

async function runOpenRouterRound(apiKey, model, sseWriter, promptCache, { messages, tools, toolChoice, holdContent, reasoningMode, signal }) {
  const sentTools = tools?.length ? tools : undefined
  const reasoning = openRouterEmReasoning(model, reasoningMode)
  const result = await callChatStreaming(
    {
      apiKey,
      model,
      messages: promptCache.prepare({
        model,
        tools: sentTools,
        messages,
        warmUp: (warm) => callChat({ apiKey, ...warm, maxTokens: 1, reasoning, traceName: 'prompt-cache-warm-up' }),
      }),
      tools: sentTools,
      toolChoice,
      temperature: 0.7,
      maxTokens: 8000,
      reasoning,
    },
    (chunk) => {
      if (signal?.aborted || holdContent) return
      if (chunk.type === 'content' && chunk.content) sseWriter.write({ type: 'content', content: chunk.content })
    },
  )
  return {
    content: result.content || '',
    toolCalls: result.toolCalls || [],
    streamed: !holdContent,
    // Token counts for the turn journal (turn-timing.js). Numbers only.
    ...(result.usage ? { usage: result.usage } : {}),
  }
}

function resolveRoundDispatch(keys, target, env, round, effortOverride) {
  const mode = applyEffortOverride(round.reasoningMode, effortOverride)
  const model = resolveModelForReasoning(keys, env, mode)
  const effort = emReasoningFor(target, model, mode)?.effort || null
  return { mode, model, effort }
}

export async function createLocalLlm(keys, sseWriter, env = process.env, promptCache = sharedPromptCache, options = {}) {
  const apiKey = keys.openrouter
  const target = resolveLocalLlmTarget(keys, env)
  const { effortOverride = null, onRoundTarget } = options

  return async function llm(round) {
    const { mode, model, effort } = resolveRoundDispatch(keys, target, env, round, effortOverride)
    onRoundTarget?.({ model, effort, reasoningMode: mode })
    const nextRound = { ...round, reasoningMode: mode }
    if (target.kind === 'openai-compatible') return runOpenAiCompatibleRound({ ...target, model }, sseWriter, nextRound)
    if (target.kind === 'chatgpt') return runChatGptRound({ ...target, model }, sseWriter, nextRound)
    return runOpenRouterRound(apiKey, model, sseWriter, promptCache, nextRound)
  }
}

export async function buildTurnLlm({ keys, sse, env, ctx, timing, trace, modelName, effortOverride = null, onRoundTarget }) {
  const rawLlm = typeof ctx.llm === 'function'
    ? async (round) => {
      const target = resolveLocalLlmTarget(keys, env)
      const { mode, model, effort } = resolveRoundDispatch(keys, target, env, round, effortOverride)
      onRoundTarget?.({ model, effort, reasoningMode: mode })
      return ctx.llm(effortOverride ? { ...round, reasoningMode: mode } : round)
    }
    : await createLocalLlm(keys, sse, env, ctx.promptCache, { effortOverride, onRoundTarget })
  return timing.wrapModel(trace.wrapModel(rawLlm, { model: modelName, provider: traceProviderFor(keys) }))
}
