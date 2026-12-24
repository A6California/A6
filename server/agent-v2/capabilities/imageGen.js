/**
 * OpenRouter image generation + Vercel Blob upload.
 * Used by the create_canvas_image compound skill.
 *
 * Two paths:
 *   generate — text-to-image (optional style reference via chat modalities)
 *   compose  — identity-preserving photo compositing via OpenRouter Image API
 *              (`input_references`, up to 16). OpenRouter has no mask parameter,
 *              so a supplied mask is skipped with a `mask_unsupported` warning.
 *
 * Model cascade (OpenRouter, unified billing):
 *   1. openai/gpt-5.4-image-2  — latest ChatGPT Image (primary)
 *   2. openai/gpt-5-image      — ChatGPT Image fallback
 *   3. google/gemini-3.1-flash-image-preview — fast Gemini fallback (generate only)
 *
 * Defaults live in server/agent/shared/a6ModelRegistry.js (roles imagePrimary/Secondary/Fallback).
 * Override via IMAGE_MODEL_PRIMARY / IMAGE_MODEL_SECONDARY / IMAGE_MODEL_FALLBACK.
 */

import process from 'node:process'
import { resolveA6Model } from '../../agent/shared/a6ModelRegistry.js'
import { putAsset } from '../../../src/vault/assets.js'

const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions'
const OPENROUTER_IMAGES_URL = 'https://openrouter.ai/api/v1/images'

const MAX_COMPOSE_SOURCES = 16

// Gemini models accept image_config sizes; OpenAI image models use aspect_ratio only
const MODEL_CONFIGS = [
  { model: () => resolveA6Model('imagePrimary'), imageSize: null, compose: true },
  { model: () => resolveA6Model('imageSecondary'), imageSize: null, compose: true },
  { model: () => resolveA6Model('imageFallback'), imageSize: '1K', compose: false },
]

export const ASPECT_RATIO_MAP = {
  square:    { ratio: '1:1',   w: 600,  h: 600 },
  landscape: { ratio: '16:9',  w: 960,  h: 540 },
  portrait:  { ratio: '9:16',  w: 540,  h: 960 },
  wide:      { ratio: '3:2',   w: 900,  h: 600 },
}

/** Ratios a study can take, so it keeps the framing of the picture it studies. */
const STUDY_RATIOS = [[1, 1], [3, 2], [2, 3], [4, 3], [3, 4], [16, 9], [9, 16]]

/**
 * The frame for a study of a picture `w` by `h`: the nearest ratio the image
 * model draws, and a canvas size of that ratio as tall as the picture.
 */
export function studyFrame(w, h) {
  const width = Number(w) > 0 ? Number(w) : 600
  const height = Number(h) > 0 ? Number(h) : 600
  const apart = ([a, b]) => Math.abs(Math.log((a / b) / (width / height)))
  const [a, b] = STUDY_RATIOS.reduce((best, r) => (apart(r) < apart(best) ? r : best))
  return { ratio: `${a}:${b}`, w: Math.round(height * a / b), h: Math.round(height) }
}

/**
 * The brief for a study: the same picture, redrawn in the look the brief asks
 * for. Unlike a compose, nothing moves to a new scene.
 */
export function buildStudyPrompt(userPrompt) {
  return [
    'Image 1 is the picture to redraw. Redraw this same picture in the look the brief describes.',
    'Keep its framing, pose, proportions and the likeness of every face exactly as they are. Add nothing and move nothing.',
    `Brief:\n${String(userPrompt || '').trim()}`,
  ].join('\n\n')
}

/**
 * Build a GPT Image multi-reference prompt that separates identity vs style.
 * Follows OpenAI cookbook guidance: label each input by index + role, and
 * state explicit preserve vs change constraints.
 *
 * @param {{
 *   userPrompt: string,
 *   identityCount?: number,
 *   hasStyleReference?: boolean,
 *   preserveSubjects?: boolean,
 * }} opts
 * @returns {string}
 */
