/**
 * readStyle — ask a vision model to describe a visual style as a style card.
 *
 * Several references of the same style go in one call, so the model reports
 * what repeats across them (the style) rather than what one page happens to
 * contain (the content).
 */

import { resolveA6Model, supportsVision } from '../../agent/shared/a6ModelRegistry.js'
import { sendChatCompletion } from '../../agent/shared/modelGateway.js'
import { DIAGRAM_KINDS, normalizeStyleCard } from './styleCard.js'

export const MAX_STYLE_REFERENCES = 8

export function buildStyleReadPrompt() {
  return `You are a senior editorial designer. You study reference images and write down their visual STYLE so another designer can make new pages in the same style with different content.

Describe what repeats across the references: the system, not the content. Ignore the specific words and topics. Never copy brand names into the card; describe a wordmark as "footer wordmark".

Sizes are relative. "scale" is a type size relative to body text (body = 1). Grid "margin", "gutter" and spacing "unit" are fractions of the page width.
"tracking" is letter spacing in em as a number: about -0.04 for a tightly set display title, 0 for normal text, 0.08 to 0.15 for spaced-out capitals. Judge it from the gaps between letters.

Return ONLY valid JSON with this shape:
{
  "name": "short style name, 2-4 words",
  "about": "one sentence on the feel and where it suits",
  "confidence": "low" | "medium" | "high",
  "format": { "orientation": "portrait" | "landscape" | "square", "aspect": "4:5", "series": boolean },
  "palette": { "paper": "#hex", "ink": "#hex", "muted": "#hex", "surface": "#hex", "rule": "#hex", "accents": ["#hex"] },
  "type": {
    "display":  { "family": "serif" | "sans" | "mono", "character": "e.g. high-contrast transitional serif", "weight": 400, "case": "sentence" | "title" | "upper" | "lower", "tracking": -0.02, "scale": 4.0, "italic": false, "tone": "ink" | "muted" | "accent" },
    "heading":  { ...same fields },
    "body":     { ...same fields, "scale": 1 },
    "label":    { ...same fields },
    "emphasis": { ...same fields }
  },
  "grid": { "columns": 1, "margin": 0.08, "gutter": 0.03, "align": "left" | "center" | "mixed" },
  "spacing": { "density": "airy" | "balanced" | "dense", "unit": 0.02 },
  "hierarchy": ["ordered roles from first read to last, e.g. page-counter, title, diagram, lede, emphasis, section-label, list, footer"],
  "line": { "weight": "hairline" | "regular" | "bold", "character": "clean" | "sketchy" | "none", "corners": "square" | "rounded" | "pill" | "mixed" },
  "motifs": [{ "id": "page-counter", "role": "page counter", "description": "how it looks", "position": "top-right", "repeats": true }],
  "diagrams": { "preferred": [${DIAGRAM_KINDS.map(k => `"${k}"`).join(', ')}], "look": "how diagrams are drawn" },
  "imagery": "none" | "photo" | "illustration" | "mixed",
  "illustration": { "use": boolean, "brief": "prompt-ready description of the illustration style", "palette": ["#hex"], "size": "spot | half-page | full-bleed" },
  "variation": "what changes from page to page while the system holds, e.g. each card swaps background colour and type voice; empty if pages are uniform",
  "structure": { "type": "stack", "gap": "l", "children": [ { "type": "text", "role": "title", "text": "Title, 3-5 words" }, { "type": "rule" }, { "type": "grid", "columns": 4, "gap": "m", "children": [ { "type": "stack", "gap": "xs", "repeat": 10, "children": [ { "type": "text", "role": "numeral", "text": "01 /" }, { "type": "text", "role": "heading", "text": "Point, 3 words" }, { "type": "text", "role": "body", "text": "One sentence, about 15 words." } ] } ] } ] },
  "avoid": ["things this style never does"]
}

Rules:
- Read colours from the pixels; give real hex values.
- "tone" is the palette colour a role is set in: "muted" for a grey title, "accent" for a coloured one.
- "family" must be serif, sans or mono (the closest match). Put the true character in "character".
- "emphasis" is how the style highlights a phrase (often an italic serif). If it has none, copy body.
- Only list diagram kinds you actually see, most common first. Use "none" if there are no diagrams.
- Motifs are parts that recur on every page: counters, frames, rules, footers, nav hints.
- "structure" is where things SIT on one typical page, as nested boxes (the example above is only the format; read the real arrangement). Boxes: "stack" (top to bottom), "row" (left to right), "grid" (equal columns, with "columns"), and leaves "text" (role: title, subtitle, heading, body, label, numeral, caption, emphasis), "rule", "shape" (shape: rectangle | circle, aspect = width/height, fill = paper | ink | muted | surface | accent | accent2). Any box can take "span" (grid columns it covers), "grow" (takes spare room), "repeat" (how many times it repeats), "fill", "padding" and "gap" (none, xs, s, m, l, xl, page), "align" (start, center, end, stretch), "justify" (start, center, end, space-between). Put placeholder text that shows the role and length, never the reference's words. Keep it to the page's main arrangement, at most about 4 levels deep.`
}

