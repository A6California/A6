/**
 * Model calls paid for by the person's ChatGPT plan (see chatgpt-auth.js).
 *
 * These go to OpenAI's Responses API with the sign-in's access token. The
 * plan route has its own rules: every request streams and is not stored,
 * the conversation is resent in full, and `temperature`, `top_p` and
 * `max_output_tokens` are not accepted. A request has worked only once the
 * `response.completed` event arrives; a plan limit can end a stream midway.
 *
 * Em's loop and the smaller helpers speak the chat completions shape, so this
 * file translates in both directions.
 */

export const CHATGPT_RESPONSES_URL = 'https://api.openai.com/v1/responses'
/** Used when the account's model list is empty or does not name a saved choice. */
export const DEFAULT_CHATGPT_MODEL = 'gpt-6.1-terra'

/**
 * A call is stopped when it goes quiet, not when it is long: a high-effort
 * answer that is still streaming is working, and cutting it at a fixed time
 * loses the whole answer. Quiet means no bytes at all for this long (longer at
 * high effort, where the model may think a while before it sends anything).
 * The ceiling is a last guard against a stream that never ends.
 */
export const STREAM_QUIET_MS = 120_000
export const STREAM_QUIET_HIGH_MS = 240_000
export const STREAM_CEILING_MS = 600_000

/** An AbortSignal that fires after `quietMs` without a call to `heard()`, or at `ceilingMs` in all. */
export function quietTimeout(quietMs, ceilingMs = STREAM_CEILING_MS) {
  const controller = new AbortController()
  const fire = (what) => controller.abort(new DOMException(`The model call timed out (${what})`, 'TimeoutError'))
  let quiet = setTimeout(() => fire(`nothing for ${Math.round(quietMs / 1000)} s`), quietMs)
  const ceiling = setTimeout(() => fire(`over ${Math.round(ceilingMs / 1000)} s in all`), ceilingMs)
  return {
    signal: controller.signal,
    heard() {
      clearTimeout(quiet)
      quiet = setTimeout(() => fire(`nothing for ${Math.round(quietMs / 1000)} s`), quietMs)
    },
    done() { clearTimeout(quiet); clearTimeout(ceiling) },
  }
}

const quietLimitFor = body => (body?.reasoning?.effort === 'high' || body?.reasoning?.effort === 'xhigh' ? STREAM_QUIET_HIGH_MS : STREAM_QUIET_MS)
/** Waits before the second and third try of a request OpenAI could not take for a moment. */
const RETRY_WAITS_MS = [800, 2500]

/** What the person reads when the plan, not A6, is the reason a turn stopped. */
const PLAN_ERRORS = {
  subscription_sharing_usage_limit_exceeded: 'Your ChatGPT plan has reached its usage limit for now. Em can answer again when the limit resets.',
  subscription_sharing_usage_unavailable: 'ChatGPT plan usage is not available right now. Try again in a moment.',
  subscription_sharing_user_not_eligible: 'This ChatGPT account cannot share its plan with apps. Check the plan, or your workspace settings.',
  subscription_sharing_invalid_user: 'Your ChatGPT sign-in is no longer valid. Sign in again in Settings → Em.',
}

