/**
 * Em's helper work on a ChatGPT sign-in.
 *
 * Besides the conversation, Em has about twenty small jobs written against
 * OpenRouter: the nod line, the answer check, web search and research
 * reports, deep image reads, layout and style reviews, meeting notes. Each
 * one posts to OpenRouter's chat completions or responses endpoint with the
 * person's OpenRouter key.
 *
 * A person who signed in with ChatGPT has no such key. Their helper jobs get
 * a stand-in key instead (`helperKeyFor`). A request to OpenRouter that
 * carries a stand-in key never leaves for OpenRouter: it is rewritten here as
 * a Responses request on the person's plan, and the answer is handed back in
 * the shape the job expects. Requests with any other key pass through
 * untouched.
 *
 * A plan cannot make images (OpenAI does not offer image generation on
 * plan-paid requests). Those requests go to OpenRouter when the person also
 * saved an OpenRouter key, and are refused with a plain reason when not.
 *
 * An OpenAI API key (byok/openai-key.js) rides this same road, and it can make
 * images: those go to OpenAI's Images API instead (`signIn.imagesKey`).
 */
import { randomUUID } from 'node:crypto'
import { gptModelId, runPlanResponse, streamChatGptResponse } from './chatgpt-responses.js'
import { imageJobParts, makeOpenAiImage } from './openai-key.js'

const STAND_IN_PREFIX = 'a6-chatgpt-plan.'
/** Stand-in key → how to get that vault's sign-in and models right now. */
const signIns = new Map()
const keyByVault = new Map()
let wrapped = null

/** OpenRouter models that mean "small and quick". They map to the plan's small GPT. */
const SMALL_MODEL = /[-/.:](lite|mini|nano|haiku|oss)\b|gemma|budget/i
const NO_IMAGES = 'Making images is not available on a ChatGPT plan. Add an OpenRouter key in Settings → Em to make images.'

export function isHelperStandInKey(key) {
  return typeof key === 'string' && signIns.has(key)
}

/**
 * The key Em's helper jobs use for this vault while the person is signed in
 * with ChatGPT. `resolve()` returns `{ accessToken, mainModel, smallModel }`
 * as they are now (the token is renewed hourly).
 */
export function helperKeyFor(vaultId, resolve) {
  let key = keyByVault.get(vaultId)
  if (!key) {
    key = `${STAND_IN_PREFIX}${randomUUID()}`
    keyByVault.set(vaultId, key)
  }
  signIns.set(key, resolve)
  install()
  return key
}

function install() {
  if (wrapped && globalThis.fetch === wrapped) return
  const direct = globalThis.fetch
  wrapped = function planAwareFetch(input, init) {
    const url = typeof input === 'string' ? input : input?.url ? input.url : String(input)
    if (!url.startsWith('https://openrouter.ai/')) return direct(input, init)
    const headers = new Headers(init?.headers || (typeof input === 'object' ? input?.headers : undefined) || {})
    const key = (headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
    if (!signIns.has(key)) return direct(input, init)
    return answerOnPlan(new URL(url).pathname, init, signIns.get(key), direct)
  }
  globalThis.fetch = wrapped
}

function reply(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

function refuse(status, message, code = 'chatgpt_plan') {
  return reply(status, { error: { message, code } })
}

/** The plan's model for a job written against an OpenRouter model. */
export function planModelFor(requested, { mainModel, smallModel, models = [] }) {
  const gpt = gptModelId(requested)
  if (gpt && (!models.length || models.includes(gpt))) return gpt
  return SMALL_MODEL.test(String(requested || '')) ? (smallModel || mainModel) : mainModel
}

/**
 * The plan route takes `input` as a list of messages, and has no system role.
 * Jobs written for OpenRouter send a plain string, or system-role items.
 */
export function planInput(input) {
  if (typeof input === 'string') return [{ role: 'user', content: [{ type: 'input_text', text: input }] }]
  if (!Array.isArray(input)) return input
  return input.map((item) => (item?.role === 'system' ? { ...item, role: 'developer' } : item))
}

/** One line in the runtime log when a helper job fails on the plan: which job route, model and OpenAI's reason. No content. */
function note(path, model, error, outcome = 'failed') {
  console.warn(`[chatgpt-plan] ${path} (${model}) ${outcome}: ${error?.status || ''} ${error?.code || ''} ${String(error?.detail || error?.message || '').slice(0, 200)}`.trim())
}

function wantsImages(body) {
  return (Array.isArray(body.modalities) && body.modalities.includes('image')) || /image-|imagen|-image|flux|dall-e/i.test(String(body.model || ''))
}

/** An image job on the person's OpenAI key, answered in the shape the job reads from OpenRouter. */
async function imageOnOpenAi(path, body, apiKey, signal, direct) {
  const parts = imageJobParts(path, body)
  const dataUrl = await makeOpenAiImage({ apiKey, ...parts, signal, fetchImpl: direct })
  if (path === '/api/v1/images') {
    const [, mediaType, b64] = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl)
    return reply(200, { data: [{ b64_json: b64, media_type: mediaType }] })
  }
  return reply(200, {
    id: `chatcmpl-${randomUUID()}`,
    object: 'chat.completion',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '', images: [{ type: 'image_url', image_url: { url: dataUrl } }] } }],
  })
}

