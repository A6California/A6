/**
 * Glance, one turn at a time: the auto glance at turn start, the `glance`
 * tool, the per-turn caps, the history line, and the journal counts.
 *
 * Shared with hosted: no I/O of its own. The host passes `render(plan)`,
 * which asks its client to draw the plan (shared/boardGlance.js) and returns
 * `{ dataUrl, mime, bytes, ms }` or `{ error }` (`{ error, timedOut: true }`
 * when its client did not answer in time). Same model sees the image; there
 * is no separate captioning call.
 *
 * Where the image goes:
 * - auto: into the user turn's content, next to the text note, with the key.
 * - tool: inside the tool result (image parts in a tool message are accepted
 *   by OpenRouter for the default model). The image rides on the result under
 *   GLANCE_IMAGE, a symbol key, so JSON copies of the result (SSE, ledger)
 *   never carry the bytes; toolMessageContent() turns it into content parts.
 * - later rounds of the same turn: the picture is sent once. An image read
 *   with glance on its id (`keep: true`) stays for the turn instead: reading
 *   or transcribing it takes more than the one round that sees it. Before each
 *   model round the loop calls dropUsedGlanceImages(); a glance image the
 *   model already saw in an earlier round becomes its key plus
 *   GLANCE_DROPPED_NOTE. What Em said or did after looking stays as is.
 * - history: images are never saved. The saved user row gets `looked`, one
 *   line such as `(looked at: area around "Trip")`, folded back into the
 *   text by historyForModel() on later turns.
 */

import { autoGlanceRequest, planGlancePictures, GLANCE_TARGETS } from '../../../shared/boardGlance.js'
import { reactionLabel } from '../../../shared/museReactions.js'

export const GLANCE_TOOL_NAME = 'glance'
export const GLANCE_TOOL_CAP = 2
export const GLANCE_AUTO_CAP = 1
// One more glance after a change lands, to check the result, even when the looks are spent.
export const GLANCE_CHECK_CAP = 1
export const GLANCE_IMAGE = Symbol.for('a6.glanceImage')
/** Extra pictures on a tool result (page-capture folds). Same one-round life as a glance. */
export const EXTRA_IMAGES = Symbol.for('a6.extraImages')
/** On a glance image part: its key text. Symbol keys never reach JSON. */
const GLANCE_PART_KEY = Symbol.for('a6.glanceKey')
/** On a glance image part: a model round has already carried it. */
const GLANCE_PART_SEEN = Symbol.for('a6.glanceSeen')
/** On a message: how many glance images were dropped from it. */
const GLANCE_MESSAGE_DROPPED = Symbol.for('a6.glanceDropped')
export const GLANCE_DROPPED_NOTE = '(picture already shown earlier this turn; use your observations and the key above. Look again only for a specific unresolved visual detail or a changed area.)'
const LOOKED_PREFIX = '(looked at: '

/** How target area works, said the same way in every glance description. */
export const GLANCE_AREA_TEXT = 'target area with area: { x, y, w, h } (board coordinates) is a closer look at that box: the smaller the box, the larger everything in it is drawn. A long narrow box comes back as up to 3 pictures in order, counted as one glance. When handwriting or a sketch would show clearly larger up close, the key gives its area.'

export const glanceToolSchema = Object.freeze({
  type: 'function',
  function: {
    name: GLANCE_TOOL_NAME,
    description: `A small picture of part of the board with numbered tags and a key (tag → shape id and label). Changed shapes are outlined; removed shapes and the old places of moved shapes show as dashed boxes. target: changes (since your last reply) | selection | view | shapeIds | area. Handwriting and sketches are rendered together as an image, including the surrounding strokes. ${GLANCE_AREA_TEXT} Text changes are already in your notes. Use this for orientation and sketch content. Text is a simplified preview with different wrapping and possible truncation, not proof of actual typography or clipping; use verify_visual for those claims when you have it. Up to 2 per turn, plus 1 more after a change lands to check the result.`,
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', enum: [...GLANCE_TARGETS] },
        shapeIds: { type: 'array', items: { type: 'string' }, description: 'For target shapeIds.' },
        area: {
          type: 'object',
          description: 'For target area: a box in board coordinates, the same x, y, w and h that items have.',
          properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } },
          required: ['x', 'y', 'w', 'h'],
        },
      },
      required: ['target'],
    },
  },
})

