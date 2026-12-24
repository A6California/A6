import { planGlance } from '../../shared/boardGlance.js'
import { buildBoardIndex } from '../../shared/boardIndex.js'
import { buildStoreState } from '../../shared/storeState.js'
import { renderGlance } from '../canvas-engine/export/glanceRenderer.js'
import { applyWorkspaceView, findAppPlaces, navigateAppTo } from './appNavigator.js'
import { navigateAction } from './canvas-actions/navigateActions.js'
import { collectCanvasContext } from './museLocalClient.js'

const DEFAULT_MAX_DATA_URL_BYTES = 140_000
const DEFAULT_MAX_IMAGE_DIM = 1024
const MAX_READ_ITEMS = 15
const MAX_ITEM_TEXT_CHARS = 1500

function richTextPlain(node) {
  if (Array.isArray(node)) return node.map(richTextPlain).join(' ')
  if (!node || typeof node !== 'object') return ''
  const own = typeof node.text === 'string' ? node.text : ''
  const children = Array.isArray(node.content) ? richTextPlain(node.content) : ''
  return [own, children].filter(Boolean).join(node.type === 'paragraph' ? '\n' : ' ')
}

function extractShapeBody(props) {
  const raw = props.content || props.text || richTextPlain(props.richText) || props.htmlContent || ''
  return String(raw || '').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ').trim()
}

function extractShapeTitle(props) {
  return String(props.title || props.label || props.name || props.alt || '').trim()
}

function shapeFullText(shape) {
  if (!shape) return ''
  const props = shape.props || {}
  const cleanBody = extractShapeBody(props)
  const title = extractShapeTitle(props)
  const summary = String(shape.meta?.visualSummary || '').trim()
  const parts = [title, cleanBody, summary && !cleanBody ? summary : ''].filter(Boolean)
  const joined = [...new Set(parts)].join(' — ')
  return joined.length > MAX_ITEM_TEXT_CHARS ? `${joined.slice(0, MAX_ITEM_TEXT_CHARS - 1)}…` : joined
}

function findMatchingShapeIds(shapes, query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return []
  return (shapes || [])
    .filter((shape) => shapeFullText(shape).toLowerCase().includes(q))
    .slice(0, 20)
    .map((shape) => shape.id)
}

function resolveRequestedIds(args, shapes) {
  const direct = Array.isArray(args?.shapeIds) ? args.shapeIds.filter(Boolean) : []
  if (direct.length) {
    const valid = new Set((shapes || []).map((s) => s.id))
    return direct.filter((id) => valid.has(id))
  }
  if (args?.query) return findMatchingShapeIds(shapes, args.query)
  return []
}

function loadHtmlImage(src, ImageCtor = globalThis.Image) {
  return new Promise((resolve, reject) => {
    const img = new ImageCtor()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Image decode failed'))
    img.src = src
  })
}

function drawScaledJpeg(img, scale, quality, doc) {
  const canvas = doc.createElement('canvas')
  canvas.width = Math.max(1, Math.round(img.width * scale))
  canvas.height = Math.max(1, Math.round(img.height * scale))
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', quality)
}

function isValidDataUrlImage(dataUrl) {
  return typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')
}

function canTranscode(doc, ImageCtor) {
  return Boolean(doc?.createElement && ImageCtor)
}

function offBoardError(ctx) {
  if (ctx?.onBoard === false || ctx?.surfaceId === '') {
    return { ok: false, error: 'No board is open right now — open a board first.' }
  }
  return null
}

/**
 * Keep encoded board images small enough to travel reliably over a WebRTC DataChannel.
 */