export function buildComposePrompt({
  userPrompt,
  identityCount = 1,
  hasStyleReference = false,
  preserveSubjects = true,
}) {
  const brief = String(userPrompt || '').trim()
  const nId = Math.max(0, Math.floor(Number(identityCount) || 0))
  const roles = []
  for (let i = 0; i < nId; i++) {
    const idx = i + 1
    roles.push(
      `Image ${idx}: IDENTITY photograph — real person/subject whose likeness must stay recognizable. `
      + `Use this as a compositing source, not a mood board.`,
    )
  }
  if (hasStyleReference) {
    const styleIdx = nId + 1
    roles.push(
      `Image ${styleIdx}: STYLE / LAYOUT reference — borrow palette, typography, composition, and art direction only. `
      + `Do NOT copy people, faces, or identity from this image.`,
    )
  }

  const identityRefs = nId === 1
    ? 'Image 1'
    : Array.from({ length: nId }, (_, i) => `Image ${i + 1}`).join(', ')

  const preserveBlock = preserveSubjects
    ? [
        'Constraints — PRESERVE from identity image(s):',
        `- Exact face(s), facial geometry, skin tone, hair, age appearance, and recognizable likeness from ${identityRefs}.`,
        '- Do not invent different people, swap children, beautify, age-shift, or reinterpret faces.',
        '- Treat identity photos as pixel-level subjects to transplant into the new scene.',
        '',
        'Constraints — CHANGE / CREATE from the brief (and style reference if provided):',
        '- Scene layout, background, card/template design, typography, props, and overall art direction.',
        '- Adapt lighting and shadows so identity subjects sit naturally in the new scene.',
        '- If a style/layout reference is present: apply its look — not its people.',
      ].join('\n')
    : [
        'Constraints:',
        '- Identity photos may be stylized; still prefer recognizable continuity of subjects when possible.',
        '- Style/layout reference (if present) guides palette and composition only.',
      ].join('\n')

  const task = nId > 0
    ? `Task: Composite the subject(s) from ${identityRefs} into the target scene described below.`
      + (hasStyleReference
        ? ` Use Image ${nId + 1} only for style/layout inspiration.`
        : '')
    : 'Task: Generate the scene described below, using any attached references as guided by their roles.'

  return [
    roles.length ? `Input image roles:\n${roles.map((r) => `- ${r}`).join('\n')}` : null,
    task,
    preserveBlock,
    brief ? `Creative brief:\n${brief}` : null,
    'Output one coherent photorealistic (or brief-matched) image. No watermark.',
  ].filter(Boolean).join('\n\n')
}

/**
 * Coerce model-supplied sourceShapeIds into a string[].
 * LLMs often send a JSON-encoded array string: '["image-abc"]' instead of ["image-abc"].
 *
 * @param {unknown} raw
 * @returns {string[]}
 */
export function normalizeSourceShapeIds(raw) {
  if (Array.isArray(raw)) {
    return raw
      .map((id) => (typeof id === 'string' ? id.trim() : ''))
      .filter(Boolean)
      .slice(0, MAX_COMPOSE_SOURCES)
  }
  if (typeof raw !== 'string') return []
  const trimmed = raw.trim()
  if (!trimmed) return []
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) return normalizeSourceShapeIds(parsed)
    } catch {
      /* fall through */
    }
  }
  if (trimmed.includes(',')) {
    return trimmed.split(',').map((s) => s.trim()).filter(Boolean).slice(0, MAX_COMPOSE_SOURCES)
  }
  return [trimmed]
}

/**
 * Resolve a canvas image shape to a usable HTTPS/data URL for model input.
 * buildStoreState strips large data: URLs to "[image]" and stashes the original
 * in storeState.imageSources — same contract as see_image / find_image_visual_anchors.
 *
 * Also tolerates Tldraw-style `shape:` prefixes and suffix matches when the model
 * hallucinates the wrong id form (native ids are `image-<nanoid>`).
 *
 * @param {{ shapes?: Record<string, any>, imageSources?: Record<string, string> } | null | undefined} storeState
 * @param {string} shapeId
 * @returns {string|null}
 */
export function resolveCanvasImageUrl(storeState, shapeId) {
  if (!shapeId || typeof shapeId !== 'string' || !storeState) return null
  const id = shapeId.trim()
  if (!id) return null

  const candidates = [id, id.startsWith('shape:') ? id.slice(6) : `shape:${id}`]
  for (const candidate of candidates) {
    const url = usableUrlOf(storeState, candidate, storeState.shapes?.[candidate])
    if (url) return url
  }

  const fuzzy = imageShapeLike(storeState, id.replace(/^shape:/, ''))
  return fuzzy ? usableUrlOf(storeState, fuzzy.id, fuzzy) : null
}