/** `openai/gpt-4o` and `gpt-4o` are the same model here; a model from another provider is not one. */
export function gptModelId(id) {
  const bare = String(id || '').trim().replace(/^openai\//i, '')
  return /^(gpt-|chatgpt-|o[1-9])/i.test(bare) && !bare.includes('/') ? bare : ''
}

/** Not a model Em can talk with: pictures, sound, live voice, search-only or embeddings. */
const NOT_FOR_CHAT = /image|audio|realtime|transcribe|tts|whisper|embedding|search|moderation|dall-e/i
/** A dated snapshot (`gpt-6.1-terra-2026-10-01`); the plain name moves with OpenAI's updates, so it is preferred. */
const SNAPSHOT = /-\d{4}-\d{2}-\d{2}$/

/** `gpt-6.1-terra` → [6, 1]. Models with no version sort last. */
function versionOf(id) {
  const match = /^(?:gpt-|o)(\d+(?:\.\d+)*)/i.exec(gptModelId(id))
  return match ? match[1].split('.').map(Number) : []
}

function newerFirst(a, b) {
  const va = versionOf(a)
  const vb = versionOf(b)
  for (let i = 0; i < Math.max(va.length, vb.length); i += 1) {
    const diff = (vb[i] ?? -1) - (va[i] ?? -1)
    if (diff) return diff
  }
  return a.length - b.length
}

/** The account's chat models, newest first, plain names before dated snapshots. */
export function chatModelsNewestFirst(models = []) {
  const chat = models.filter((id) => gptModelId(id) && !NOT_FOR_CHAT.test(id))
  const plain = chat.filter((id) => !SNAPSHOT.test(id))
  return (plain.length ? plain : chat).sort(newerFirst)
}

/** The newest model of a tier (`terra`, `nano`…) on the account, or ''. */
export function newestOfTier(models, tier) {
  const pattern = new RegExp(`(^|[-.])${tier}($|[-.])`, 'i')
  return chatModelsNewestFirst(models).find((id) => pattern.test(id)) || ''
}

/**
 * The saved choice if it is a GPT model. Otherwise the account's newest Terra
 * model (OpenAI's quick everyday tier, what Em is tuned for), so a new Terra is
 * used as soon as the account lists it. With no Terra: the default if the
 * account has it, else its newest chat model. An empty list means the default.
 */
export function pickChatGptModel(saved, models = []) {
  const chosen = gptModelId(saved)
  if (chosen) return chosen
  if (!models.length) return DEFAULT_CHATGPT_MODEL
  return newestOfTier(models, 'terra')
    || (models.includes(DEFAULT_CHATGPT_MODEL) ? DEFAULT_CHATGPT_MODEL : '')
    || chatModelsNewestFirst(models)[0]
    || DEFAULT_CHATGPT_MODEL
}

/** A small, fast model for short helper jobs (the turn decision, the nod line, the answer check): the account's newest nano, then mini, then luna. */
export function pickChatGptDecisionModel(models = [], fallback = DEFAULT_CHATGPT_MODEL) {
  return newestOfTier(models, 'nano') || newestOfTier(models, 'mini') || newestOfTier(models, 'luna') || fallback
}

/**
 * Whether a GPT model takes a thinking effort (low, medium, high). OpenAI's
 * reasoning models do (the o-series and GPT-5 onward); older chat models
 * refuse the setting.
 */
export function takesReasoningEffort(model) {
  const id = gptModelId(model)
  return /^o[1-9]/i.test(id) || (versionOf(id)[0] ?? 0) >= 5
}

function inputPart(part) {
  if (typeof part === 'string') return { type: 'input_text', text: part }
  if (part?.type === 'image_url') {
    const image = part.image_url || part.imageUrl || {}
    return { type: 'input_image', image_url: typeof image === 'string' ? image : image.url }
  }
  return { type: 'input_text', text: String(part?.text ?? '') }
}

function inputContent(content) {
  if (Array.isArray(content)) return content.map(inputPart)
  return [{ type: 'input_text', text: String(content ?? '') }]
}

function plainText(content) {
  if (Array.isArray(content)) return content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('')
  return String(content ?? '')
}

/**
 * Chat messages → Responses `instructions` and `input`. The first system
 * message becomes the instructions; later ones stay in place as developer
 * notes. Tool calls and their results become their own items.
 */
export function toResponsesInput(messages = []) {
  let instructions = ''
  const input = []
  for (const message of messages) {
    if (message.role === 'system') {
      const text = plainText(message.content)
      if (!instructions && !input.length) instructions = text
      else if (text) input.push({ role: 'developer', content: [{ type: 'input_text', text }] })
      continue
    }
    if (message.role === 'tool') {
      const output = Array.isArray(message.content) ? message.content.map(inputPart) : String(message.content ?? '')
      input.push({ type: 'function_call_output', call_id: message.tool_call_id || message.toolCallId, output })
      continue
    }
    if (message.role === 'assistant') {
      const text = plainText(message.content)
      if (text) input.push({ role: 'assistant', content: [{ type: 'output_text', text }] })
      for (const call of message.tool_calls || message.toolCalls || []) {
        const args = call?.function?.arguments ?? call?.arguments ?? {}
        input.push({
          type: 'function_call',
          call_id: call.id,
          name: call?.function?.name ?? call.name,
          arguments: typeof args === 'string' ? args : JSON.stringify(args),
        })
      }
      continue
    }
    input.push({ role: 'user', content: inputContent(message.content) })
  }
  return { instructions, input }
}

export function toResponsesTools(tools = []) {
  return tools.map((tool) => {
    const fn = tool.function || tool
    return { type: 'function', name: fn.name, description: fn.description || '', parameters: fn.parameters || { type: 'object', properties: {} }, strict: false }
  })
}

function toResponsesToolChoice(choice) {
  if (!choice) return undefined
  if (typeof choice === 'string') return choice
  const name = choice.function?.name || choice.name
  return name ? { type: 'function', name } : undefined
}

function parseArguments(raw) {
  if (raw && typeof raw === 'object') return raw
  try { return JSON.parse(raw || '{}') } catch { return {} }
}

function planError(error, status, model) {
  const code = error?.code || ''
  const raw = error?.message || ''
  const busy = !PLAN_ERRORS[code] && /temporarily unavailable|try again later/i.test(raw)
  const plain = PLAN_ERRORS[code] || (busy ? 'OpenAI could not take the request on your ChatGPT plan just now. Send it again in a moment.' : '')
  const detail = raw || (status ? `HTTP ${status}` : 'the answer was cut short')
  const out = new Error(plain || `Model request failed (ChatGPT plan, model ${model}): ${detail}`)
  out.code = code
  out.detail = raw
  out.status = status || (code === 'subscription_sharing_usage_limit_exceeded' ? 429 : busy ? 503 : 502)
  return out
}

/**
 * Send one Responses request on the person's plan and read its stream to the
 * end. `body` is a Responses body; the plan's rules are applied here (streamed,
 * not stored, no sampling or length settings). Resolves the answer text, the
 * tool calls, the token counts and the finished response object.
 */
export async function runPlanResponse({ accessToken, body, signal, onContent, fetchImpl = fetch, retryWaitsMs = RETRY_WAITS_MS }) {
  // OpenAI sometimes answers "temporarily unavailable" for a moment. Try again
  // quietly, but only while nothing of the answer has been shown yet.
  let shown = false
  const forward = (piece) => {
    shown = true
    onContent?.(piece)
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await attemptPlanResponse({ accessToken, body, signal, onContent: forward, fetchImpl })
    } catch (error) {
      if (shown || signal?.aborted || !isPassing(error) || attempt >= retryWaitsMs.length) throw error
      await new Promise((resolve) => setTimeout(resolve, retryWaitsMs[attempt]))
    }
  }
}

