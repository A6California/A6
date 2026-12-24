/**
 * Spot illustrations in a saved style.
 *
 * The model writes only the subject ("a dog pushing a shopping cart"). The
 * style card supplies everything else: the drawing hand from its illustration
 * brief, line weight and character, the colours, and the paper the picture
 * sits on. So a set of spots across a series reads as one hand, and a new
 * style changes the pictures without new code.
 *
 * Pictures never carry text. Captions are drawn as editable canvas text.
 */

import { createHash } from 'node:crypto'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { resolveA6Model } from '../../agent/shared/a6ModelRegistry.js'
import { parseAssetHref, putAsset, readAsset } from '../../../src/vault/assets.js'
import { ASPECT_RATIO_MAP } from '../capabilities/imageGen.js'
import { normalizeStyleCard, STYLE_CARD_FORMAT } from './styleCard.js'

export const ILLUSTRATION_SHAPES = {
  spot: { aspectRatio: 'square', ratio: 1 },
  wide: { aspectRatio: 'wide', ratio: 2 / 3 },
  tall: { aspectRatio: 'portrait', ratio: 16 / 9 },
}

const LINE_WORDS = {
  hairline: 'very fine, even',
  regular: 'medium',
  bold: 'bold, confident',
}

const CHARACTER_WORDS = {
  sketchy: 'hand-drawn ink lines with a slightly loose, human wobble',
  clean: 'clean, precise lines',
  none: 'flat shapes without outlines',
}

function card(raw) {
  return raw?.format === STYLE_CARD_FORMAT ? raw : normalizeStyleCard(raw)
}

/**
 * The drawing hand of a style in one paragraph, shared by every spot in a set.
 * Falls back to line character and palette when the card has no brief.
 */
export function illustrationHand(rawCard) {
  const c = card(rawCard)
  const il = c.illustration
  const colours = il.palette.length ? il.palette : [c.palette.ink, ...c.palette.accents.slice(0, 2)]
  const lines = `${LINE_WORDS[c.line.weight]} ${CHARACTER_WORDS[c.line.character]}`
  return [
    il.brief ? `Drawing style: ${il.brief.replace(/[^.]*\bcaption[^.]*\.?/gi, '').trim()}` : `Drawing style: a simple editorial spot illustration in ${lines}.`,
    `Line: ${lines}, in ${c.palette.ink}.`,
    `Colours: only ${colours.join(', ')}. No other colours, no gradients.`,
  ].join('\n')
}

/**
 * Build the prompt for one spot. `paper` is the colour of the page the
 * picture lands on (a toned page passes its tone), so the spot sits on the
 * page without a visible box.
 */
export function buildIllustrationPrompt(rawCard, { subject, paper, hasReference = false, shape = 'spot' } = {}) {
  const c = card(rawCard)
  const bg = paper || c.palette.paper
  const avoid = c.avoid.filter(a => !/font|type|headline|layout|text|centred|centered|border|box/i.test(a))
  return [
    hasReference
      ? 'Image 1 is a style reference. Match its drawing hand only: line quality, hatching, fill and level of detail. Do not copy its subjects, layout or any text.'
      : null,
    `Draw one ${shape === 'spot' ? 'small spot' : shape} illustration for a printed editorial page.`,
    `Subject: ${String(subject || '').trim()}`,
    illustrationHand(c),
    `Background: one flat, solid ${bg} filling the whole image edge to edge. No paper texture, frame, border, vignette or shadow.`,
    'Composition: the subject alone, centred, with generous empty space around it (about a fifth of the image on every side). No scenery or ground unless the subject needs it.',
    'No words, letters, numbers, captions, signatures or watermarks anywhere in the image.',
    avoid.length ? `Avoid: ${avoid.join('; ')}.` : null,
  ].filter(Boolean).join('\n\n')
}

/**
 * Lift a generated spot off its paper: pixels near the border colour become
 * transparent, edges fade, and the picture is trimmed to its subject. Models
 * never hit the paper hex exactly, so without this every spot shows a faint
 * box, and a spot drawn on a toned page would show the wrong paper.
 *
 * Large pictures are scaled down to `maxSide`: a spot never needs more.
 * Returns a PNG buffer, or null when the image can't be decoded.
 */