function imagePart(dataUrl, key = '', { keep = false } = {}) {
  // camelCase for the OpenRouter SDK, snake_case for plain OpenAI-style hosts.
  const part = { type: 'image_url', imageUrl: { url: dataUrl }, image_url: { url: dataUrl } }
  // A kept picture has no glance key, so dropUsedGlanceImages leaves it for the rest of the turn.
  return keep ? part : { ...part, [GLANCE_PART_KEY]: String(key || '') }
}

/**
 * Content for a tool message: text, plus the image when the result carries one.
 * With an image, the key is its own text part right before the picture (and
 * left out of the JSON), so dropping the picture later keeps the key once.
 */
export function toolMessageContent(payload) {
  const primary = payload && typeof payload === 'object' ? payload[GLANCE_IMAGE] : null
  const extras = payload && typeof payload === 'object' && Array.isArray(payload[EXTRA_IMAGES])
    ? payload[EXTRA_IMAGES]
    : []
  const images = []
  if (primary?.dataUrl) images.push({ dataUrl: primary.dataUrl, key: '', keep: primary.keep === true })
  for (const image of extras) {
    if (image?.dataUrl) images.push({ dataUrl: image.dataUrl, key: image.key || '' })
  }
  if (!images.length) return JSON.stringify(payload)
  const { key = '', ...rest } = payload
  const parts = [{ type: 'text', text: JSON.stringify(rest) }]
  if (key) parts.push({ type: 'text', text: String(key) })
  for (const image of images) parts.push(imagePart(image.dataUrl, image.key || key, { keep: image.keep }))
  return parts
}

/** The user turn with the auto glance: text first, then the picture. */
export function userContentWithGlance(text, glance) {
  if (!glance?.dataUrl) return text
  return [{ type: 'text', text: `${text}\n\n${glance.key}` }, imagePart(glance.dataUrl, glance.key)]
}

/**
 * Call before every model round of a turn (pure; mutates `messages` in place).
 * A glance image enters one round; in every later round it is replaced by its
 * key followed by GLANCE_DROPPED_NOTE. Other images are left alone.
 * Returns how many images this round would have carried but does not
 * (every glance dropped so far, still in the list): the journal's
 * imageRoundsSaved adds these up.
 */
export function dropUsedGlanceImages(messages) {
  let saved = 0
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== 'object') continue
    if (Array.isArray(message.content) && message.content.some((part) => part && GLANCE_PART_KEY in part)) {
      const parts = []
      let dropped = 0
      for (const part of message.content) {
        if (!part || !(GLANCE_PART_KEY in part)) {
          parts.push(part)
          continue
        }
        if (!part[GLANCE_PART_SEEN]) {
          part[GLANCE_PART_SEEN] = true
          parts.push(part)
          continue
        }
        dropped += 1
        const key = part[GLANCE_PART_KEY]
        const before = parts[parts.length - 1]
        if (key && before?.type === 'text' && before.text.endsWith(key)) {
          parts[parts.length - 1] = { ...before, text: `${before.text}\n${GLANCE_DROPPED_NOTE}` }
        } else {
          parts.push({ type: 'text', text: key ? `${key}\n${GLANCE_DROPPED_NOTE}` : GLANCE_DROPPED_NOTE })
        }
      }
      if (dropped) {
        message[GLANCE_MESSAGE_DROPPED] = (message[GLANCE_MESSAGE_DROPPED] || 0) + dropped
        message.content = parts.every((part) => part?.type === 'text')
          ? parts.map((part) => part.text).join('\n')
          : parts
      }
    }
    saved += message[GLANCE_MESSAGE_DROPPED] || 0
  }
  return saved
}

export function lookedLine(area) {
  return `${LOOKED_PREFIX}${area || 'part of the board'})`
}

function contentText(content, looked) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const text = content.filter((part) => part?.type === 'text').map((part) => part.text).join('\n\n')
  const hadImage = content.some((part) => part?.type === 'image_url')
  return hadImage && !looked ? [text, lookedLine()].filter(Boolean).join('\n\n') : text
}

/**
 * History for the model: never an image, and a glance becomes its one line.
 * Accepts rows from the client (role+content, optional `looked`) and from the vault.
 */
function reactedLine(ids) {
  if (!Array.isArray(ids)) return ''
  const labels = [...new Set(ids.map((id) => reactionLabel(id)).filter(Boolean))].slice(0, 6)
  return labels.length ? `(they reacted to this reply: ${labels.join(', ').toLowerCase()})` : ''
}

/** How many of the latest assistant rows get their tool line (empowered profile). */
const TOOL_TRACE_ROWS = 4

