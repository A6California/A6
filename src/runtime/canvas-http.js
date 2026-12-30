import { parseProductCanvasId } from '../lib/canvas-id.js'
import {
  createProjectBoard,
  ensureHomeBoardTitle,
  keepBoardBackgrounds,
  listShownBoards,
  loadCanvas,
  patchBoard,
  productCanvasId,
  readCanvasView,
  renameBoard,
  saveAsset,
  saveCanvas,
  saveCanvasView,
} from '../storage/store.js'
import { StaleRevError } from '../vault/documents.js'
import { MAX_LARGE_JSON_BYTES, readJsonBody } from './request.js'

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function normalizeShapeSrc(vaultRoot, shape, ctx) {
  const src = shape?.props?.src
  if (typeof src !== 'string') return shape
  if (src.startsWith('data:image/')) {
    const mime = src.match(/^data:([^;]+)/)?.[1] || 'image/png'
    const stored = await saveAsset(vaultRoot, Buffer.from(src.split(',')[1] || '', 'base64'), mime, ctx)
    return { ...shape, props: { ...shape.props, src: stored.href } }
  }
  if (src.startsWith('/a6-asset/')) {
    return { ...shape, props: { ...shape.props, src: `a6-asset://${src.slice('/a6-asset/'.length)}` } }
  }
  return shape
}

async function materializeDataUrls(vaultRoot, snapshot, ctx) {
  const shapes = { ...(snapshot.shapes || {}) }
  for (const [id, shape] of Object.entries(shapes)) {
    shapes[id] = await normalizeShapeSrc(vaultRoot, shape, ctx)
  }
  return { ...snapshot, shapes }
}

/** What a board with no pattern of its own shows: Settings default, else the last pick, else cells. */
async function newBoardBackground(vaultRoot, ctx) {
  const { readCanvasDefaults } = await import('./canvas-defaults-setting.js')
  const { defaultBoardBackground } = await import('../lib/canvas-defaults.js')
  const { lastBackground } = await readCanvasView(vaultRoot, 'home', 'home', ctx)
  return defaultBoardBackground(await readCanvasDefaults(vaultRoot, ctx), lastBackground) ?? 'cells'
}

/** A pattern pick that also becomes the pattern for new boards. */
function isRememberedPick(body) {
  return body.background !== undefined && body.remember !== false
}

/**
 * Run `change`; if it changed the pattern new boards get, boards already there
 * keep the one they showed before. A pick is sticky for new boards only.
 */
async function keepBoardsWhenNewBoardPatternChanges(vaultRoot, ctx, mayChange, change) {
  if (!mayChange) return change()
  const before = await newBoardBackground(vaultRoot, ctx)
  const result = await change()
  if ((await newBoardBackground(vaultRoot, ctx)) !== before) await keepBoardBackgrounds(vaultRoot, before, ctx)
  return result
}

// Settings → Canvas → Background for new boards wins over the last pattern picked.
async function withBoardDefault(view, vaultRoot, ctx) {
  const { readCanvasDefaults } = await import('./canvas-defaults-setting.js')
  const { defaultBoardBackground } = await import('../lib/canvas-defaults.js')
  return { ...view, lastBackground: defaultBoardBackground(await readCanvasDefaults(vaultRoot, ctx), view.lastBackground) }
}

async function maybeEnsureHomeTitle(vaultRoot, ctx) {
  if (ctx?.homeTitleEnsured === true) return
  await ensureHomeBoardTitle(vaultRoot, ctx)
}

function emitBoardSaved(ctx, parsed, saved) {
  if (saved?.unchanged) return
  ctx?.events?.emit({ type: 'board_saved', surfaceId: productCanvasId(parsed.kind, parsed.id) })
}

function parseTargetCanvasId(body) {
  return parseProductCanvasId(body.canvasId || (body.id ? `project-${body.id}` : ''))
}

function parseExpectedRev(baseUpdatedAt) {
  if (baseUpdatedAt == null || baseUpdatedAt === '') return { ok: true, rev: null }
  const rev = Number(baseUpdatedAt)
  if (!Number.isInteger(rev)) return { ok: false, error: 'baseUpdatedAt must be an integer rev' }
  return { ok: true, rev }
}