/** A picture's usable address: the one kept aside for it first, then the shape's own. */
function usableUrlOf(storeState, id, shape) {
  const fromSources = storeState.imageSources?.[id]
  if (isUsableImageUrl(fromSources)) return fromSources
  const raw = shape?.props?.src || shape?.props?.dataUrl || null
  return isUsableImageUrl(raw) ? raw : null
}

/** The picture whose id is `bare`, ends with it, or holds it (six letters or more). */
function imageShapeLike(storeState, bare) {
  const matches = (id) => id === bare || id.endsWith(bare) || (bare.length >= 6 && id.includes(bare))
  return Object.values(storeState.shapes || {}).find((s) => Boolean(s?.id) && s.type === 'image' && matches(s.id)) || null
}

/** @param {unknown} url */
export function isUsableImageUrl(url) {
  if (typeof url !== 'string') return false
  const trimmed = url.trim()
  if (!trimmed) return false
  if (trimmed === '[image]' || trimmed === '[inline-image]') return false
  return trimmed.startsWith('data:image/') || trimmed.startsWith('a6-asset://') || /^https?:\/\//i.test(trimmed)
}

/**
 * Generate an image from a text prompt, upload to Vercel Blob, return public URL.
 *
 * When a reference image is supplied, it is sent as a true Image API
 * `input_references` element (not chat multimodal style context).
 *
 * @param {{ prompt, aspectRatio?, referenceImageDataUrl?, userId?, surfaceId? }} opts
 * @returns {{ url, modelUsed, w, h, aspectRatio, mode, transport, inputReferenceCount }}
 */
export async function generateAndUploadImage({
  prompt,
  aspectRatio = 'square',
  referenceImageDataUrl = null,
  userId = 'anon',
  surfaceId = 'canvas',
  apiKey = process.env.OPENROUTER_API_KEY,
  vaultRoot,
}) {
  if (!apiKey) throw new Error('OPENROUTER_API_KEY not configured')

  const ar = ASPECT_RATIO_MAP[aspectRatio] ?? ASPECT_RATIO_MAP.square
  const refs = normalizeSourceUrls(referenceImageDataUrl ? [referenceImageDataUrl] : [])

  let dataUrl
  let modelUsed
  let transport = 'chat'
  if (refs.length) {
    // Style-only reference via Image API — label roles so GPT Image does not treat
    // the photo as an identity lock (compose mode is for that).
    const stylePrompt = [
      'Input image roles:',
      ...refs.map((_, i) =>
        `- Image ${i + 1}: STYLE / INSPIRATION reference — match mood, palette, medium, and composition cues. `
        + `Do not preserve or copy specific faces/identity from this image unless the brief explicitly requires it.`,
      ),
      '',
      'Task: Generate a new image guided by the style reference(s) and the brief below.',
      '',
      `Creative brief:\n${String(prompt || '').trim()}`,
    ].join('\n')
    const composed = await tryComposeCascade(apiKey, stylePrompt, ar.ratio, refs, 'auto')
    dataUrl = composed.dataUrl
    modelUsed = composed.modelUsed
    transport = 'images-api'
  } else {
    const generated = await tryGenerateCascade(apiKey, prompt, ar.ratio, null)
    dataUrl = generated.dataUrl
    modelUsed = generated.modelUsed
  }

  const url = await uploadDataUrl(dataUrl, vaultRoot)
  return {
    url,
    modelUsed,
    w: ar.w,
    h: ar.h,
    aspectRatio,
    mode: 'generate',
    transport,
    inputReferenceCount: refs.length,
  }
}

/**
 * Compose a new scene from real photo inputs (identity-preserving).
 *
 * Uses OpenRouter Image API with input_references (high-fidelity for GPT Image 2).
 *
 * Identity URLs are listed first; optional styleImageUrl is appended last and labeled
 * as style/layout-only in the prompt (OpenAI multi-image role pattern).
 *
 * @param {{
 *   prompt: string,
 *   aspectRatio?: string,
 *   sourceImageUrls?: string[],
 *   styleImageUrl?: string|null,
 *   maskImageUrl?: string|null,
 *   preserveSubjects?: boolean,
 *   userId?: string,
 *   surfaceId?: string,
 * }} opts
 * @returns {{ url, modelUsed, w, h, aspectRatio, mode, maskApplied, warnings?, composePrompt? }}
 */
