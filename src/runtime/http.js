import { parseProductCanvasId } from '../lib/canvas-id.js'
import { readSyncFolderWarning } from '../lib/sync-folder.js'
import { packageInfo } from '../lib/package-info.js'
import { loadCanvas, saveAsset } from '../storage/store.js'
import { loadProfile, saveProfile } from '../storage/profile.js'
import { readAsset } from '../vault/assets.js'
import { loadModelKeys, publicKeyStatus } from './keys.js'
import { MAX_LARGE_JSON_BYTES, readJsonBody } from './request.js'
import { ACTION_RESULT_PATH, handleActionResult } from './action-result-http.js'
import { handleCanvasApi } from './canvas-http.js'
import { rejectForeignWrite } from './origin-guard.js'

/**
 * An asset is shown inside `<img>`, where nothing in it can run. Opened on its
 * own (a link to `/a6-asset/<hash>`), an SVG is a page on A6's address and its
 * script could read every board. These headers keep a stored file inert there
 * too: no script, no requests, and no access to A6's address.
 */
const ASSET_HEADERS = Object.freeze({
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'",
})

const ASSET_MIME_BY_EXT = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['webp', 'image/webp'],
  ['gif', 'image/gif'],
  ['svg', 'image/svg+xml'],
])

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function handleHealth({ res, vaultRoot, ctx }) {
  const muse = publicKeyStatus(await loadModelKeys(vaultRoot, ctx))
  send(res, 200, {
    ok: true,
    vault: vaultRoot,
    syncFolderWarning: await readSyncFolderWarning(vaultRoot, ctx),
    version: packageInfo().version,
    muse: muse.muse,
    ...muse,
  })
  return true
}

async function handleMcpApi(req, res, path, ctx) {
  if (!ctx?.mcp || (path !== '/mcp' && path !== '/api/mcp/presence')) return false
  if (await ctx.mcp.handle(req, res)) return true
  const { handleBoardPresenceApi } = await import('./mcp-boards.js')
  return handleBoardPresenceApi(req, res, ctx.mcp.links)
}

/**
 * Em's routes. A window's answer to a board action needs only the action
 * registry, so it is answered before Em's request code loads (A6-641).
 */
async function handleEmApi(req, res, path, vaultRoot, ctx) {
  if (req.method === 'POST' && path === ACTION_RESULT_PATH) return handleActionResult(req, res)
  if (path === '/api/skills' || path.startsWith('/api/skills/')) {
    const { handleSkillsApi } = await import('./skills-http.js')
    return handleSkillsApi(req, res, vaultRoot, ctx)
  }
  if (!path.startsWith('/api/muse') && !path.startsWith('/api/memory')) return false
  const { handleEmKeyRoutes } = await import('./muse-keys-http.js')
  if (await handleEmKeyRoutes(req, res, vaultRoot, ctx)) return true
  const { handleBoardAskApi } = await import('./board-ask-http.js')
  if (await handleBoardAskApi(req, res, vaultRoot, ctx)) return true
  const { handleEmJobsApi } = await import('./muse-jobs-http.js')
  if (await handleEmJobsApi(req, res, vaultRoot, ctx)) return true
  const { handleEm } = await import('./muse.js')
  return handleEm(req, res, vaultRoot, ctx)
}

const DELEGATED_ROUTES = [
  {
    match: (path) => path.startsWith('/api/cloud/'),
    run: async (req, res, vaultRoot, ctx) => (await import('./cloud-http.js')).handleCloudApi(req, res, vaultRoot, ctx),
  },
  {
    match: (path) => path.startsWith('/api/diagnostics/'),
    run: async (req, res, vaultRoot, ctx) => (await import('./diagnostics-http.js')).handleDiagnosticsApi(req, res, vaultRoot, ctx),
  },
  {
    match: (path) => path.startsWith('/api/comments'),
    run: async (req, res, vaultRoot, ctx) => (await import('./comments-http.js')).handleCommentsApi(req, res, vaultRoot, ctx),
  },
  {
    match: (path) => path === '/api/bug-reports',
    run: async (req, res, vaultRoot, ctx) => (await import('./bug-report-http.js')).handleBugReportApi(req, res, vaultRoot, ctx),
  },
  {
    match: (path) => path.startsWith('/api/dictation/'),
    run: async (req, res, vaultRoot, ctx) => (await import('./dictation-http.js')).handleDictationApi(req, res, vaultRoot, ctx),
  },
  {
    match: (path) => path.startsWith('/api/editions'),
    run: async (req, res, vaultRoot, ctx) => (await import('./editions-http.js')).handleEditionsApi(req, res, vaultRoot, ctx),
  },
  {
    match: (path) => path === '/api/notes',
    run: async (req, res, vaultRoot) => (await import('./notes-http.js')).handleNotesApi(req, res, vaultRoot),
  },
  {
    match: (path) => path === '/api/home' || path === '/api/boards/index',
    run: async (req, res, vaultRoot, ctx) => (await import('./home-http.js')).handleHomeApi(req, res, vaultRoot, ctx),
  },
  {
    match: (path) => path.startsWith('/api/em/voice/'),
    run: async (req, res, vaultRoot, ctx) => (await import('./em-voice-http.js')).handleEmVoiceApi(req, res, vaultRoot, ctx),
  },
  {
    match: (path) => path.startsWith('/api/admin-dev/'),
    run: async (req, res, vaultRoot, ctx) => (await import('./admin-dev-http.js')).handleAdminDevApi(req, res, vaultRoot, ctx),
  },
]

