import { resolveA6Model } from '../../agent/shared/a6ModelRegistry.js'
import { sendChatCompletion } from '../../agent/shared/modelGateway.js'

const DEFAULT_MAX_RESPONSE_CHARS = 5000

export function consumeVisualReviewBudget(ctx) {
  const budget = ctx?.visualReviewBudget
  if (!budget) return { ok: true, used: 0, max: null }
  const max = Number.isFinite(budget.max) ? budget.max : 2
  const used = Number.isFinite(budget.used) ? budget.used : 0
  if (used >= max) {
    return { ok: false, used, max, reason: 'visual-review-budget-exhausted' }
  }
  budget.used = used + 1
  return { ok: true, used: budget.used, max }
}

/**
 * A capture that never reaches a vision model should not spend the review
 * budget. Releasing the reservation keeps one bounded transport retry usable.
 */
export function releaseVisualReviewBudget(ctx) {
  const budget = ctx?.visualReviewBudget
  if (!budget) return { used: 0, max: null }
  const max = Number.isFinite(budget.max) ? budget.max : 2
  const used = Number.isFinite(budget.used) ? budget.used : 0
  budget.used = Math.max(0, used - 1)
  return { used: budget.used, max }
}

/**
 * The board under review, as the window holds it after the capture (which
 * waited for the layout to settle), else this turn's copy (A6-589).
 */
export async function reviewedBoard(ctx) {
  const read = ctx.clientBridge?.readBoard ? await Promise.resolve(ctx.clientBridge.readBoard()).catch(() => null) : null
  return read || ctx.getStoreState?.()?.shapes || {}
}

