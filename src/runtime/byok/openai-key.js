/**
 * Em on the person's own OpenAI API key (Settings → Em → OpenAI key).
 *
 * An API key reaches the same OpenAI Responses API that a ChatGPT sign-in
 * does, with none of a plan's limits. So it rides the same road: the
 * conversation, the helper jobs (byok/chatgpt-gateway.js) and the turn
 * decision (byok/chatgpt-decisions.js) all run on it unchanged. Two things a
 * plan cannot do, an API key can, and they are here:
 *
 * - Making images: OpenAI's Images API (`generations`, or `edits` when the
 *   job hands over reference pictures).
 * - The fast turn decision: OpenAI's Decisions API takes an API key, so Jev's
 *   job runs there instead of on OpenRouter.
 *
 * On this provider nothing goes to OpenRouter, even when an OpenRouter key is
 * also saved.
 */

export const OPENAI_MODELS_URL = 'https://api.openai.com/v1/models'
export const OPENAI_IMAGES_URL = 'https://api.openai.com/v1/images'
/** OpenAI's own name for the image model the jobs ask OpenRouter for as `openai/gpt-…-image-…`. */
export const OPENAI_IMAGE_MODEL = 'gpt-image-2'

/** What an OpenAI key looks like. Checked so a pasted OpenRouter key is not saved here by mistake. */
export function looksLikeOpenAiKey(value) {
  const key = String(value || '').trim()
  return /^sk-/.test(key) && !/^sk-or-/.test(key)
}

/**
 * The models this key may use, best effort. An empty list means "use the
 * defaults". Only model ids, nothing else, is kept.
 */
export async function listOpenAiKeyModels(apiKey, fetchImpl = fetch) {
  if (!apiKey) return []
  try {
    const res = await fetchImpl(OPENAI_MODELS_URL, {
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) return []
    const body = await res.json()
    return (Array.isArray(body?.data) ? body.data : [])
      .map((model) => (typeof model?.id === 'string' ? model.id : ''))
      .filter((id) => /^(gpt-|chatgpt-|o[1-9])/i.test(id))
      .slice(0, 80)
  } catch {
    return []
  }
}

const MODELS_FRESH_MS = 6 * 60 * 60_000
/** API key → { models, at, pending }: when this run of A6 last asked OpenAI which models the key has. */
const checked = new Map()

/**
 * The key's models, asked again at A6's start and every six hours, so a model
 * OpenAI adds is picked up without saving the key again. Falls back to the
 * list saved with the key when OpenAI cannot be reached.
 */
export async function freshOpenAiKeyModels(apiKey, saved = [], fetchImpl = fetch, now = Date.now()) {
  if (!apiKey) return saved
  let entry = checked.get(apiKey)
  if (!entry || (!entry.pending && now - entry.at > MODELS_FRESH_MS)) {
    entry = { models: entry?.models || saved, at: now, pending: null }
    entry.pending = listOpenAiKeyModels(apiKey, fetchImpl).then((models) => {
      if (models.length) entry.models = models
      entry.pending = null
    })
    checked.set(apiKey, entry)
  }
  if (entry.pending) await entry.pending
  return entry.models.length ? entry.models : saved
}

/**
 * The key in the shape the rest of the runtime reads for an OpenAI sign-in
 * (`keys.chatgpt`). `via: 'api-key'` tells the few places that care (images,
 * Settings) that this is a key, not a plan.
 */
export function openAiKeySession(apiKey, models = []) {
  return { signedIn: false, accessToken: apiKey, email: '', models, problem: '', via: 'api-key' }
}

/** An aspect ratio such as "16:9" → one of the sizes the Images API takes. */
export function imageSizeFor(aspectRatio) {
  const [w, h] = String(aspectRatio || '1:1').split(':').map(Number)
  if (!(w > 0 && h > 0) || Math.abs(w / h - 1) < 0.15) return '1024x1024'
  return w > h ? '1536x1024' : '1024x1536'
}

function dataUrlToBlob(url) {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(String(url || ''))
  if (!match) return null
  return new Blob([Buffer.from(match[2], 'base64')], { type: match[1] })
}

async function pictureBlob(url, fetchImpl) {
  const inline = dataUrlToBlob(url)
  if (inline) return inline
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(`Could not read a reference picture (HTTP ${res.status})`)
  return res.blob()
}

/** The prompt and reference pictures of an image job written for OpenRouter (chat or images route). */
export function imageJobParts(path, body = {}) {
  if (path === '/api/v1/images') {
    const refs = (Array.isArray(body.input_references) ? body.input_references : [])
      .map((ref) => ref?.image_url?.url || ref?.image_url || '')
      .filter((url) => typeof url === 'string' && url)
    return { prompt: String(body.prompt || ''), refs, aspectRatio: body.aspect_ratio, quality: body.quality }
  }
  const user = [...(body.messages || [])].reverse().find((message) => message?.role === 'user')
  const content = Array.isArray(user?.content) ? user.content : [{ type: 'text', text: String(user?.content || '') }]
  return {
    prompt: content.filter((part) => part?.type === 'text').map((part) => part.text).join('\n'),
    refs: content.filter((part) => part?.type === 'image_url').map((part) => part.image_url?.url || part.image_url).filter(Boolean),
    aspectRatio: body.image_config?.aspect_ratio,
  }
}

/**
 * Make one picture with OpenAI's Images API. Returns a data URL.
 * With reference pictures it uses `edits` (they go up as files); without, `generations`.
 */
export async function makeOpenAiImage({ apiKey, prompt, refs = [], aspectRatio, quality, model = OPENAI_IMAGE_MODEL, signal, fetchImpl = fetch }) {
  const job = { model, prompt, size: imageSizeFor(aspectRatio), ...(quality ? { quality } : {}) }
  const headers = { authorization: `Bearer ${apiKey}` }
  const res = refs.length
    ? await fetchImpl(`${OPENAI_IMAGES_URL}/edits`, { method: 'POST', headers, body: await editForm(job, refs, fetchImpl), signal })
    : await fetchImpl(`${OPENAI_IMAGES_URL}/generations`, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(job), signal,
    })
  return imageFromAnswer(res, model)
}

/** An `edits` request: the job's fields plus the reference pictures as files. */
async function editForm(job, refs, fetchImpl) {
  const form = new FormData()
  for (const [name, value] of Object.entries(job)) form.set(name, value)
  for (const [i, url] of refs.slice(0, 8).entries()) {
    const blob = await pictureBlob(url, fetchImpl)
    form.append('image[]', blob, `reference-${i + 1}.${(blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`)
  }
  return form
}

/** The picture in an Images API answer, as a data URL; a plain error when there is none. */
async function imageFromAnswer(res, model) {
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const error = new Error(`OpenAI images ${res.status}: ${String(data?.error?.message || '').slice(0, 240)}`)
    error.status = res.status
    error.code = data?.error?.code || 'openai_images'
    throw error
  }
  const b64 = data?.data?.[0]?.b64_json
  if (!b64) throw new Error(`No image in the OpenAI images answer (${model})`)
  return `data:image/${data.output_format || 'png'};base64,${b64}`
}