async function handleDelegatedApi(req, res, path, vaultRoot, ctx) {
  for (const route of DELEGATED_ROUTES) {
    if (route.match(path) && await route.run(req, res, vaultRoot, ctx)) return true
  }
  return false
}

async function handleProfileGet({ res, vaultRoot }) {
  send(res, 200, await loadProfile(vaultRoot))
  return true
}

async function resolveProfileAvatar(body, vaultRoot, ctx) {
  if (!body.avatarDataUrl) return { avatar: body.clearAvatar ? null : undefined }
  const dataUrl = String(body.avatarDataUrl)
  if (!dataUrl.startsWith('data:image/')) return { error: 'Avatar must be an image data URL' }
  const mime = dataUrl.match(/^data:([^;]+)/)?.[1] || 'image/png'
  const stored = await saveAsset(vaultRoot, Buffer.from(dataUrl.split(',')[1] || '', 'base64'), mime, ctx)
  return { avatar: stored.href }
}

async function handleProfilePost({ req, res, vaultRoot, ctx }) {
  const body = await readJsonBody(req, { maxBytes: MAX_LARGE_JSON_BYTES })
  const resolved = await resolveProfileAvatar(body, vaultRoot, ctx)
  if (resolved.error) {
    send(res, 400, { error: resolved.error })
    return true
  }
  const profile = await saveProfile(vaultRoot, { name: body.name, avatar: resolved.avatar })
  send(res, 200, { ok: true, ...profile })
  return true
}

/** A person's change to a kit-drawn graphic's value, redrawn in the sandbox with the board's pictures to hand. */
async function runKitRequest(body, vaultRoot, ctx) {
  const parsed = body.canvasId ? parseProductCanvasId(body.canvasId) : null
  const loaded = parsed ? await loadCanvas(vaultRoot, parsed.kind, parsed.id, ctx).catch(() => null) : null
  // A redraw reads the board's pictures: without the board it cannot run, so say that plainly.
  if (parsed && !loaded?.document && String(body.program || '').includes('/canvases/_images/')) {
    return { error: 'The board could not be read just now, so the graphic was not redrawn. Try the change again.' }
  }
  const { runKitProgram } = await import('./canvas-bash-script.js')
  return runKitProgram({ program: body.program, shapes: Object.values(loaded?.document?.shapes || {}), vaultRoot })
}

/** A person changed one of a kit-drawn graphic's named values: redraw it in the sandbox. */
async function handleKitRun({ req, res, vaultRoot, ctx }) {
  send(res, 200, await runKitRequest(await readJsonBody(req), vaultRoot, ctx))
  return true
}

async function handleImageUpload({ req, res, vaultRoot, ctx }) {
  const body = await readJsonBody(req, { maxBytes: MAX_LARGE_JSON_BYTES })
  const fileData = typeof body.fileData === 'string' ? body.fileData : ''
  if (!fileData.startsWith('data:')) {
    send(res, 400, { error: 'Expected data URL' })
    return true
  }
  const mime = String(body.mimeType || fileData.match(/^data:([^;,]+)/)?.[1] || 'image/png')
  const stored = await saveAsset(vaultRoot, Buffer.from(fileData.split(',')[1] || '', 'base64'), mime, ctx)
  send(res, 200, { url: `/a6-asset/${stored.hash}`, hash: stored.hash, href: stored.href })
  return true
}

async function handleAssetRead(req, res, path, vaultRoot) {
  if (req.method !== 'GET' || !path.startsWith('/a6-asset/')) return false
  const asset = await readAsset(vaultRoot, path.slice('/a6-asset/'.length))
  if (!asset) {
    res.writeHead(404)
    res.end()
    return true
  }
  const ext = (asset.abs.split('.').pop() || '').toLowerCase()
  const mime = ASSET_MIME_BY_EXT.get(ext) || 'application/octet-stream'
  res.writeHead(200, { 'content-type': mime, 'cache-control': 'public, max-age=31536000, immutable', ...ASSET_HEADERS })
  res.end(asset.bytes)
  return true
}

const EXACT_ROUTES = new Map([
  ['GET /health', handleHealth],
  ['GET /api/health', handleHealth],
  ['GET /api/profile', handleProfileGet],
  ['POST /api/profile', handleProfilePost],
  ['POST /api/kit/run', handleKitRun],
  ['POST /api/images/upload', handleImageUpload],
])

export async function handleApi(req, res, vaultRoot, ctx) {
  if (rejectForeignWrite(req, res, ctx?.allowedOrigins)) return true
  return routeApi(req, res, vaultRoot, ctx)
}

async function routeApi(req, res, vaultRoot, ctx) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const path = url.pathname

  const exact = EXACT_ROUTES.get(`${req.method} ${path}`)
  if (exact) return exact({ req, res, url, vaultRoot, ctx })
  if (await handleMcpApi(req, res, path, ctx)) return true
  if (await handleEmApi(req, res, path, vaultRoot, ctx)) return true
  if (await handleDelegatedApi(req, res, path, vaultRoot, ctx)) return true
  if (path.startsWith('/api/canvas/') && await handleCanvasApi(req, res, url, vaultRoot, ctx)) return true
  if (await handleAssetRead(req, res, path, vaultRoot)) return true

  if (path.startsWith('/api/')) {
    send(res, 404, { error: 'not found' })
    return true
  }

  return false
}