export function knockOutBackground(bytes, mime = 'image/png', { soft = 12, hard = 48, pad = 0.04, maxSide = 768 } = {}) {
  let img
  try {
    img = /jpe?g/i.test(mime) ? jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true }) : PNG.sync.read(bytes)
  } catch {
    return null
  }
  const { width: w, height: h } = img
  const px = img.data
  const band = Math.max(2, Math.round(Math.min(w, h) * 0.02))
  const samples = [[], [], []]
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      if (x >= band && x < w - band && y >= band && y < h - band) continue
      const i = (y * w + x) * 4
      for (let c = 0; c < 3; c += 1) samples[c].push(px[i + c])
    }
  }
  const bg = samples.map(list => list.sort((a, b) => a - b)[list.length >> 1])

  const out = new PNG({ width: w, height: h })
  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4
      const d = Math.max(Math.abs(px[i] - bg[0]), Math.abs(px[i + 1] - bg[1]), Math.abs(px[i + 2] - bg[2]))
      const a = Math.min(1, Math.max(0, (d - soft) / (hard - soft)))
      for (let c = 0; c < 3; c += 1) {
        // Undo the blend with the paper so faint strokes keep their own colour.
        out.data[i + c] = a > 0 ? Math.min(255, Math.max(0, Math.round(bg[c] + (px[i + c] - bg[c]) / a))) : px[i + c]
      }
      out.data[i + 3] = Math.round(a * 255)
      if (a > 0.1) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < 0) return null
  const p = Math.round(Math.max(w, h) * pad)
  const x0 = Math.max(0, minX - p)
  const y0 = Math.max(0, minY - p)
  const cw = Math.min(w, maxX + p + 1) - x0
  const ch = Math.min(h, maxY + p + 1) - y0
  const trimmed = new PNG({ width: cw, height: ch })
  PNG.bitblt(out, trimmed, x0, y0, cw, ch, 0, 0)
  const small = shrinkTo(trimmed, maxSide)
  const hex = `#${bg.map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`
  return { png: PNG.sync.write(small), w: small.width, h: small.height, paper: hex }
}

/** Box-filter an RGBA PNG down so its longer side is at most `max` px. */
function shrinkTo(src, max) {
  const k = Math.max(src.width, src.height) / max
  if (k <= 1) return src
  const w = Math.max(1, Math.round(src.width / k))
  const h = Math.max(1, Math.round(src.height / k))
  const dst = new PNG({ width: w, height: h })
  for (let y = 0; y < h; y += 1) {
    const sy0 = Math.floor(y * k)
    const sy1 = Math.min(src.height, Math.max(sy0 + 1, Math.floor((y + 1) * k)))
    for (let x = 0; x < w; x += 1) {
      const sx0 = Math.floor(x * k)
      const sx1 = Math.min(src.width, Math.max(sx0 + 1, Math.floor((x + 1) * k)))
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let n = 0
      for (let sy = sy0; sy < sy1; sy += 1) {
        for (let sx = sx0; sx < sx1; sx += 1) {
          const i = (sy * src.width + sx) * 4
          const al = src.data[i + 3]
          // Weight colour by alpha so transparent paper does not tint the edges.
          r += src.data[i] * al
          g += src.data[i + 1] * al
          b += src.data[i + 2] * al
          a += al
          n += 1
        }
      }
      const o = (y * w + x) * 4
      dst.data[o] = a ? Math.round(r / a) : 0
      dst.data[o + 1] = a ? Math.round(g / a) : 0
      dst.data[o + 2] = a ? Math.round(b / a) : 0
      dst.data[o + 3] = Math.round(a / n)
    }
  }
  return dst
}

const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions'

function illustrationModels() {
  return [...new Set([resolveA6Model('imageIllustration'), resolveA6Model('imageIllustrationFallback'), resolveA6Model('imagePrimary')])]
}

async function callImageModel({ model, prompt, reference, aspectRatio, apiKey, fetchImpl }) {
  const content = reference
    ? [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: reference } }]
    : prompt
  const res = await fetchImpl(OPENROUTER_CHAT_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://a6.inc',
      'X-Title': 'A6 Illustration',
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content }],
      modalities: ['image', 'text'],
      image_config: { aspect_ratio: ASPECT_RATIO_MAP[aspectRatio]?.ratio || '1:1' },
    }),
  })
  if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`)
  const data = await res.json()
  const url = data?.choices?.[0]?.message?.images?.[0]?.image_url?.url
  const match = /^data:(image\/[a-z+]+);base64,(.+)$/i.exec(url || '')
  if (!match) throw new Error(`No image in response from ${model}`)
  return { mime: match[1], bytes: Buffer.from(match[2], 'base64') }
}

const cache = new Map()

/**
 * Generate one spot in a style and store it in the vault as a transparent
 * PNG. Same card, subject and shape return the cached picture, so redrawing a
 * page to fix its copy does not repaint (or re-bill) its pictures.
 *
 * @returns {Promise<{ src: string, w: number, h: number, model: string, cached?: boolean }>}
 */
export async function generateIllustration({ card: rawCard, subject, shape = 'spot', reference = null, apiKey, vaultRoot, fetchImpl = globalThis.fetch }) {
  if (!apiKey) throw new Error('No OpenRouter key, so no illustrations. Add one in Settings.')
  if (!vaultRoot) throw new Error('Illustrations are saved in the vault, which is not available here.')
  const c = card(rawCard)
  const kind = ILLUSTRATION_SHAPES[shape] ? shape : 'spot'
  const prompt = buildIllustrationPrompt(c, { subject, hasReference: Boolean(reference), shape: kind })
  const key = createHash('sha256').update(`${vaultRoot}\n${prompt}`).digest('hex')
  if (cache.has(key)) return { ...cache.get(key), cached: true }

  let lastError
  for (const model of illustrationModels()) {
    try {
      const raw = await callImageModel({ model, prompt, reference, aspectRatio: ILLUSTRATION_SHAPES[kind].aspectRatio, apiKey, fetchImpl })
      const lifted = knockOutBackground(raw.bytes, raw.mime)
      const stored = lifted
        ? await putAsset(vaultRoot, lifted.png, 'image/png')
        : await putAsset(vaultRoot, raw.bytes, raw.mime)
      const result = { src: stored.href, w: lifted?.w || null, h: lifted?.h || null, model }
      cache.set(key, result)
      return result
    } catch (err) {
      lastError = err
    }
  }
  throw lastError || new Error('No illustration model answered.')
}

/** The style's own reference picture, as a data URL, to anchor the drawing hand. */
export async function styleReference(rawCard, vaultRoot) {
  const sources = Array.isArray(rawCard?.sources) ? rawCard.sources : []
  const asset = sources.find(s => typeof s?.asset === 'string')?.asset
  const hash = parseAssetHref(asset)
  if (!hash || !vaultRoot) return null
  const found = await readAsset(vaultRoot, hash).catch(() => null)
  if (!found?.bytes) return null
  const ext = (found.abs.split('.').pop() || 'png').toLowerCase()
  return `data:${ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`};base64,${found.bytes.toString('base64')}`
}