function sendCanvasSaveError(res, error) {
  if (error instanceof StaleRevError || error.code === 'STALE_REV') {
    send(res, 409, { error: 'stale', updatedAt: String(error.expected), rev: error.expected })
    return
  }
  send(res, error.code === 'DATA_URL_REJECTED' ? 400 : 500, { error: error.message })
}

async function handleCanvasList({ res, vaultRoot, ctx }) {
  await maybeEnsureHomeTitle(vaultRoot, ctx)
  const { editedAt } = await import('./home-http.js')
  const boards = await Promise.all((await listShownBoards(vaultRoot, ctx)).map(async (board) => (
    board.kind === 'daily' ? board : { ...board, editedAt: await editedAt(vaultRoot, board) }
  )))
  send(res, 200, {
    canvases: boards.map((board) => ({
      canvasId: board.canvasId,
      title: board.title,
      kind: board.kind,
      href: board.href,
      starred: board.starred,
      archived: board.archived,
    })),
    boards,
  })
  return true
}

async function handleCanvasCreate({ req, res, vaultRoot, ctx }) {
  const body = await readJsonBody(req, { maxBytes: MAX_LARGE_JSON_BYTES })
  try {
    const board = await createProjectBoard(vaultRoot, { title: body.title }, ctx)
    send(res, 200, { ok: true, ...board })
  } catch (error) {
    send(res, 400, { error: error.message })
  }
  return true
}

async function handleCanvasRename({ req, res, vaultRoot, ctx }) {
  const body = await readJsonBody(req)
  const parsed = parseTargetCanvasId(body)
  if (parsed.kind !== 'project' && parsed.kind !== 'home') {
    send(res, 400, { error: 'Only home and project boards can be renamed' })
    return true
  }
  try {
    const board = await renameBoard(vaultRoot, { kind: parsed.kind, id: parsed.id, title: body.title }, ctx)
    send(res, 200, { ok: true, ...board })
  } catch (error) {
    send(res, error.message === 'Board not found' ? 404 : 400, { error: error.message })
  }
  return true
}

async function handleCanvasPatch({ req, res, vaultRoot, ctx }) {
  const body = await readJsonBody(req, { maxBytes: MAX_LARGE_JSON_BYTES })
  const parsed = parseTargetCanvasId(body)
  // The Inbox must be named: a request with no board would otherwise parse as Home.
  const isInbox = parsed.kind === 'home' && body.canvasId === 'home'
  if (parsed.kind !== 'project' && !isInbox) {
    send(res, 400, { error: 'Only project boards and the Inbox can be pinned or archived' })
    return true
  }
  try {
    const board = await patchBoard(vaultRoot, {
      kind: parsed.kind,
      id: parsed.id,
      starred: body.starred,
      archived: body.archived,
    }, ctx)
    send(res, 200, { ok: true, ...board })
  } catch (error) {
    send(res, error.message === 'Board not found' ? 404 : 400, { error: error.message })
  }
  return true
}

async function handleCanvasLoad({ res, url, vaultRoot, ctx }) {
  const parsed = parseProductCanvasId(url.searchParams.get('canvasId'))
  const loaded = await loadCanvas(vaultRoot, parsed.kind, parsed.id, ctx)
  if (!loaded) {
    send(res, 200, { found: false, snapshot: null, updatedAt: null, rev: 0 })
    return true
  }
  send(res, 200, {
    found: true,
    snapshot: {
      ...loaded.document,
      camera: loaded.view?.camera,
    },
    updatedAt: String(loaded.contentRev),
    rev: loaded.contentRev,
  })
  return true
}

async function handleCanvasDefaultsGet({ res, vaultRoot, ctx }) {
  const { readCanvasDefaults } = await import('./canvas-defaults-setting.js')
  send(res, 200, { defaults: await readCanvasDefaults(vaultRoot, ctx) })
  return true
}