function toolTraceLine(trace) {
  if (!Array.isArray(trace)) return ''
  const parts = trace.slice(0, 6)
    .map((entry) => (entry && typeof entry.tool === 'string' && typeof entry.summary === 'string' ? entry.summary.slice(0, 140) : ''))
    .filter(Boolean)
  return parts.length ? `(tools used: ${parts.join('; ')})` : ''
}

/** Row indexes of the last few assistant rows that kept a tool trace. */
function traceRowIndexes(history) {
  const rows = []
  history.forEach((message, index) => {
    if (message?.role === 'assistant' && Array.isArray(message.toolTrace) && message.toolTrace.length) rows.push(index)
  })
  return new Set(rows.slice(-TOOL_TRACE_ROWS))
}

/**
 * `includeToolTrace` (empowered profile): the last few assistant rows that saved a `toolTrace`
 * get one `(tools used: ...)` line, so Em remembers what she did, not only what she said.
 */
export function historyForModel(history = [], { includeToolTrace = false } = {}) {
  const out = []
  const rows = Array.isArray(history) ? history : []
  const traced = includeToolTrace ? traceRowIndexes(rows) : new Set()
  for (const [index, message] of rows.entries()) {
    const content = message?.role ? rowContentForModel(message, traced.has(index)) : ''
    if (content) out.push({ role: message.role, content })
  }
  return out
}

/** One history row's words for the model: its text, what Em looked at, their reactions, and (traced) her tool line. */
function rowContentForModel(message, traced) {
  const looked = typeof message.looked === 'string' && message.looked.startsWith(LOOKED_PREFIX)
    ? message.looked.slice(0, 160)
    : ''
  let content = contentText(message.content, looked)
  if (looked && !content.includes(looked)) content = content ? `${content}\n\n${looked}` : looked
  // Reactions they put on your reply (shared/museReactions.js), as one line.
  const reacted = message.role === 'assistant' ? reactedLine(message.reacted) : ''
  if (reacted && content) content = `${content}\n\n${reacted}`
  const used = traced ? toolTraceLine(message.toolTrace) : ''
  if (used && content) content = `${content}\n\n${used}`
  return content
}

function idsInArgs(value, out, depth = 0) {
  if (depth > 4 || out.length > 200) return out
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const item of value.slice(0, 60)) idsInArgs(item, out, depth + 1)
  else if (value && typeof value === 'object') for (const item of Object.values(value).slice(0, 40)) idsInArgs(item, out, depth + 1)
  return out
}

/**
 * The board a glance plans from. It starts as the board the turn began with.
 * After an edit lands (stale()), the next glance reads the board again
 * through `refresh`, so it sees Em's own changes this turn: test run
 * 2026-11-22, a glance right after change_board made 8 shapes answered
 * "nothing changed on the board since your last reply", and one on the new
 * ids answered "none of those shape ids are on the board". With no mark from
 * an earlier reply, the turn's first board is what "changes" compares with.
 */
export function boardSinceTurnStart({ previous = null, current = null, refresh = null, viewport = null } = {}) {
  const start = current
  let now = current
  let nowViewport = viewport
  let dirty = false
  let changedThisTurn = false
  return {
    stale() {
      dirty = true
    },
    async read() {
      if (dirty && typeof refresh === 'function') {
        dirty = false
        const fresh = await Promise.resolve().then(refresh).catch(() => null)
        if (fresh?.shapes) {
          // The window's viewport rides on the fresh read: an edit may have moved the camera.
          const { viewport: freshViewport, ...index } = fresh
          now = index
          if (freshViewport) nowViewport = freshViewport
          changedThisTurn = true
        }
      }
      // Once Em has edited this turn, "changes" is what she changed since the turn began:
      // the person's own edits from before the turn are not hers to look at again.
      const compareWith = changedThisTurn ? start : previous
      return { previous: compareWith, current: now, viewport: nowViewport }
    },
  }
}

/** A turn's glance counts for the journal, or null when the turn drew none. Receipts show only when there were some. */
function glanceCounts(stats, receipts) {
  if (!stats.auto && !stats.tool && !stats.check && !receipts && !stats.refused && !stats.failed) return null
  return { ...stats, ...(receipts ? { receipts } : {}) }
}

/**
 * A render that gave no picture because the client did not answer: the host marks its
 * time-out (`timedOut: true`), or nothing came back at all. An answer with an error is not one.
 */
function renderGotNoAnswer(image) {
  if (image?.dataUrl) return false
  return image?.timedOut === true || !image?.error
}

