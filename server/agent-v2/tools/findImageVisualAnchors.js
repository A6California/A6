
/**
 * Image visual anchor detection — asks a Gemini model (via OpenRouter) for its
 * bounding-box grounding format to locate targets inside images. Returns pixel
 * anchors for follow-up placement with place_at_visual_anchor.
 *
 * Gemini's grounding format is [y_min, x_min, y_max, x_max] normalized to
 * 0-1000. If that call fails, a generic normalized x/y/w/h prompt runs on the
 * imageDescribe model.
 */

import { openRouterKeyFromCtx } from '../../account/openRouterKeyHelpers.js'
import { resolveA6Model } from '../../agent/shared/a6ModelRegistry.js'
import { imageClipOffsetInShape, layoutFromShape } from '../../../src/canvas-engine/utils/imageFill.js'
import { boardImageForVision } from './visionImage.js'

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions'

export const schema = {
  type: 'function',
  function: {
    name: 'find_image_visual_anchors',
    description: 'Use vision to locate requested text, objects, cities, labels, body parts, or marks inside an image/screenshot, returning temporary pixel anchors for follow-up placement with place_at_visual_anchor. Use this before placing dots/circles/highlights on named things inside an image.',
    parameters: {
      type: 'object',
      properties: {
        shapeId: { type: 'string', description: 'Image artifact id from the scene graph.' },
        targets: { type: 'array', items: { type: 'string' }, description: 'Labels or objects to locate, e.g. ["San Francisco", "NYC"].' },
        kind: { type: 'string', enum: ['text', 'object', 'map-location', 'body-part', 'any'], default: 'any' },
        question: { type: 'string', description: 'Optional extra instruction for the vision model.' },
      },
      required: ['shapeId', 'targets'],
    },
  },
}

export async function handler(args, ctx) {
  const storeState = ctx.getStoreState?.()
  const shape = storeState?.shapes?.[args.shapeId]
  if (!shape) return { error: `Shape ${args.shapeId} not found on the canvas` }
  if (shape.type !== 'image') return { error: `${args.shapeId} is ${shape.type}, not an image` }

  const targets = Array.isArray(args.targets) ? args.targets.map(String).filter(Boolean).slice(0, 12) : []
  if (!targets.length) return { error: 'Provide at least one target to locate in the image' }

  const raw = storeState?.imageSources?.[args.shapeId] || shape.props?.src
  if (!raw || typeof raw !== 'string') return { error: 'Image has no source data' }
  const src = await visionSource(raw, storeState, args.shapeId, ctx)
  if (!src) return { error: 'Image source is not accessible to server-side vision' }
  const isDataUrl = src.startsWith('data:image/')

  const openrouterKey = openRouterKeyFromCtx(ctx)
  if (!openrouterKey) return { error: 'Vision API not configured (need OPENROUTER_API_KEY)' }

  return callGeminiGrounding({ src, isDataUrl, targets, kind: args.kind, question: args.question, shape, shapeId: args.shapeId, openrouterKey, ctx })
}

/**
 * The image as the vision model can fetch it: a data URL or http(s) URL as is,
 * else (a pasted vault image, `a6-asset://...`) its bytes read from the vault.
 */