async function handleCanvasDefaultsPost({ req, res, vaultRoot, ctx }) {
  const { saveCanvasDefaults } = await import('./canvas-defaults-setting.js')
  const body = await readJsonBody(req)
  const defaults = await keepBoardsWhenNewBoardPatternChanges(vaultRoot, ctx, true, () =>
    saveCanvasDefaults(vaultRoot, { patch: body.patch, reset: body.reset === true }, ctx))
  send(res, 200, { ok: true, defaults })
  return true
}

async function handleCanvasViewGet({ res, url, vaultRoot, ctx }) {
  const parsed = parseProductCanvasId(url.searchParams.get('canvasId'))
  try {
    send(res, 200, await withBoardDefault(await readCanvasView(vaultRoot, parsed.kind, parsed.id, ctx), vaultRoot, ctx))
  } catch (error) {
    send(res, 400, { error: error.message })
  }
  return true
}

async function handleCanvasViewPost({ req, res, vaultRoot, ctx }) {
  const body = await readJsonBody(req)
  const parsed = parseProductCanvasId(body.canvasId)
  try {
    const view = await keepBoardsWhenNewBoardPatternChanges(vaultRoot, ctx, isRememberedPick(body), () =>
      saveCanvasView(vaultRoot, parsed.kind, parsed.id, {
        camera: body.camera,
        background: body.background,
        remember: body.remember !== false,
      }, ctx))
    send(res, 200, { ok: true, ...(await withBoardDefault(view, vaultRoot, ctx)) })
  } catch (error) {
    send(res, 400, { error: error.message })
  }
  return true
}

async function handleCanvasUpdatedAt({ res, url, vaultRoot, ctx }) {
  const parsed = parseProductCanvasId(url.searchParams.get('canvasId'))
  const loaded = await loadCanvas(vaultRoot, parsed.kind, parsed.id, ctx)
  send(res, 200, { found: Boolean(loaded), updatedAt: loaded ? String(loaded.contentRev) : null })
  return true
}

async function handleCanvasSave({ req, res, vaultRoot, ctx }) {
  const body = await readJsonBody(req, { maxBytes: MAX_LARGE_JSON_BYTES })
  const parsed = parseProductCanvasId(body.canvasId)
  const snapshot = await materializeDataUrls(vaultRoot, body.snapshot || {}, ctx)
  const expected = parseExpectedRev(body.baseUpdatedAt)
  if (!expected.ok) {
    send(res, 400, { error: expected.error })
    return true
  }
  try {
    const saved = await saveCanvas(vaultRoot, {
      kind: parsed.kind,
      id: parsed.id,
      snapshot,
      expectedRev: expected.rev,
      title: snapshot.title,
    }, ctx)
    emitBoardSaved(ctx, parsed, saved)
    send(res, 200, { ok: true, updatedAt: String(saved.contentRev), rev: saved.contentRev })
  } catch (error) {
    sendCanvasSaveError(res, error)
  }
  return true
}

async function handleCanvasDescribeImage({ req, res, vaultRoot, ctx }) {
  const { handleDescribeImage } = await import('./describe-image.js')
  return handleDescribeImage(req, res, vaultRoot, ctx)
}

const CANVAS_ROUTES = new Map([
  ['GET /api/canvas/list', handleCanvasList],
  ['POST /api/canvas/create', handleCanvasCreate],
  ['POST /api/canvas/rename', handleCanvasRename],
  ['POST /api/canvas/patch', handleCanvasPatch],
  ['GET /api/canvas/load', handleCanvasLoad],
  ['GET /api/canvas/defaults', handleCanvasDefaultsGet],
  ['POST /api/canvas/defaults', handleCanvasDefaultsPost],
  ['GET /api/canvas/view', handleCanvasViewGet],
  ['POST /api/canvas/view', handleCanvasViewPost],
  ['GET /api/canvas/updatedAt', handleCanvasUpdatedAt],
  ['POST /api/canvas/save', handleCanvasSave],
  ['POST /api/canvas/describe-image', handleCanvasDescribeImage],
])

/** Route `/api/canvas/*` board, view, defaults, and image-description endpoints. */
export async function handleCanvasApi(req, res, url, vaultRoot, ctx) {
  const handler = CANVAS_ROUTES.get(`${req.method} ${url.pathname}`)
  if (!handler) return false
  return handler({ req, res, url, vaultRoot, ctx })
}
