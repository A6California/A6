import {
  DESCRIBE_IMAGE_MAX_DATA_URL_CHARS,
  VISUAL_SUMMARY_CAPTION_MAX_TOKENS,
  VISUAL_SUMMARY_CAPTION_OUTPUT_CHARS,
  VISUAL_SUMMARY_CAPTION_PROMPT_CHARS,
  VISUAL_SUMMARY_DETAILED_MAX_TOKENS,
  VISUAL_SUMMARY_DETAILED_OUTPUT_CHARS,
} from '../canvas-engine/services/imagePayloadBudgets.js'
import { cleanCaptionText } from '../canvas-engine/utils/contentFirstImagePreview.js'
import { loadModelKeys } from './keys.js'
import { MAX_LARGE_JSON_BYTES, readJsonBody } from './request.js'
import { resolveVisionLlmTarget } from './openaiCompatible.js'
import { chatFetchForTarget } from './byok/chatgpt-responses.js'

const MODES = {
  caption: {
    maxOutputChars: VISUAL_SUMMARY_CAPTION_OUTPUT_CHARS,
    maxTokens: VISUAL_SUMMARY_CAPTION_MAX_TOKENS,
    system: `You describe one image for a canvas accessibility and AI index.
Output exactly one plain English sentence, max ${VISUAL_SUMMARY_CAPTION_PROMPT_CHARS} characters.
No markdown, no wrapping quotes around the whole sentence, no bullet points.

Priority for the limited character budget:
1. If readable text is present, LEAD with the most important extracted wording or a concise semantic title.
2. Otherwise describe what it is, the main subject, and one or two concrete visible details.

If the image is blank or unreadable, output: Unreadable or empty image.`,
    userText: 'Describe this image. If it has readable text, lead with that text or its topic.',
  },
  detailed: {
    maxOutputChars: VISUAL_SUMMARY_DETAILED_OUTPUT_CHARS,
    maxTokens: VISUAL_SUMMARY_DETAILED_MAX_TOKENS,
    system: `You are an expert image analyst for a visual canvas application. Provide a thorough description.

Your output should include (when applicable):
1. IMAGE TYPE
2. VISIBLE TEXT — transcribe readable text exactly
3. STRUCTURE — layout, arrows, clusters
4. KEY CONTENT
5. VISUAL DETAILS

If the image is blank or unreadable, output: Unreadable or empty image.`,
    userText: 'Analyze this image in detail. Transcribe all visible text and describe the structure.',
  },
  'ink-region': {
    maxOutputChars: 600,
    maxTokens: 250,
    system: `You describe handwritten sketches, drawings, and annotations on a visual canvas.
Describe what was drawn or written, transcribe handwritten text, and how the marks relate to nearby objects.
If strokes are too messy to interpret, say so honestly.`,
    userText: 'Describe what was drawn/written in this canvas region and how it relates to surrounding objects.',
  },
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function completeVision({ target, messages, maxTokens }) {
  const headers = { 'content-type': 'application/json' }
  if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`
  if (target.kind === 'openrouter') {
    headers['HTTP-Referer'] = 'https://a6.inc'
    headers['X-Title'] = 'A6 describe-image'
  }
  const res = await chatFetchForTarget(target)(target.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: target.model,
      messages,
      max_tokens: maxTokens,
      temperature: 0.25,
    }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const detail = data.error?.message || data.message || `HTTP ${res.status}`
    throw new Error(detail)
  }
  return data
}

export async function handleDescribeImage(req, res, vaultRoot, ctx) {
  if (req.method !== 'POST') {
    send(res, 405, { error: 'Method not allowed' })
    return true
  }

  const body = await readJsonBody(req, { maxBytes: MAX_LARGE_JSON_BYTES })
  const imageDataUrl = body.imageDataUrl
  const mode = body.mode || 'caption'

  if (typeof imageDataUrl !== 'string' || !imageDataUrl.startsWith('data:image/')) {
    send(res, 400, { error: 'imageDataUrl must be a data:image/* URL' })
    return true
  }
  if (imageDataUrl.length > DESCRIBE_IMAGE_MAX_DATA_URL_CHARS) {
    send(res, 413, {
      error: 'Image payload too large',
      receivedChars: imageDataUrl.length,
      maxChars: DESCRIBE_IMAGE_MAX_DATA_URL_CHARS,
    })
    return true
  }

  const keys = await loadModelKeys(vaultRoot, ctx)
  const target = resolveVisionLlmTarget(keys, ctx?.env || process.env)
  if (target.kind === 'none') {
    send(res, 503, { error: 'Add a model key in Settings to caption images.' })
    return true
  }

  const modeConfig = MODES[mode] || MODES.caption
  try {
    const result = await completeVision({
      target,
      maxTokens: modeConfig.maxTokens,
      messages: [
        { role: 'system', content: modeConfig.system },
        {
          role: 'user',
          content: [
            { type: 'text', text: modeConfig.userText },
            { type: 'image_url', image_url: { url: imageDataUrl } },
          ],
        },
      ],
    })
    let text = result?.choices?.[0]?.message?.content?.trim() || ''
    text = modeConfig === MODES.caption
      ? cleanCaptionText(text).replace(/\s+/g, ' ').trim()
      : text.replace(/\s{3,}/g, '  ')
    text = text.slice(0, modeConfig.maxOutputChars)
    if (!text) {
      send(res, 500, { error: 'Empty model response' })
      return true
    }
    send(res, 200, {
      summary: text,
      mode,
      model: target.model,
      tokens: result?.usage?.total_tokens ?? null,
    })
  } catch (error) {
    send(res, 502, { error: 'Vision request failed', detail: error.message })
  }
  return true
}