export async function fitImageForDataChannel(
  dataUrl,
  { maxBytes = DEFAULT_MAX_DATA_URL_BYTES, maxDim = DEFAULT_MAX_IMAGE_DIM, doc = globalThis.document, ImageCtor = globalThis.Image } = {},
) {
  if (!isValidDataUrlImage(dataUrl)) return ''
  if (dataUrl.length <= maxBytes) return dataUrl
  if (!canTranscode(doc, ImageCtor)) return ''

  const img = await loadHtmlImage(dataUrl, ImageCtor).catch(() => null)
  if (!img?.width || !img?.height) return ''
  const baseScale = Math.min(1, maxDim / Math.max(img.width, img.height))
  const attempts = [
    [baseScale, 0.75],
    [baseScale * 0.75, 0.55],
    [baseScale * 0.55, 0.45],
    [baseScale * 0.4, 0.4],
  ]
  for (const [scale, quality] of attempts) {
    const encoded = drawScaledJpeg(img, scale, quality, doc)
    if (encoded.length <= maxBytes) return encoded
  }
  return ''
}

function mapGlanceTarget(target, shapeIds, context) {
  if (target === 'selection') return { target: 'selection', shapeIds: [] }
  if (target === 'items') return { target: 'shapeIds', shapeIds: Array.isArray(shapeIds) ? shapeIds : [] }
  if (target === 'board') {
    const allIds = (context.shapes || []).map((s) => s.id).filter(Boolean)
    return { target: 'shapeIds', shapeIds: allIds }
  }
  return { target: 'view', shapeIds: [] }
}

/**
 * Render a live board glance image fitted for the Realtime WebRTC data channel.
 */
export async function captureBoardGlanceImage({ target = 'view', shapeIds = [], editor, deps = {} } = {}) {
  const collect = deps.collectCanvasContext || collectCanvasContext
  const render = deps.renderGlance || renderGlance
  const fit = deps.fitImageForDataChannel || fitImageForDataChannel

  const canvasCtx = collect(editor)
  const boardIndex = buildBoardIndex(buildStoreState(canvasCtx))
  const mapped = mapGlanceTarget(target, shapeIds, canvasCtx)
  const planned = planGlance({
    target: mapped.target,
    shapeIds: mapped.shapeIds,
    current: boardIndex,
    viewport: canvasCtx.viewport,
  })
  if (!planned.ok) return { ok: false, error: planned.reason }

  const byId = Object.fromEntries((canvasCtx.shapes || []).map((s) => [s.id, s]))
  const rendered = await render(planned.plan, { shapes: byId })
  const dataUrl = await fit(rendered.dataUrl)
  return {
    ok: Boolean(dataUrl),
    dataUrl,
    legend: planned.plan.key,
    shapeCount: planned.plan.shapeIds.length,
    width: rendered.width,
    height: rendered.height,
  }
}

function handleFocusTool(args, ctx) {
  const blocked = offBoardError(ctx)
  if (blocked) return blocked
  const nav = ctx.navigate || navigateAction
  const collect = ctx.collect || collectCanvasContext
  const shapes = collect(ctx.editor).shapes || []
  const ids = resolveRequestedIds(args, shapes)
  if (!ids.length) return { ok: false, error: 'No matching board items found.' }
  if (args?.highlight !== false) {
    nav(ctx.editor, { operation: 'highlight_group', shape_ids: ids, label: args?.label, ttlMs: 8000 })
  }
  if (!ctx.cameraFollow) {
    return { ok: true, highlighted: ids.length, cameraMoved: false, reason: 'camera_locked' }
  }
  ctx.noteEmCameraMove?.(1500)
  const res = nav(ctx.editor, { operation: 'focus', shape_ids: ids })
  return { ok: Boolean(res?.success), focused: ids.length, cameraMoved: Boolean(res?.success) }
}

const VIEW_OP_BY_ACTION = Object.freeze({
  zoom_in: () => ({ operation: 'zoom_in' }),
  zoom_out: () => ({ operation: 'zoom_out' }),
  fit_board: () => ({ operation: 'fit' }),
  fit_selection: () => ({ operation: 'zoom_to_selection' }),
  reset_zoom: (args) => ({ operation: 'zoom', level: Number.isFinite(args?.level) ? args.level : 1 }),
  pan: (args) => ({ operation: 'pan', dx: args?.dx ?? 0, dy: args?.dy ?? 0 }),
  region: (args) => ({ operation: 'camera_zoom_to_region', region: args?.region || 'center' }),
})