/** A failure that is likely gone in a moment: OpenAI's side is busy, not a limit or a refusal. */
function isPassing(error) {
  if (error?.code === 'subscription_sharing_usage_limit_exceeded') return false
  if (error?.code === 'subscription_sharing_usage_unavailable') return true
  if ([500, 502, 503, 504].includes(error?.status)) return true
  return /temporarily unavailable|try again later|overloaded/i.test(String(error?.detail || error?.message || ''))
}

async function attemptPlanResponse({ accessToken, body, signal, onContent, fetchImpl }) {
  const {
    temperature: _temperature, top_p: _topP, max_output_tokens: _maxOutput, metadata: _metadata,
    user: _user, previous_response_id: _previous, ...allowed
  } = body
  const model = allowed.model
  const timer = quietTimeout(quietLimitFor(allowed))
  try {
    return await readPlanResponse({ accessToken, allowed, model, timer, signal, onContent, fetchImpl })
  } finally {
    timer.done()
  }
}

async function readPlanResponse({ accessToken, allowed, model, timer, signal, onContent, fetchImpl }) {
  const res = await fetchImpl(CHATGPT_RESPONSES_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${accessToken}` },
    signal: signal ? AbortSignal.any([signal, timer.signal]) : timer.signal,
    body: JSON.stringify({ ...allowed, store: false, stream: true }),
  })
  timer.heard()
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw planError(data.error, res.status, model)
  }

  let content = ''
  let usage = null
  let finished = null
  let failure = null
  const calls = []
  const take = (line) => {
    if (!line.startsWith('data:')) return
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') return
    let event
    try { event = JSON.parse(data) } catch { return }
    if (event.type === 'response.output_text.delta' && typeof event.delta === 'string' && event.delta) {
      content += event.delta
      onContent?.(event.delta)
    } else if (event.type === 'response.output_item.done' && event.item?.type === 'function_call') {
      calls.push({ id: event.item.call_id || event.item.id, name: event.item.name, arguments: parseArguments(event.item.arguments) })
    } else if (event.type === 'response.completed') {
      finished = event.response || {}
      const counted = finished.usage
      if (counted) {
        usage = {
          prompt_tokens: counted.input_tokens ?? null,
          completion_tokens: counted.output_tokens ?? null,
          total_tokens: counted.total_tokens ?? null,
          ...(counted.input_tokens_details?.cached_tokens != null
            ? { prompt_tokens_details: { cached_tokens: counted.input_tokens_details.cached_tokens } } : {}),
        }
      }
    } else if (event.type === 'response.failed' || event.type === 'response.incomplete') {
      failure = event.response?.error || { message: event.response?.incomplete_details?.reason || 'the answer was cut short' }
    } else if (event.type === 'error') {
      failure = event.error || event
    }
  }

  const decoder = new TextDecoder()
  let buffer = ''
  for await (const bytes of res.body) {
    timer.heard()
    buffer += decoder.decode(bytes, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop()
    for (const line of lines) take(line.trim())
  }
  take(buffer.trim())

  if (failure) throw planError(failure, 0, model)
  if (!finished) throw planError(null, 0, model)
  return { content, toolCalls: calls, usage, response: finished }
}

/**
 * One streamed chat turn on the person's plan, from chat-shaped messages.
 * `onContent` gets each piece of the answer as it arrives. Resolves the whole
 * answer, the tool calls and the token counts (named the way the rest of A6
 * counts them).
 */
export async function streamChatGptResponse({
  accessToken, model, messages, tools, toolChoice, reasoningEffort, json = false, signal, onContent, fetchImpl = fetch,
}) {
  const { instructions, input } = toResponsesInput(messages)
  // OpenAI takes a JSON reply format only when a message in `input` says "JSON";
  // the instructions do not count. Jobs often ask for it in their system prompt alone.
  if (json && !/json/i.test(JSON.stringify(input))) {
    input.push({ role: 'developer', content: [{ type: 'input_text', text: 'Reply with a JSON object.' }] })
  }
  const sentTools = tools?.length ? toResponsesTools(tools) : undefined
  const { content, toolCalls, usage } = await runPlanResponse({
    accessToken,
    signal,
    onContent,
    fetchImpl,
    body: {
      model,
      ...(instructions ? { instructions } : {}),
      input,
      tools: sentTools,
      tool_choice: sentTools ? toResponsesToolChoice(toolChoice) : undefined,
      reasoning: reasoningEffort ? { effort: reasoningEffort } : undefined,
      text: json ? { format: { type: 'json_object' } } : undefined,
    },
  })
  return { content, toolCalls, usage }
}

/**
 * A `fetch` for helpers that send one chat completions request and read
 * `choices[0].message.content` (picture captions, dictation cleanup, memory
 * notes, the turn decision). For a ChatGPT-plan target the request is sent as
 * a response on the plan and the answer comes back in the shape they expect.
 * Any other target gets the plain `fetchImpl`.
 */
export function chatFetchForTarget(target, fetchImpl = fetch) {
  if (target?.kind !== 'chatgpt') return fetchImpl
  return async (_url, init = {}) => {
    const body = JSON.parse(init.body || '{}')
    const reply = (status, payload) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
    try {
      const result = await streamChatGptResponse({
        accessToken: target.apiKey,
        model: body.model || target.model,
        messages: body.messages || [],
        reasoningEffort: body.reasoning_effort,
        json: body.response_format?.type === 'json_object',
        signal: init.signal,
        fetchImpl,
      })
      return reply(200, { choices: [{ message: { role: 'assistant', content: result.content }, finish_reason: 'stop' }], usage: result.usage })
    } catch (error) {
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw error
      return reply(error.status >= 400 ? error.status : 502, { error: { message: error.message, code: error.code || null } })
    }
  }
}