export async function composeAndUploadImage({
  prompt,
  aspectRatio = 'square',
  sourceImageUrls = [],
  styleImageUrl = null,
  maskImageUrl = null,
  preserveSubjects = true,
  study = null,
  userId = 'anon',
  surfaceId = 'canvas',
  apiKey = process.env.OPENROUTER_API_KEY,
  vaultRoot,
}) {
  const { identityUrls, styleUrl, sources } = composeSources(sourceImageUrls, styleImageUrl)
  const { ar, composePrompt, quality } = composeBrief({ prompt, aspectRatio, study, preserveSubjects, identityCount: identityUrls.length, hasStyleReference: Boolean(styleUrl) })

  const warnings = maskImageUrl ? ['mask_unsupported'] : []
  const maskApplied = false

  if (!apiKey) throw new Error('OPENROUTER_API_KEY not configured')
  const { dataUrl, modelUsed } = await tryComposeCascade(apiKey, composePrompt, ar.ratio, sources, quality)

  const url = await uploadDataUrl(dataUrl, vaultRoot)
  console.log(
    `[imageGen] compose done model=${modelUsed} identity=${identityUrls.length} style=${styleUrl ? 1 : 0} maskApplied=${maskApplied}`
    + (warnings.length ? ` warnings=${warnings.join('|')}` : ''),
  )
  return {
    url,
    modelUsed,
    w: ar.w,
    h: ar.h,
    aspectRatio,
    mode: 'compose',
    transport: 'images-api',
    inputReferenceCount: sources.length,
    identityCount: identityUrls.length,
    hasStyleReference: Boolean(styleUrl),
    maskApplied,
    composePrompt,
    ...(warnings.length ? { warnings } : {}),
  }
}

/** The pictures a compose works from: the ones whose subjects it keeps, then the style picture last. */
function composeSources(sourceImageUrls, styleImageUrl) {
  const identityUrls = normalizeSourceUrls(sourceImageUrls)
  if (!identityUrls.length) {
    throw new Error('compose mode requires at least one source image')
  }
  const styleUrl = isUsableImageUrl(styleImageUrl) ? String(styleImageUrl).trim() : null
  return { identityUrls, styleUrl, sources: styleUrl ? [...identityUrls, styleUrl] : identityUrls }
}

/** What a compose asks the model for: the frame, the brief and how much care. A study is cheap and keeps the picture's own frame. */
function composeBrief({ prompt, aspectRatio, study, preserveSubjects, identityCount, hasStyleReference }) {
  if (study) return { ar: study, composePrompt: buildStudyPrompt(prompt), quality: 'low' }
  return {
    ar: ASPECT_RATIO_MAP[aspectRatio] ?? ASPECT_RATIO_MAP.square,
    composePrompt: buildComposePrompt({ userPrompt: prompt, identityCount, hasStyleReference, preserveSubjects }),
    quality: preserveSubjects ? 'high' : 'auto',
  }
}

/** @param {unknown} urls */
export function normalizeSourceUrls(urls) {
  if (!Array.isArray(urls)) return []
  const out = []
  for (const u of urls) {
    if (typeof u !== 'string') continue
    const trimmed = u.trim()
    if (!trimmed) continue
    out.push(trimmed)
    if (out.length >= MAX_COMPOSE_SOURCES) break
  }
  return out
}

/**
 * True when args request identity-preserving photo compositing.
 * @param {{ mode?: string, sourceShapeIds?: unknown }} args
 */
export function isComposeImageRequest(args = {}) {
  if (args?.mode === 'compose') return true
  return normalizeSourceShapeIds(args?.sourceShapeIds).length > 0
}

function isGeminiImageModel(model) {
  return model.startsWith('google/')
}

function isOpenAiImageModel(model) {
  return model.startsWith('openai/')
}

async function uploadDataUrl(dataUrl, vaultRoot) {
  if (!vaultRoot) throw new Error('Local image generation requires a vault')
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '')
  if (!match) throw new Error('Image model returned invalid image data')
  const stored = await putAsset(vaultRoot, Buffer.from(match[2], 'base64'), match[1])
  return stored.href
}

async function tryGenerateCascade(apiKey, prompt, aspectRatio, referenceImageDataUrl) {
  let lastError
  for (const { model: resolveModel, imageSize } of MODEL_CONFIGS) {
    const model = resolveModel()
    try {
      const dataUrl = await callChatModel(apiKey, model, prompt, aspectRatio, imageSize, referenceImageDataUrl)
      return { dataUrl, modelUsed: model }
    } catch (err) {
      console.warn(`[imageGen] ${model} failed:`, err.message)
      lastError = err
    }
  }
  throw lastError || new Error('All image models failed')
}