function handleAdjustViewTool(args, ctx) {
  const blocked = offBoardError(ctx)
  if (blocked) return blocked
  if (!ctx.cameraFollow) {
    return { ok: false, reason: 'camera_locked', message: 'Camera follow is paused by the user.' }
  }
  const buildOp = VIEW_OP_BY_ACTION[args?.action]
  if (!buildOp) return { ok: false, error: `Unsupported view action: ${args?.action || ''}` }
  const nav = ctx.navigate || navigateAction
  ctx.noteEmCameraMove?.(1400)
  const res = nav(ctx.editor, buildOp(args))
  if (!res?.success) return { ok: false, error: res?.error || 'Could not move the camera.' }
  return { ok: true, action: args.action, camera: res.camera || null }
}

function handleHighlightTool(args, ctx) {
  const blocked = offBoardError(ctx)
  if (blocked) return blocked
  const nav = ctx.navigate || navigateAction
  const ids = Array.isArray(args?.shapeIds) ? args.shapeIds.filter(Boolean) : []
  if (!ids.length) return { ok: false, error: 'Provide at least one shapeId to highlight.' }
  const res = nav(ctx.editor, { operation: 'highlight_group', shape_ids: ids, label: args?.label, ttlMs: 8000 })
  return { ok: Boolean(res?.success), highlighted: res?.highlighted || 0 }
}

function handleTourTool(args, ctx) {
  const blocked = offBoardError(ctx)
  if (blocked) return blocked
  if (!ctx.cameraFollow) {
    return { ok: false, reason: 'camera_locked', message: 'Camera follow is paused by the user.' }
  }
  const nav = ctx.navigate || navigateAction
  const ids = Array.isArray(args?.shapeIds) ? args.shapeIds.filter(Boolean) : []
  if (!ids.length) return { ok: false, error: 'Provide shapeIds for the tour.' }
  const holdMs = Number.isFinite(Number(args?.holdMs)) ? Math.max(400, Number(args.holdMs)) : 1400
  ctx.noteEmCameraMove?.(ids.length * (holdMs + 800) + 1200)
  nav(ctx.editor, { operation: 'highlight_group', shape_ids: ids, ttlMs: ids.length * (holdMs + 800) })
  const res = nav(ctx.editor, { operation: 'camera_narrate_shapes', shape_ids: ids, hold_ms: holdMs, transition_ms: 700 })
  return { ok: Boolean(res?.success), visited: res?.narrated || 0 }
}

function inViewport(shape, vp) {
  if (!vp) return false
  const w = shape.w ?? 0
  const h = shape.h ?? 0
  return shape.x < vp.x + vp.width && shape.x + w > vp.x && shape.y < vp.y + vp.height && shape.y + h > vp.y
}

function hasExplicitItemFilter(args) {
  return (Array.isArray(args?.shapeIds) && args.shapeIds.length > 0) || Boolean(String(args?.query || '').trim())
}

function selectItemsToRead(args, canvasCtx) {
  const shapes = canvasCtx.shapes || []
  const explicitIds = resolveRequestedIds(args, shapes)
  if (explicitIds.length) {
    const idSet = new Set(explicitIds)
    return shapes.filter((s) => idSet.has(s.id))
  }
  if (hasExplicitItemFilter(args)) return []
  if (args?.scope === 'selection') return canvasCtx.selectedShapes || []
  if (args?.scope === 'viewport') return shapes.filter((s) => inViewport(s, canvasCtx.viewport))
  return shapes
}

function attachWorkInProgress(payload, ctx) {
  const status = ctx.getBoardWorkStatus?.()
  return status ? { ...payload, boardWorkInProgress: status } : payload
}