const ROW_TOLERANCE = 2
const isConnector = shape => shape?.type === 'arrow' || shape?.type === 'line'
/** What a reviewer would call a connector's end: its name, else its words. */
const endName = (shape) => {
  if (!shape) return ''
  const text = shape.meta?.name || shape.props?.text || shape.props?.content || shape.props?.label || shape.props?.name || ''
  return String(text).replace(/\s+/g, ' ').trim().toLowerCase()
}
const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'your', 'screen', 'page', 'button', 'link', 'box', 'card'])
const wordsOf = text => String(text || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
/** True when the finding mentions an end by one of its own distinctive words, as a whole word. */
const mentions = (findingWords, name) => {
  const words = wordsOf(name).filter(w => w.length >= 3 && !STOP_WORDS.has(w))
  return words.length > 0 && words.some(w => findingWords.has(w))
}
// Words any missing-arrow note can use without naming what it is about.
const GENERIC_WORDS = new Set([
  ...STOP_WORDS, 'a', 'an', 'is', 'are', 'was', 'be', 'it', 'its', 'to', 'of', 'on', 'in', 'at', 'there', 'this', 'that', 'these', 'those',
  'one', 'two', 'any', 'some', 'each', 'all', 'should', 'between', 'connect', 'connects', 'connecting', 'connected', 'not', 'no', 'does',
  'arrow', 'arrows', 'connector', 'connectors', 'links', 'line', 'lines', 'flow', 'missing', 'absent', 'lack', 'lacks', 'drawn', 'shown',
  'visible', 'present', 'rendered', 'show', 'isn', 't', 'screens', 'pages', 'step', 'steps', 'boxes', 'cards', 'parts', 'items', 'them',
  // How a reviewer talks about the picture, not about a part (A6-593).
  'mentioned', 'brief', 'measured', 'image', 'picture', 'capture', 'captured', 'metadata', 'a6', 'by', 'as', 'but', 'seen', 'see',
  'appear', 'appears', 'clearly', 'expected', 'described', 'listed', 'geometry', 'facts', 'cannot', 'can', 'could',
  'layout', 'fails', 'fail', 'display', 'displays', 'requested', 'asked', 'draw', 'render', 'find', 'connecting',
])
/** A note that names nothing beyond "an arrow is missing". */
const isVague = words => [...words].every(w => GENERIC_WORDS.has(w) || w.length < 3)

/**
 * What A6 measured on the board under the reviewed pages (A6-589): the
 * connectors drawn between parts, and whether each `multiples` set's slot
 * rows line up across its members. A picture can mislead a vision model;
 * geometry does not, so these facts go to the reviewer and settle its
 * findings about them.
 *
 * @param {object} shapes  board shape map (id -> shape)
 * @param {string[]} rootIds  the reviewed pages
 */
export function layoutGeometryFacts(shapes = {}, rootIds = []) {
  const all = Object.values(shapes || {}).filter(Boolean)
  const kids = new Map()
  for (const shape of all) {
    if (!shape.parentId) continue
    if (!kids.has(shape.parentId)) kids.set(shape.parentId, [])
    kids.get(shape.parentId).push(shape)
  }
  const inside = new Set()
  const stack = rootIds.filter(id => shapes[id])
  while (stack.length) {
    const id = stack.pop()
    if (inside.has(id)) continue
    inside.add(id)
    for (const kid of kids.get(id) || []) stack.push(kid.id)
  }

  const connectors = all
    .filter(shape => isConnector(shape) && !inside.has(shape.id))
    .map(shape => ({ id: shape.id, from: shape.props?.startBinding?.shapeId, to: shape.props?.endBinding?.shapeId }))
    .filter(link => (link.from && inside.has(link.from)) || (link.to && inside.has(link.to)))
    .map(link => ({
      ...link,
      bound: Boolean(link.from && link.to && shapes[link.from] && shapes[link.to]),
      ends: [endName(shapes[link.from]), endName(shapes[link.to])],
    }))

  const byPlace = (a, b) => (a.y - b.y) || (a.x - b.x)
  const flow = id => (kids.get(id) || []).filter(kid => !isConnector(kid)).sort(byPlace)
  const multiples = []
  for (const id of inside) {
    const frame = shapes[id]
    if (frame?.type !== 'frame' || frame.props?.layout?.mode !== 'multiples') continue
    const members = flow(id)
    // Members on one visual row; slot k lines up among members built the same
    // way up to k, as the solver lines them up (flowLayout.js).
    const rows = []
    for (const member of members) {
      const row = rows.find(r => Math.abs(r[0].y - member.y) <= ROW_TOLERANCE)
      if (row) row.push(member)
      else rows.push([member])
    }
    let drift = 0
    let checked = 0
    for (const row of rows) {
      const slots = row.map(member => flow(member.id))
      const longest = Math.max(0, ...slots.map(s => s.length))
      for (let k = 0; k < longest; k++) {
        const groups = new Map()
        slots.forEach((s, i) => {
          if (!s[k]) return
          const signature = s.slice(0, k + 1).map(c => c.type).join('>')
          if (!groups.has(signature)) groups.set(signature, [])
          groups.get(signature).push(s[k].y - row[i].y)
        })
        for (const tops of groups.values()) {
          if (tops.length < 2) continue
          checked += 1
          drift = Math.max(drift, Math.max(...tops) - Math.min(...tops))
        }
      }
    }
    multiples.push({ id, name: frame.meta?.name || null, members: members.length, rowsChecked: checked, drift: Math.round(drift), aligned: drift <= ROW_TOLERANCE })
  }
  return { connectors, multiples }
}

const ALIGN_WORDS = /\b(misalign\w*|align\w*|line(?:s|d)? up|lining up|offset|uneven|not level|stagger\w*)\b/i
const ROW_WORDS = /\b(rows?|labels?|slots?|members?|columns?|across|cards?|stages?)\b/i
const CONNECTOR_WORDS = /\b(arrows?|connectors?|links?|lines? between|flow)\b/i
const MISSING_WORDS = /\b(missing|absent|lacks?|no (?:arrow|connector|link)|not (?:drawn|shown|visible|present|rendered|connected)|does not (?:show|connect)|isn't (?:drawn|shown)|fails? to (?:display|show|draw|render)|(?:can't|cannot) (?:see|find))\b/i

/**
 * Drop reviewer findings that the measured board contradicts (A6-589): a
 * connector called missing when it is drawn and bound at both ends, and set
 * rows called misaligned when every slot row lines up. What was dropped is
 * kept in `overruled`, so the receipt says what the picture got wrong.
 *
 * A missing-connector finding is overruled only when the board settles it:
 * a vague note ("an arrow is missing") when every connector the build asked for
 * (`expectedConnectorIds`) is drawn and bound, or a note that names both ends
 * of a bound connector, word for word. A vague
 * "an arrow is missing" with no expectations to check against is kept, so one
 * drawn arrow can never clear a note about another that really is missing.
 *
 * @param {object} [options]
 * @param {string[]} [options.expectedConnectorIds]  connectors this build created
 */