async function tryComposeCascade(apiKey, prompt, aspectRatio, sourceUrls, quality) {
  let lastError
  for (const { model: resolveModel, compose } of MODEL_CONFIGS) {
    if (!compose) continue
    const model = resolveModel()
    if (!isOpenAiImageModel(model)) continue
    try {
      const dataUrl = await callOpenRouterImagesApi({
        apiKey,
        model,
        prompt,
        aspectRatio,
        sourceUrls,
        quality,
      })
      return { dataUrl, modelUsed: model }
    } catch (err) {
      console.warn(`[imageGen] compose ${model} failed:`, err.message)
      lastError = err
    }
  }
  // Last resort: chat multimodal with sources (weaker identity lock, but better than failing)
  for (const { model: resolveModel, imageSize } of MODEL_CONFIGS) {
    const model = resolveModel()
    try {
      const dataUrl = await callChatModel(apiKey, model, prompt, aspectRatio, imageSize, sourceUrls[0], sourceUrls.slice(1))
      return { dataUrl, modelUsed: `${model}+chat-fallback` }
    } catch (err) {
      console.warn(`[imageGen] compose chat-fallback ${model} failed:`, err.message)
      lastError = err
    }
  }
  throw lastError || new Error('All compose image models failed')
}

async function callChatModel(apiKey, model, prompt, aspectRatio, imageSize, referenceImageDataUrl, extraRefs = []) {
  const res = await fetch(OPENROUTER_CHAT_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://a6.inc',
      'X-Title': 'A6 Image Generation',
    },
    body: JSON.stringify(chatImageBody(model, prompt, aspectRatio, imageSize, [referenceImageDataUrl, ...extraRefs])),
  })

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`OpenRouter ${res.status}: ${errText.slice(0, 200)}`)
  }

  const url = chatImageUrl(await res.json())
  if (!url) throw new Error(`No image in response from ${model}`)
  console.log('[imageGen] Generated with', model, '— bytes:', url.length)
  return url
}

/** The chat request for a picture: the brief, any reference pictures after it, and the frame. */
function chatImageBody(model, prompt, aspectRatio, imageSize, references) {
  const refs = references.filter((u) => typeof u === 'string' && u.trim())
  const content = refs.length
    ? [{ type: 'text', text: prompt }, ...refs.map((url) => ({ type: 'image_url', image_url: { url } }))]
    : prompt
  const imageConfig = { aspect_ratio: aspectRatio }
  if (isGeminiImageModel(model) && imageSize) imageConfig.image_size = imageSize
  return { model, messages: [{ role: 'user', content }], modalities: ['image', 'text'], image_config: imageConfig }
}

/** The first picture in a chat answer, or nothing. */
function chatImageUrl(data) {
  const first = data?.choices?.[0]?.message?.images?.[0]
  return first?.image_url?.url ?? first?.imageUrl?.url ?? null
}

/**
 * OpenRouter dedicated Image API — true image-to-image with input_references.
 * GPT Image 2 processes every reference at high fidelity (no input_fidelity param).
 */
async function callOpenRouterImagesApi({
  apiKey,
  model,
  prompt,
  aspectRatio,
  sourceUrls,
  quality = 'high',
}) {
  const body = {
    model,
    prompt,
    aspect_ratio: aspectRatio,
    quality,
    output_format: 'png',
    input_references: sourceUrls.map((url) => ({
      type: 'image_url',
      image_url: { url },
    })),
  }

  const res = await fetch(OPENROUTER_IMAGES_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://a6.inc',
      'X-Title': 'A6 Image Compose',
    },
    body: JSON.stringify(body),
  })

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`OpenRouter images ${res.status}: ${errText.slice(0, 240)}`)
  }

  const data = await res.json()
  const b64 = data?.data?.[0]?.b64_json
  if (!b64) throw new Error(`No image in OpenRouter images response from ${model}`)
  const mediaType = data?.data?.[0]?.media_type || 'image/png'
  console.log('[imageGen] Composed with', model, 'via Image API — b64 chars:', b64.length)
  return `data:${mediaType};base64,${b64}`
}