function handleReadItemsTool(args, ctx) {
  const blocked = offBoardError(ctx)
  if (blocked) return blocked
  const collect = ctx.collect || collectCanvasContext
  const canvasCtx = collect(ctx.editor)
  const matched = selectItemsToRead(args, canvasCtx).slice(0, MAX_READ_ITEMS)
  if (!matched.length) return attachWorkInProgress({ ok: true, items: [], count: 0 }, ctx)
  const items = matched.map((s) => ({
    id: s.id,
    type: s.type,
    x: Math.round(s.x ?? 0),
    y: Math.round(s.y ?? 0),
    isLocked: Boolean(s.locked),
    text: shapeFullText(s),
  }))
  return attachWorkInProgress({ ok: true, count: items.length, items }, ctx)
}

async function handleLookTool(args, ctx) {
  const blocked = offBoardError(ctx)
  if (blocked) return blocked
  const target = args?.target || 'view'
  const capture = ctx.captureGlance || captureBoardGlanceImage
  const shot = await capture({ target, shapeIds: args?.shapeIds, editor: ctx.editor })
  if (!shot?.ok || !shot.dataUrl) {
    return attachWorkInProgress({ ok: false, error: shot?.error || 'Could not capture the board right now.' }, ctx)
  }
  const caption = shot.legend || 'Current view of the board.'
  if ((await ctx.sendImage?.(shot.dataUrl, caption)) === false) {
    return attachWorkInProgress({ ok: false, error: 'Could not send board image.' }, ctx)
  }
  return attachWorkInProgress({ ok: true, target, legend: caption, shapeCount: shot.shapeCount }, ctx)
}

const WORK_KINDS = new Set(['quick_edit', 'build', 'research'])
const RESEARCH_RE = /\b(research|paper|papers|arxiv|search|look up|find out|reading list|compile|summarize sources|web)\b/i
const QUICK_EDIT_RE = /\b(move|nudge|shift|align|resize|recolor|color|rename|delete|remove|tidy|closer|further|left|right|up|down|sticky|label)\b/i
const BIG_BUILD_RE = /\b(diagram|mind ?map|timeline|matrix|document|report|layout|image|photo|illustration|multiple|several)\b/i

/** Classify a `work_on_board` task as `quick_edit`, `build`, or `research` to pace spoken narration. */
export function inferBoardWorkKind(instruction, requestedKind) {
  if (WORK_KINDS.has(requestedKind)) return requestedKind
  const text = String(instruction || '')
  if (RESEARCH_RE.test(text)) return 'research'
  if (QUICK_EDIT_RE.test(text) && !BIG_BUILD_RE.test(text)) return 'quick_edit'
  return 'build'
}

const WORK_RACE_MS = Object.freeze({ quick_edit: 300, build: 50, research: 50 })

function formatWorkPendingResult(kind) {
  return {
    ok: true,
    status: 'running_in_background',
    completed: false,
    landedOnBoard: false,
    started: true,
    runningInBackground: true,
    kind,
    note: kind === 'quick_edit'
      ? 'NOT DONE YET — applying this quick edit on the board now. Acknowledge in 1–3 words ("On it.", "Sure.") if you have not spoken yet; never claim it is done.'
      : 'NOT DONE YET — still running in the background. Nothing has changed on the board yet. Never speak in past tense or claim it is updated until [BOARD WORK DONE] arrives.',
  }
}

function formatWorkOutcome(race, kind) {
  if (race?.ok === false) {
    return { ok: false, completed: false, kind, error: race?.error || race?.summary || 'Board work did not complete.' }
  }
  return { ok: true, completed: true, kind, summary: race?.summary || 'Completed.' }
}