export function reconcileReviewWithGeometry(review, facts, { expectedConnectorIds = [] } = {}) {
  if (!review || !Array.isArray(review.findings) || !facts) return review
  const boundIds = new Set(facts.connectors.filter(link => link.bound).map(link => link.id))
  const expected = (expectedConnectorIds || []).filter(Boolean)
  const allExpectedDrawn = expected.length > 0 && expected.every(id => boundIds.has(id))
  const namedAndDrawn = words => facts.connectors.some(link => link.bound && mentions(words, link.ends?.[0]) && mentions(words, link.ends?.[1]))
  const rowsAligned = facts.multiples.length > 0 && facts.multiples.every(set => set.aligned)
  const overruled = []
  const findings = review.findings.filter((finding) => {
    const text = `${finding.area || ''} ${finding.issue || ''}`
    if (CONNECTOR_WORDS.test(text) && MISSING_WORDS.test(text)) {
      const words = new Set(wordsOf(finding.issue || text))
      // "All drawn" settles only a note that names nothing; a note that names
      // an arrow is settled only by that arrow.
      if (allExpectedDrawn && isVague(words)) {
        overruled.push({ ...finding, by: `all ${expected.length} connector${expected.length === 1 ? '' : 's'} this build drew are bound at both ends` })
        return false
      }
      if (namedAndDrawn(words)) {
        overruled.push({ ...finding, by: 'the connector it names is drawn and bound at both ends' })
        return false
      }
      return true
    }
    if (rowsAligned && ALIGN_WORDS.test(text) && ROW_WORDS.test(text)) {
      overruled.push({ ...finding, by: 'measured: every set row lines up across its members' })
      return false
    }
    return true
  })
  if (!overruled.length) return review
  const blocking = findings.some(finding => finding.severity === 'error' || finding.severity === 'warning')
  return {
    ...review,
    ok: review.ok === false && !blocking ? true : review.ok,
    findings,
    overruled,
  }
}

/** The measured facts as lines for the reviewer. */
function geometryLines(facts) {
  if (!facts) return []
  const lines = []
  if (facts.connectors.length) {
    const bound = facts.connectors.filter(link => link.bound).length
    lines.push(`A6 measured ${facts.connectors.length} connector arrow(s) on this layout, ${bound} bound at both ends; they are drawn in the image.`)
  }
  for (const set of facts.multiples) {
    lines.push(`A6 measured the set "${set.name || set.id}" (${set.members} members): slot rows ${set.aligned ? 'line up across members' : `drift by up to ${set.drift}px`}.`)
  }
  return lines
}