const STYLED_OPS = /^(composeStyledPages|composePages|composePage|composeStyled|styledPages)$/
const MAX_PER_PROGRAM = 12
const PARALLEL = 4

/**
 * Fill every image block that names a `subject` but has no `src`, before the
 * synchronous compile. Returns a copy of the program; blocks that could not be
 * drawn keep their subject and compile to a labelled placeholder slot.
 */
export async function illustrateProgram(program, styleCards, ctx = {}) {
  const steps = Array.isArray(program?.steps) ? program.steps : []
  const jobs = []
  const next = {
    ...program,
    steps: steps.map((step) => {
      if (!step || typeof step !== 'object' || step.templateId) return step
      if (!(step.styleId || step.style || STYLED_OPS.test(step.op || ''))) return step
      const saved = Object.keys(styleCards || {})
      const styleId = String(step.styleId || step.style || '').trim() || (saved.length === 1 ? saved[0] : '')
      const card = styleCards?.[styleId]
      const pages = Array.isArray(step.pages) ? step.pages : Array.isArray(step.blocks) ? null : []
      const wants = item => card && item && !item.src && typeof item.subject === 'string' && item.subject.trim()
      const mapBlocks = blocks => (Array.isArray(blocks) ? blocks.map((block) => {
        // Grid cells can be pictures too (a spot in the last row's empty cells).
        if (block?.type === 'grid' && Array.isArray(block.items) && block.items.some(wants)) {
          return {
            ...block,
            items: block.items.map((item) => {
              if (!wants(item)) return item
              const copy = { ...item, size: 'spot' }
              jobs.push({ block: copy, card })
              return copy
            }),
          }
        }
        if (!card || block?.type !== 'image' || block.src || typeof block.subject !== 'string' || !block.subject.trim()) return block
        const copy = { ...block }
        jobs.push({ block: copy, card })
        return copy
      }) : blocks)
      return pages === null
        ? { ...step, blocks: mapBlocks(step.blocks) }
        : { ...step, pages: pages.map(page => (page && typeof page === 'object' ? { ...page, blocks: mapBlocks(page.blocks) } : page)) }
    }),
  }
  if (!jobs.length) return { program, drawn: 0, failed: [] }

  const failed = []
  const todo = jobs.slice(0, MAX_PER_PROGRAM)
  if (jobs.length > MAX_PER_PROGRAM) failed.push(`Only ${MAX_PER_PROGRAM} illustrations are drawn per step; the rest stay as empty slots.`)
  const references = new Map()
  const referenceFor = async (c) => {
    if (!references.has(c.id)) references.set(c.id, styleReference(c, ctx.vaultRoot))
    return references.get(c.id)
  }
  let drawn = 0
  let cursor = 0
  const worker = async () => {
    while (cursor < todo.length) {
      const job = todo[cursor]
      cursor += 1
      try {
        const out = await generateIllustration({
          card: job.card,
          subject: job.block.subject,
          shape: job.block.size,
          reference: await referenceFor(job.card),
          apiKey: ctx.apiKey,
          vaultRoot: ctx.vaultRoot,
          fetchImpl: ctx.fetchImpl,
        })
        job.block.src = out.src
        if (out.w && out.h) job.block.aspect = Math.round((out.w / out.h) * 1000) / 1000
        drawn += 1
      } catch (err) {
        failed.push(`Illustration "${job.block.subject.slice(0, 60)}": ${err.message}`)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(PARALLEL, todo.length) }, worker))
  return { program: next, drawn, failed }
}