async function handleWorkTool(args, ctx) {
  const blocked = offBoardError(ctx)
  if (blocked) return blocked
  const instruction = String(args?.instruction || '').trim()
  if (!instruction) return { ok: false, error: 'Missing instruction for board work.' }
  if (typeof ctx.startBoardWork !== 'function') return { ok: false, error: 'Board worker is unavailable.' }
  const kind = inferBoardWorkKind(instruction, args?.kind)
  const promise = Promise.resolve().then(() => ctx.startBoardWork(instruction, { kind }))
  const raceMs = WORK_RACE_MS[kind] ?? 50
  const fastTimeout = new Promise((resolve) => setTimeout(() => resolve({ pending: true }), raceMs))
  const race = await Promise.race([promise, fastTimeout])
  if (race?.pending) {
    ctx.onBoardWorkBackground?.()
    return formatWorkPendingResult(kind)
  }
  return formatWorkOutcome(race, kind)
}

function handleLayoutTool(args, ctx) {
  const view = String(args?.view || '').trim()
  if (!view) return { ok: false, error: 'Missing layout view.' }
  const apply = ctx.setCanvasLayout || applyWorkspaceView
  const applied = apply(view)
  return { ok: applied !== false, view }
}

function readCanvasForNav(ctx) {
  if (!ctx.editor) return null
  return (ctx.collect || collectCanvasContext)(ctx.editor)
}

function handleFindPlacesTool(args, ctx) {
  const search = ctx.findPlaces || findAppPlaces
  return search({
    query: args?.query || '',
    kind: args?.kind || 'all',
    fetchImpl: ctx.fetchImpl,
    canvasContext: readCanvasForNav(ctx),
  })
}

function handleGoToTool(args, ctx) {
  const goTo = ctx.navigateAppTo || navigateAppTo
  return goTo(args, {
    fetchImpl: ctx.fetchImpl,
    canvasContext: readCanvasForNav(ctx),
    waitForBoard: ctx.waitForBoard,
    focusAfter: (query) => handleFocusTool({ query, highlight: true }, ctx),
  })
}

async function handleApprovalTool(args, ctx) {
  if (typeof args?.approved !== 'boolean') {
    return { ok: false, error: 'Approval requires a literal boolean approved value.' }
  }
  const answer = await ctx.answerBoardApproval?.(args.approved)
  if (answer === true || answer?.ok === true) {
    return { ok: true, approved: args.approved }
  }
  return { ok: false, error: answer?.error || 'No pending board approval right now.' }
}

function handleStopWorkTool(ctx) {
  const stopped = ctx.stopBoardWork?.()
  return stopped
    ? { ok: true, stopped: true }
    : { ok: false, error: 'No background board work is running.' }
}

const TOOL_HANDLERS = {
  focus_on_items: (args, ctx) => handleFocusTool(args, ctx),
  adjust_view: (args, ctx) => handleAdjustViewTool(args, ctx),
  highlight_items: (args, ctx) => handleHighlightTool(args, ctx),
  tour_items: (args, ctx) => handleTourTool(args, ctx),
  set_canvas_layout: (args, ctx) => handleLayoutTool(args, ctx),
  find_places: (args, ctx) => handleFindPlacesTool(args, ctx),
  go_to: (args, ctx) => handleGoToTool(args, ctx),
  read_board_items: (args, ctx) => handleReadItemsTool(args, ctx),
  look_at_board: (args, ctx) => handleLookTool(args, ctx),
  work_on_board: (args, ctx) => handleWorkTool(args, ctx),
  answer_board_approval: (args, ctx) => handleApprovalTool(args, ctx),
  stop_board_work: (_args, ctx) => handleStopWorkTool(ctx),
}

/** Execute one OpenAI Realtime function tool call against the live local canvas & Em runner. */
export async function executeVoiceTool({ name, args = {}, context = {} }) {
  const handler = Object.hasOwn(TOOL_HANDLERS, name) ? TOOL_HANDLERS[name] : null
  if (!handler) return { ok: false, error: `Unknown voice tool: ${name || '(missing)'}` }
  try {
    return await handler(args, context)
  } catch (error) {
    return { ok: false, error: error?.message || String(error) }
  }
}