function stripJsonFence(value) {
  return String(value || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
}

export function parseVisualReviewResponse(raw) {
  const text = stripJsonFence(raw)
  if (!text) {
    return { ok: null, findings: [], impression: '', note: 'Vision model returned an empty response.' }
  }

  try {
    const parsed = JSON.parse(text)
    const findings = Array.isArray(parsed.findings)
      ? parsed.findings.slice(0, 8).map((finding) => ({
          severity: ['error', 'warning', 'note'].includes(finding?.severity) ? finding.severity : 'note',
          area: String(finding?.area || 'layout').slice(0, 80),
          issue: String(finding?.issue || '').slice(0, 220),
          recommendation: String(finding?.recommendation || '').slice(0, 220),
        })).filter(finding => finding.issue)
      : []
    return {
      ok: typeof parsed.ok === 'boolean' ? parsed.ok : findings.every(finding => finding.severity === 'note'),
      ...(Number.isFinite(parsed.styleMatch) ? { styleMatch: Math.max(0, Math.min(4, Math.round(parsed.styleMatch))) } : {}),
      findings,
      impression: String(parsed.impression || '').slice(0, 400),
      model: parsed.model,
    }
  } catch {
    return {
      ok: null,
      findings: [{
        severity: 'note',
        area: 'visual-review',
        issue: text.slice(0, DEFAULT_MAX_RESPONSE_CHARS),
        recommendation: 'Treat this as an unstructured visual note; rerun review if a structured decision is needed.',
      }],
      impression: '',
      note: 'Vision model returned non-JSON output.',
    }
  }
}

function buildSystemPrompt() {
  return `You are a visual QA reviewer for A6 canvas layout artifacts.

Assess the rendered image like a human looking at the canvas. Focus on visible design quality and layout integrity, not source code.

Return ONLY valid JSON:
{
  "ok": boolean,
  "impression": "one concise sentence",
  "findings": [
    {
      "severity": "error" | "warning" | "note",
      "area": "title | thesis | insight cards | callout | action strip | frame | overall",
      "issue": "human-visible issue",
      "recommendation": "concrete fix"
    }
  ]
}

Use "error" for visible overlap, clipping, unreadable text, duplicate stacked frames, missing required content, or severe intent mismatch.
Use "warning" for weak density, awkward whitespace, alignment drift, low contrast, or hierarchy problems.
Use "note" for subjective polish suggestions.
If the layout looks clean and aligned with intent, return ok true and an empty findings array.`
}

function buildStyleSystemPrompt() {
  return `You check pages an assistant drew in a saved visual style. The first image is the drawn page or series; any later images are the style's reference images.

Judge whether the drawn pages read as the same style as the references: palette, type pairing, grid and margins, spacing and density, hierarchy, recurring furniture (counters, footers, rules, panels). Do not ask for a pixel copy or the references' words. Also catch overlap, clipping, unreadable type, empty or crammed pages.

Return ONLY valid JSON:
{
  "ok": boolean,
  "impression": "one concise sentence",
  "styleMatch": 0-4,
  "findings": [
    {
      "severity": "error" | "warning" | "note",
      "area": "page N | series | palette | type | grid | spacing | hierarchy | furniture",
      "issue": "what a person would notice",
      "recommendation": "a fix in content terms: shorten, split, add or drop a block, change an icon"
    }
  ]
}

"error": overlap, clipping, unreadable type, or the pages clearly do not read as the style.
"warning": weaker hierarchy, uneven density across the series, missing furniture the references always show.
"note": polish. styleMatch 4 = reads as the same system; 2 = recognisably related; 0 = unrelated.
Return ok true when there is no error or warning.`
}

function buildUserText(context = {}) {
  const parts = [
    `Review reason: ${context.reason || 'Assess the rendered layout artifact.'}`,
  ]
  if (context.intent) parts.push(`User intent / brief: ${String(context.intent).slice(0, 1800)}`)
  if (context.templateId) parts.push(`Template: ${context.templateId}${context.variantId ? ` (${context.variantId})` : ''}`)
  if (context.frameId) parts.push(`Frame id: ${context.frameId}`)
  if (Array.isArray(context.recommendations) && context.recommendations.length) {
    parts.push(`Known compiler recommendations: ${context.recommendations.slice(0, 8).map(item => `${item.slotId || item.role || 'slot'}:${item.reason || item.recommendations?.[0] || 'review'}`).join('; ')}`)
  }
  if (context.style) parts.push(`Style card: ${String(context.style).slice(0, 1600)}`)
  if (context.pageCount > 1) parts.push(`The image shows ${context.pageCount} pages of one series, left to right, top to bottom.`)
  if (context.referenceCount) parts.push(`${context.referenceCount} reference image(s) follow the drawn pages.`)
  const measured = geometryLines(context.geometry)
  if (measured.length) parts.push(`Measured on the board (trust these over the picture):\n${measured.join('\n')}`)
  parts.push('Check for human-visible overlap, clipping, underfilled panels, misalignment, poor contrast, weak hierarchy, and whether the design matches the stated intent.')
  return parts.join('\n')
}

export async function runVisualLayoutReview({ dataUrl, context = {}, apiKey, referenceUrls = [], fetchImpl = fetch } = {}) {
  if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    return { ok: null, findings: [], error: 'Visual review requires a data:image/* URL.' }
  }
  if (!apiKey) {
    return { ok: null, findings: [], error: 'OpenRouter API key not configured.' }
  }

  const model = context.visionModel || resolveA6Model('imageDescribe')
  try {
    const apiResponse = await sendChatCompletion({
      apiKey,
      title: 'A6 visual layout review',
      fetchImpl,
      body: {
        model,
        messages: [
          { role: 'system', content: context.style ? buildStyleSystemPrompt() : buildSystemPrompt() },
          {
            role: 'user',
            content: [
              { type: 'text', text: buildUserText({ ...context, referenceCount: referenceUrls.length }) },
              { type: 'image_url', image_url: { url: dataUrl } },
              ...referenceUrls.map(url => ({ type: 'image_url', image_url: { url } })),
            ],
          },
        ],
        max_tokens: context.style ? 1200 : 900,
        temperature: 0.1,
      },
    })

    if (!apiResponse.ok) {
      const errText = await apiResponse.text().catch(() => '')
      return { ok: null, findings: [], model, error: `Vision review failed (${apiResponse.status}): ${errText.slice(0, 240)}` }
    }

    const result = await apiResponse.json()
    const raw = String(result?.choices?.[0]?.message?.content || '').slice(0, DEFAULT_MAX_RESPONSE_CHARS)
    return {
      ...parseVisualReviewResponse(raw),
      model,
      tokens: result?.usage?.total_tokens ?? null,
    }
  } catch (error) {
    return { ok: null, findings: [], model, error: `Vision review failed: ${error.message}` }
  }
}