/**
 * An image job. An OpenAI key makes it on OpenAI. A plan cannot make images;
 * a saved OpenRouter key can, so the request goes there as written.
 */
async function answerImages(path, body, init, signIn, direct) {
  if (signIn.imagesKey) return imageOnOpenAi(path, body, signIn.imagesKey, init.signal, direct)
  if (!signIn.openRouterKey) return refuse(400, NO_IMAGES, 'chatgpt_plan_no_images')
  const headers = new Headers(init.headers || {})
  headers.set('authorization', `Bearer ${signIn.openRouterKey}`)
  return direct(`https://openrouter.ai${path}`, { ...init, headers })
}

async function answerOnPlan(path, init = {}, resolve, direct) {
  let body
  try { body = JSON.parse(init.body || '{}') } catch { return refuse(400, 'The request was not JSON.') }
  const signIn = await resolve().catch(() => null)
  if (!signIn?.accessToken) return refuse(401, 'Your ChatGPT sign-in is not active. Sign in again in Settings → Em.')
  const model = planModelFor(body.model, signIn)

  try {
    if (path === '/api/v1/images' || wantsImages(body)) return await answerImages(path, body, init, signIn, direct)

    if (path === '/api/v1/chat/completions') {
      const result = await streamChatGptResponse({
        accessToken: signIn.accessToken,
        model,
        messages: body.messages || [],
        tools: body.tools,
        toolChoice: body.tool_choice,
        reasoningEffort: typeof body.reasoning?.effort === 'string' && body.reasoning.effort !== 'minimal' ? body.reasoning.effort : undefined,
        json: body.response_format?.type === 'json_object' || body.response_format?.type === 'json_schema',
        signal: init.signal,
        fetchImpl: direct,
      })
      const toolCalls = result.toolCalls.map((call) => ({
        id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) },
      }))
      return reply(200, {
        id: `chatcmpl-${randomUUID()}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{
          index: 0,
          finish_reason: toolCalls.length ? 'tool_calls' : 'stop',
          message: { role: 'assistant', content: result.content, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
        }],
        usage: result.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      })
    }

    if (path === '/api/v1/responses') {
      // OpenRouter's web plugin is OpenAI's web search tool on a plan.
      const { plugins, ...rest } = body
      const searches = Array.isArray(plugins) && plugins.some((plugin) => plugin?.id === 'web')
      const tools = [...(Array.isArray(rest.tools) ? rest.tools : []), ...(searches ? [{ type: 'web_search' }] : [])]
      let result
      try {
        result = await runPlanResponse({
          accessToken: signIn.accessToken,
          signal: init.signal,
          fetchImpl: direct,
          body: { ...rest, model, input: planInput(rest.input), ...(tools.length ? { tools } : {}) },
        })
      } catch (error) {
        // An account whose plan does not allow web search can still search with a saved OpenRouter key.
        const refused = error.status >= 400 && error.status < 500 && error.status !== 429
        if (!searches || !refused || !signIn.openRouterKey) throw error
        note(path, model, error, 'sent to OpenRouter instead')
        const headers = new Headers(init.headers || {})
        headers.set('authorization', `Bearer ${signIn.openRouterKey}`)
        return direct(`https://openrouter.ai${path}`, { ...init, headers })
      }
      const finished = result.response
      // Jobs read `output[].content[].text`; make sure the prose is there even if the final event was thin.
      const hasMessage = Array.isArray(finished.output) && finished.output.some((item) => item?.type === 'message')
      return reply(200, hasMessage ? finished : {
        ...finished,
        output: [...(Array.isArray(finished.output) ? finished.output : []), { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: result.content, annotations: [] }] }],
      })
    }

    return refuse(404, 'This is not available on a ChatGPT plan.')
  } catch (error) {
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw error
    note(path, model, error)
    return refuse(error.status >= 400 ? error.status : 502, error.message, error.code || 'chatgpt_plan')
  }
}