/**
 * After a receipt's first look failed: is the look on the touched ids worth asking for?
 * Not when the client did not answer: the same silent window would only be waited on again.
 */
function receiptFallbackHelps(seen, ids) {
  return !seen.ok && !seen.noAnswer && ids.length > 0
}

/**
 * Draw a look's pictures one after another, so each has the client's whole time limit.
 * A client that did not answer is not asked again: the pictures before it are the answer.
 */
async function drawInOrder(plans, draw) {
  const pictures = []
  let failure = null
  for (const plan of plans) {
    const drawn = await draw(plan)
    if (drawn.ok) pictures.push(drawn)
    else failure = drawn
    if (drawn.noAnswer) break
  }
  return { pictures, failure }
}

const sizeOf = ({ plan }) => `${plan.width}×${plan.height}`

/** What a look answers: the key of each picture, their sizes, and the pictures in the same order. */
function lookAnswer({ pictures, missing }) {
  const [first, ...rest] = pictures
  const keys = pictures.map(({ plan }) => plan.key)
  if (missing) keys.push(`[${missing} more ${missing === 1 ? 'part' : 'parts'} of this area could not be drawn.]`)
  return {
    ok: true,
    key: keys.join('\n\n'),
    size: pictures.map(sizeOf).join(', '),
    [GLANCE_IMAGE]: { dataUrl: first.image.dataUrl, mime: first.image.mime },
    ...(rest.length ? { [EXTRA_IMAGES]: rest.map(({ plan, image }) => ({ dataUrl: image.dataUrl, key: plan.key.split('\n')[0] })) } : {}),
  }
}

/**
 * @param {object} options
 * @param {boolean} options.enabled host can render and the model takes images
 * @param {(plan: object) => Promise<object>} options.render
 * @param {object|null} options.previous board index at the end of the last reply
 * @param {object} options.current board index now
 * @param {object|null} [options.viewport]
 * @param {{ point: {x, y}, shapeId?: string|null }|null} [options.focus] a comment pin: the auto glance centres on it
 * @param {boolean} [options.includeExistingInk] Re-send selected/visible ink on later turns, since history has no images.
 * @param {() => Promise<object|null>} [options.refresh] the board index now (and the window viewport, when known), read again after an edit landed (null: keep the one held)
 * @param {number} [options.toolCap] glance tool calls per turn (default GLANCE_TOOL_CAP; the empowered profile passes more)
 * @param {() => number} [options.now]
 */