function stripJsonFence(value) {
  return String(value || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
}

/** Parse the model reply into a normalized card, or return { error }. */
export function parseStyleRead(raw, options = {}) {
  const textValue = stripJsonFence(raw)
  if (!textValue) return { error: 'Vision model returned an empty response.' }
  let parsed
  try {
    parsed = JSON.parse(textValue)
  } catch {
    const start = textValue.indexOf('{')
    const end = textValue.lastIndexOf('}')
    if (start === -1 || end <= start) return { error: 'Vision model did not return JSON.' }
    try {
      parsed = JSON.parse(textValue.slice(start, end + 1))
    } catch {
      return { error: 'Vision model returned malformed JSON.' }
    }
  }
  return { card: normalizeStyleCard(parsed, options) }
}

/**
 * Read a style from 1-8 reference images (data: or https: URLs).
 * Returns { card, model, tokens } or { error }.
 */
export async function readStyleFromImages({
  imageUrls,
  name,
  sources,
  apiKey,
  model,
  fetchImpl = fetch,
} = {}) {
  const urls = (Array.isArray(imageUrls) ? imageUrls : [])
    .filter(url => typeof url === 'string' && /^(data:image\/|https:\/\/)/.test(url))
    .slice(0, MAX_STYLE_REFERENCES)
  if (urls.length === 0) return { error: 'Reading a style needs at least one reference image.' }
  if (!apiKey) return { error: 'OpenRouter API key not configured. Add one in Settings.' }

  const visionModel = model || resolveA6Model('styleRead')
  if (!supportsVision(visionModel)) return { error: `Model ${visionModel} cannot read images. Set A6_STYLE_READ_MODEL to a vision model.` }
  const intro = urls.length > 1
    ? `These ${urls.length} images share one style. Describe that shared style.`
    : 'Describe the style of this image.'
  const userText = name ? `${intro} Call the style "${String(name).slice(0, 80)}".` : intro

  try {
    const response = await sendChatCompletion({
      apiKey,
      title: 'A6 style reading',
      fetchImpl,
      body: {
        model: visionModel,
        messages: [
          { role: 'system', content: buildStyleReadPrompt() },
          {
            role: 'user',
            content: [
              { type: 'text', text: userText },
              ...urls.map(url => ({ type: 'image_url', image_url: { url } })),
            ],
          },
        ],
        max_tokens: 2400,
        temperature: 0.1,
      },
    })
    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      return { error: `Style reading failed (${response.status}): ${errText.slice(0, 240)}`, model: visionModel }
    }
    const result = await response.json()
    const raw = String(result?.choices?.[0]?.message?.content || '')
    const parsed = parseStyleRead(raw, { name, sources })
    if (parsed.error) return { ...parsed, model: visionModel }
    const card = parsed.card
    if (urls.length === 1 && card.confidence === 'high') card.confidence = 'medium'
    return { card, model: visionModel, tokens: result?.usage?.total_tokens ?? null }
  } catch (error) {
    return { error: `Style reading failed: ${error.message}`, model: visionModel }
  }
}