async function visionSource(src, storeState, shapeId, ctx) {
  if (src.startsWith('data:image/') || /^https?:\/\//i.test(src)) return src
  const image = await boardImageForVision(storeState, shapeId, { vaultRoot: ctx?.vaultRoot || null })
  return image?.dataUrl || null
}

/** A6_GROUNDING_MODEL used to hold a bare Gemini id; map it to its OpenRouter slug. */
export function resolveGroundingModel() {
  const model = resolveA6Model('grounding')
  return model.includes('/') ? model : `google/${model}`
}

async function callGeminiGrounding({ src, isDataUrl, targets, kind, question, shape, shapeId, openrouterKey, ctx }) {
  const prompt = `You are a visual grounding assistant. Locate each of these targets in the image and return their bounding boxes.

Targets: ${JSON.stringify(targets)}
Kind: ${kind || 'any'}
${question ? `Additional instruction: ${question}` : ''}

For each target found, return a JSON array of objects with:
- "target": the target label
- "box": [y_min, x_min, y_max, x_max] where each value is 0-1000 (normalized to image dimensions)
- "confidence": 0.0-1.0
- "reason": brief explanation

If the target is a point-like feature (city on map, eye, small object), use a tight box centered on it.
If the target is plural or paired (e.g. "cat eyes"), return one entry per visible instance ("left cat eye", "right cat eye").

Return ONLY a JSON object: { "results": [ ... ] }`

  const fallback = () => callOpenRouter({ src, isDataUrl, targets, kind, question, shape, shapeId, openrouterKey, ctx })
  const model = resolveGroundingModel()

  try {
    const response = await fetch(OPENROUTER_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${openrouterKey}`,
        'Content-Type': 'application/json',
        'X-Title': 'A6 image visual anchors',
      },
      body: JSON.stringify({
        model,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: src } },
          ],
        }],
        max_tokens: 2400,
        temperature: 0.1,
        response_format: { type: 'json_object' },
      }),
    })

    if (!response.ok) return fallback()

    const result = await response.json()
    const content = result?.choices?.[0]?.message?.content || ''
    const parsed = parseJsonObject(content)
    const results = parsed?.results || parsed?.anchors || []

    const anchors = normalizeGeminiAnchors(results, { shape, shapeId, kind: kind || 'any' })
    if (!anchors.length) return fallback()

    const enriched = await enrichAnchorsWithSampledColors(anchors, shapeId, ctx)
    ctx.visualAnchors = [...(ctx.visualAnchors || []), ...enriched]
    return {
      imageBounds: imageShapeRect(shape),
      anchors: enriched,
      count: enriched.length,
      note: 'Pass anchor.boxAnchors.center (or .left/.right/.top/.bottom) directly as toAnchor in change_board connect, or place direct on-image labels with op: "create", overlay: true. Use each anchor.sampledColor hex when matching colors.',
      tokens: result?.usage?.total_tokens ?? null,
      model,
    }
  } catch {
    return fallback()
  }
}

const round3 = (v) => Math.round(v * 1000) / 1000
const BOX_PORT_GAP = 6

function imageShapeRect(shape) {
  return {
    x: Number(shape.x ?? 0),
    y: Number(shape.y ?? 0),
    w: Math.max(1, Number(shape.w ?? shape.width ?? shape.props?.w ?? 300)),
    h: Math.max(1, Number(shape.h ?? shape.height ?? shape.props?.h ?? 300)),
  }
}

function buildImageBoxAnchors(rect, shapeRect) {
  const rx = (px) => round3(Math.max(-0.2, Math.min(1.2, (px - shapeRect.x) / shapeRect.w)))
  const ry = (py) => round3(Math.max(-0.2, Math.min(1.2, (py - shapeRect.y) / shapeRect.h)))
  const midX = rect.x + rect.w / 2
  const midY = rect.y + rect.h / 2
  return {
    center: { rx: rx(midX), ry: ry(midY) },
    left: { rx: rx(rect.x - BOX_PORT_GAP), ry: ry(midY) },
    right: { rx: rx(rect.x + rect.w + BOX_PORT_GAP), ry: ry(midY) },
    top: { rx: rx(midX), ry: ry(rect.y - BOX_PORT_GAP) },
    bottom: { rx: rx(midX), ry: ry(rect.y + rect.h + BOX_PORT_GAP) },
  }
}

function makeVisionAnchor({ shapeId, kind, entry, index, rect, shapeRect }) {
  const label = String(entry.target || entry.label || `target ${index + 1}`)
  return {
    id: `${shapeId}:${kind}:${slug(label)}`,
    sourceShapeId: shapeId,
    kind: entry.kind || kind,
    label,
    text: label,
    source: 'vision',
    confidence: Number.isFinite(Number(entry.confidence)) ? Number(entry.confidence) : null,
    reason: String(entry.reason || ''),
    rect,
    boxAnchors: buildImageBoxAnchors(rect, shapeRect),
  }
}

function bitmapPageRect(shape) {
  const sx = Number(shape.x ?? 0)
  const sy = Number(shape.y ?? 0)
  const sw = Math.max(1, Number(shape.w ?? shape.width ?? shape.props?.w ?? 300))
  const sh = Math.max(1, Number(shape.h ?? shape.height ?? shape.props?.h ?? 300))
  const sized = { ...shape, w: sw, h: sh }
  const clip = imageClipOffsetInShape(sized)
  const { layout } = layoutFromShape(sized)
  if (!layout) return { x: sx + clip.ox, y: sy + clip.oy, w: clip.vw, h: clip.vh }
  return {
    x: sx + clip.ox + (clip.vw - layout.imgW) / 2 + layout.panX,
    y: sy + clip.oy + (clip.vh - layout.imgH) / 2 + layout.panY,
    w: layout.imgW,
    h: layout.imgH,
  }
}

async function enrichAnchorsWithSampledColors(anchors, shapeId, ctx) {
  const sampleFn = ctx?.clientBridge?.sampleColors
  if (typeof sampleFn !== 'function' || !anchors.length) return anchors
  const regions = anchors.map((a) => ({ label: a.label, rect: a.rect }))
  const res = await sampleFn({ shapeIds: [shapeId], regionsByShape: { [shapeId]: regions } }).catch(() => null)
  const sampled = res?.images?.[0]?.regions
  if (!Array.isArray(sampled) || !sampled.length) return anchors
  return anchors.map((anchor, i) => {
    const pick = sampled[i]
    if (!pick?.hex) return anchor
    return { ...anchor, sampledColor: pick.hex, contrastText: pick.contrastText }
  })
}

function normalizeGeminiAnchors(results, { shape, shapeId, kind }) {
  const shapeRect = imageShapeRect(shape)
  const imageRect = bitmapPageRect(shape)
  return (Array.isArray(results) ? results : [])
    .map((entry, index) => {
      const box = entry.box || entry.bounding_box
      if (!Array.isArray(box) || box.length < 4) {
        if (entry.x != null && entry.y != null) {
          return normalizeXYEntry(entry, { imageRect, shapeRect, shapeId, kind, index })
        }
        return null
      }
      // Gemini format: [y_min, x_min, y_max, x_max] normalized 0-1000
      const [yMin, xMin, yMax, xMax] = box.map(v => Math.max(0, Math.min(1000, Number(v))))
      if (![yMin, xMin, yMax, xMax].every(Number.isFinite)) return null

      const nx = xMin / 1000
      const ny = yMin / 1000
      const nw = (xMax - xMin) / 1000
      const nh = (yMax - yMin) / 1000
      const rect = {
        x: Math.round(imageRect.x + nx * imageRect.w),
        y: Math.round(imageRect.y + ny * imageRect.h),
        w: Math.max(8, Math.round(nw * imageRect.w)),
        h: Math.max(8, Math.round(nh * imageRect.h)),
      }
      return makeVisionAnchor({ shapeId, kind, entry, index, rect, shapeRect })
    })
    .filter(Boolean)
}

function normalizeXYEntry(entry, { imageRect, shapeRect, shapeId, kind, index }) {
  const x = clamp01(entry.x)
  const y = clamp01(entry.y)
  const w = Math.max(0.01, Math.min(0.5, Number(entry.w ?? 0.04)))
  const h = Math.max(0.01, Math.min(0.5, Number(entry.h ?? 0.04)))
  if (![x, y, w, h].every(Number.isFinite)) return null
  const rect = {
    x: Math.round(imageRect.x + x * imageRect.w),
    y: Math.round(imageRect.y + y * imageRect.h),
    w: Math.round(w * imageRect.w),
    h: Math.round(h * imageRect.h),
  }
  return makeVisionAnchor({ shapeId, kind, entry, index, rect, shapeRect: shapeRect || imageRect })
}

async function callOpenRouter({ src, isDataUrl, targets, kind, question, shape, shapeId, openrouterKey, ctx }) {
  const visionUrl = isDataUrl ? compressForVision(src) : src
  const systemPrompt = `You locate visual targets inside images for a canvas placement system.
Return strict JSON only, no prose.

Coordinates must be normalized to the image itself:
- x, y, w, h are numbers from 0 to 1.
- x/y is the top-left of the target box.
- w/h should be tight around the target when possible.
- If the exact target is a city/point on a map, use a small box centered on the best visual point/label.
- If the target is plural or paired, such as "cat eyes", return one anchor per visible instance (for example "left cat eye" and "right cat eye"), not one box around the whole animal or face.
- If uncertain, still return your best estimate and set confidence below 0.7.

JSON shape:
{
  "anchors": [
    { "target": "San Francisco", "kind": "map-location", "x": 0.12, "y": 0.42, "w": 0.04, "h": 0.04, "confidence": 0.8, "reason": "near visible label" }
  ]
}`

  const userText = JSON.stringify({
    targets,
    kind: kind || 'any',
    instruction: question || 'Locate each target so a marker can be placed directly on it.',
  })

  const model = ctx.visionModel || resolveA6Model('imageDescribe')

  try {
    const response = await fetch(OPENROUTER_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${openrouterKey}`,
        'Content-Type': 'application/json',
        'X-Title': 'A6 image visual anchors',
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: [
              { type: 'text', text: userText },
              { type: 'image_url', image_url: { url: visionUrl } },
            ],
          },
        ],
        max_tokens: 900,
        temperature: 0.1,
      }),
    })
    if (!response.ok) {
      const errText = await response.text()
      return { error: 'Vision anchor extraction failed', status: response.status, detail: errText.slice(0, 300) }
    }
    const result = await response.json()
    const content = result?.choices?.[0]?.message?.content || ''
    const parsed = parseJsonObject(content)
    const anchors = normalizeOpenRouterAnchors(parsed?.anchors, { shape, shapeId, kind: kind || 'any' })
    if (!anchors.length) return { error: 'Vision model returned no anchors', raw: content.slice(0, 600) }

    const enriched = await enrichAnchorsWithSampledColors(anchors, shapeId, ctx)
    ctx.visualAnchors = [...(ctx.visualAnchors || []), ...enriched]
    return {
      imageBounds: imageShapeRect(shape),
      anchors: enriched,
      count: enriched.length,
      note: 'Pass anchor.boxAnchors.center (or .left/.right/.top/.bottom) directly as toAnchor in change_board connect, or place direct on-image labels with op: "create", overlay: true. Use each anchor.sampledColor hex when matching colors.',
      tokens: result?.usage?.total_tokens ?? null,
      model: 'openrouter-fallback',
    }
  } catch (error) {
    return { error: `Vision anchor extraction failed: ${error.message}` }
  }
}

function normalizeOpenRouterAnchors(anchors, { shape, shapeId, kind }) {
  const shapeRect = imageShapeRect(shape)
  const imageRect = bitmapPageRect(shape)
  return (Array.isArray(anchors) ? anchors : [])
    .map((anchor, index) => normalizeXYEntry(anchor, { imageRect, shapeRect, shapeId, kind, index }))
    .filter(Boolean)
}

function clamp01(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return NaN
  return Math.max(0, Math.min(1, n))
}

function compressForVision(dataUrl) {
  const byteLength = Math.ceil((dataUrl.length - dataUrl.indexOf(',') - 1) * 0.75)
  if (byteLength < 500_000) return dataUrl
  return dataUrl.slice(0, 480_000)
}

function parseJsonObject(text) {
  const raw = String(text || '').trim()
  try {
    return JSON.parse(raw)
  } catch {
    const match = raw.match(/\{[\s\S]*\}/)
    if (!match) throw new Error('No JSON object found in vision response')
    return JSON.parse(match[0])
  }
}

function slug(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'target'
}