export function createGlanceTurn({ enabled = false, render, previous = null, current = null, viewport = null, focus = null, includeExistingInk = false, refresh = null, toolCap = GLANCE_TOOL_CAP, now = () => Date.now() } = {}) {
  const stats = { auto: 0, tool: 0, check: 0, refused: 0, failed: 0, bytes: 0, renderMs: 0, keyIdsUsed: false, imageRoundsSaved: 0 }
  let changedSinceLook = false
  // Receipts are counted apart so the counts of a turn without one are unchanged.
  let receipts = 0
  const keyIds = new Set()
  const areas = []
  const autoRequest = () => autoGlanceRequest(previous, current, { viewport, includeExistingInk })
  const board = boardSinceTurnStart({ previous, current, refresh, viewport })

  /** One picture, drawn by the client and counted. */
  async function draw(plan) {
    const started = now()
    let image = null
    try {
      image = await render(plan)
    } catch (error) {
      image = { error: error?.message || 'render failed' }
    }
    if (!image?.dataUrl) {
      stats.failed += 1
      const reason = image?.error ? `the board could not draw it (${String(image.error).slice(0, 80)})` : 'the board did not answer in time'
      return { ok: false, reason, ...(renderGotNoAnswer(image) ? { noAnswer: true } : {}) }
    }
    stats.bytes += Number(image.bytes) || Math.round(image.dataUrl.length * 0.75)
    stats.renderMs += Number.isFinite(Number(image.ms)) ? Math.round(Number(image.ms)) : now() - started
    for (const id of plan.keyIds) keyIds.add(id)
    areas.push(plan.area)
    return { ok: true, plan, image }
  }

  /** One look: `plan` and `image` are its first picture, `pictures` all of them (a long area has several). */
  async function look(target, shapeIds, { point = null, area = null } = {}) {
    const seenBoard = await board.read()
    const planned = planGlancePictures({ target, previous: seenBoard.previous, current: seenBoard.current, viewport: seenBoard.viewport, shapeIds, point, area })
    if (!planned.ok) return { ok: false, reason: planned.reason }
    const { pictures, failure } = await drawInOrder(planned.plans, draw)
    if (!pictures.length) return failure
    return { ok: true, plan: pictures[0].plan, image: pictures[0].image, pictures, missing: planned.plans.length - pictures.length }
  }

  return {
    /** Visual changes, eligible existing ink, or a comment pin qualify for auto glance. */
    wantsAuto() {
      if (!enabled) return false
      return Boolean(focus?.point) || Boolean(autoRequest())
    },
    /**
     * Turn start: `{ dataUrl, key }` for userContentWithGlance, or null. At most one per turn.
     * A comment pin (options.focus) always gets one, centred on the pin, in place of the changes glance.
     */
    async auto() {
      if (!this.wantsAuto() || stats.auto >= GLANCE_AUTO_CAP) return null
      const request = autoRequest()
      const seen = focus?.point
        ? await look('point', focus.shapeId ? [focus.shapeId] : [], { point: focus.point })
        : await look(request.target, request.shapeIds)
      if (!seen.ok) return null
      stats.auto += 1
      return { dataUrl: seen.image.dataUrl, key: seen.plan.key }
    },
    /** The glance tool. Factual results; after the cap, a plain "limit reached". */
    async tool(args = {}) {
      if (!enabled) return { ok: false, reason: 'glance is not available here' }
      // The looks spent before a change must not leave Em unable to check it.
      const slot = stats.tool < toolCap ? 'tool'
        : changedSinceLook && stats.check < GLANCE_CHECK_CAP ? 'check'
          : null
      if (!slot) {
        stats.refused += 1
        return { ok: false, reason: `limit reached: ${toolCap} glances per turn${stats.check ? ', and the check after your change is used' : ''}` }
      }
      const target = typeof args.target === 'string' ? args.target : 'changes'
      // Calls in one round run side by side: hold the slot before drawing.
      stats[slot] += 1
      const wasChanged = changedSinceLook
      changedSinceLook = false
      const seen = await look(target, args.shapeIds, { area: args.area })
      if (!seen.ok) {
        stats[slot] -= 1
        changedSinceLook = wasChanged
        return { ok: false, reason: seen.reason }
      }
      return lookAnswer(seen)
    },
    /**
     * The picture of what an edit just changed, for the edit's own answer. Costs no look and no check:
     * it reads the board again, tries what changed this turn, then falls back to the ids the edit touched.
     * When the window did not answer the first look in time there is no fallback: one time-out is the whole wait.
     * `{ ok: false }` when it cannot be drawn; the edit's answer then says so in words
     * (NO_VISUAL_RECEIPT in src/runtime/empowered-turn.js): no picture of this edit, glance to see it.
     */
    async receipt(touchedIds = []) {
      if (!enabled) return { ok: false }
      const ids = [...new Set(Array.isArray(touchedIds) ? touchedIds.filter((id) => typeof id === 'string' && id) : [])].slice(0, 40)
      let seen = await look('changes').catch(() => ({ ok: false }))
      if (receiptFallbackHelps(seen, ids)) seen = await look('shapeIds', ids).catch(() => ({ ok: false }))
      if (!seen.ok) return { ok: false }
      receipts += 1
      return lookAnswer(seen)
    },
    /** A change landed on the board: the next glance may use the check slot. */
    noteBoardChanged() {
      changedSinceLook = true
      board.stale()
    },
    /** Every tool call after a glance: did it use an id from a key? */
    sawToolCall(toolCall) {
      if (!keyIds.size || toolCall?.name === GLANCE_TOOL_NAME || stats.keyIdsUsed) return
      let args = toolCall?.arguments
      if (typeof args === 'string') {
        try { args = JSON.parse(args) } catch { /* plain string */ }
      }
      if (idsInArgs(args, []).some((value) => keyIds.has(value))) stats.keyIdsUsed = true
    },
    /** The loop's count of later rounds that did not carry a glance image. */
    noteImageRoundsSaved(n) {
      if (Number.isFinite(Number(n)) && Number(n) > 0) stats.imageRoundsSaved += Math.round(Number(n))
    },
    /** One line for the saved history, or null when Em did not look. */
    historyLine() {
      if (!areas.length) return null
      return lookedLine([...new Set(areas)].slice(0, 2).join('; '))
    },
    /** Journal: counts only. */
    counts() {
      return glanceCounts(stats, receipts)
    },
  }
}
