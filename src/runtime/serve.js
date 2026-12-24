// Must stay first: shared research modules read their model env when they load.
import './local-model-defaults.js'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { addRequestBreadcrumb, recordError } from '../lib/error-journal.js'
import { SERVE_HOST, SERVE_PORT } from '../lib/paths.js'
import { replayPending } from './pending.js'
import { openIndex } from '../index/db.js'
import { ensureHomeBoardTitle, rebuildIndex } from '../storage/store.js'
import { handleApi } from './http.js'
import { rejectForeignHost, rejectForeignWrite } from './origin-guard.js'
import { sendRequestBodyError } from './request.js'
import { trySendStatic } from './static-files.js'
import { createJobRunner } from './job-runner.js'
import { createEmEvents } from './muse-events.js'
import { createMcpServer, mcpEnabled } from './mcp.js'
import { loadMcpPolicy, resolveMcpPolicyVersion } from './mcp-policy.js'

const packageRoot = fileURLToPath(new URL('../..', import.meta.url))

function resolveStaticRoot(ctx, env) {
  if (ctx.staticRoot) return ctx.staticRoot
  if (env.A6_STATIC_ROOT) return env.A6_STATIC_ROOT
  return ''
}

/**
 * Give isolated servers (em-race, ab-manual-serve, Playwright runs that set
 * A6_APPDATA to a temp dir) their own Vite dep-optimizer cache so concurrent
 * servers never corrupt the shared node_modules/.vite directory.
 */
export function resolveViteCacheDir(env) {
  const appData = typeof env?.A6_APPDATA === 'string' ? env.A6_APPDATA.trim() : ''
  return appData ? path.join(appData, 'vite-cache') : undefined
}

function viteServerConfig({ env, server, host, port }) {
  const cacheDir = resolveViteCacheDir(env)
  return {
    root: packageRoot,
    configFile: path.join(packageRoot, 'vite.config.js'),
    ...(cacheDir ? { cacheDir } : {}),
    appType: 'spa',
    server: {
      middlewareMode: true,
      hmr: { server },
      host,
      port,
    },
  }
}

/**
 * Em's request code (muse.js and what it pulls in) takes about 0.7 s to load
 * the first time (A6-641). The app and `a6 serve` load it once the server is
 * listening, so neither the first board open nor Em's first answer waits for
 * it. Tests leave it off: most never need Em, and many start a server each.
 * A failed load is left for the first real request to report.
 */
function warmEmCode(ctx) {
  if (ctx.warmEm !== true) return
  setTimeout(() => { import('./muse.js').catch(() => {}) }, 0).unref?.()
}

/**
 * Sent on every answer, the UI's pages included. No other site may put A6 in
 * a frame (a hidden frame can be clicked through), and a browser may not
 * guess a file's type from its bytes.
 */
function setBaselineHeaders(res) {
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('x-frame-options', 'SAMEORIGIN')
  res.setHeader('content-security-policy', "frame-ancestors 'self'")
  res.setHeader('referrer-policy', 'no-referrer')
}

/** True when the request is not for this machine, or is a change from another site; the answer is already written. */
function refuseForeignRequest(req, res, host) {
  if (rejectForeignHost(req, res, host)) return true
  setBaselineHeaders(res)
  return rejectForeignWrite(req, res)
}

function resolveServerPort(ctx, env) {
  if (ctx.port != null) return ctx.port
  return env.A6_PORT != null && env.A6_PORT !== '' ? Number(env.A6_PORT) : SERVE_PORT
}

function shouldSkipVite(ctx, env, staticRoot) {
  return ctx.skipVite === true || Boolean(staticRoot) || env.A6_SERVE_EXIT === '1' || env.A6_API_ONLY === '1'
}

function openServerDb(vaultRoot, ctx, env) {
  if (ctx.db) return { db: ctx.db, ownedDb: null }
  const ownedDb = openIndex(vaultRoot, env, ctx.platform)
  return { db: ownedDb, ownedDb }
}

function createJobRunnerForServer({ vaultRoot, bootCtx, events, ctx }) {
  if (ctx.jobRunner === false) return null
  return createJobRunner({ vaultRoot, ctx: bootCtx, events, ...(ctx.jobRunnerOptions || {}) })
}

function createMcpForServer({ vaultRoot, ctx, env, events }) {
  if (!mcpEnabled(env)) return null
  const policy = loadMcpPolicy(resolveMcpPolicyVersion(env))
  return createMcpServer({
    events,
    policy,
    vaultRoot,
    ctx,
    ...(ctx.mcpActionTimeoutMs ? { actionTimeoutMs: ctx.mcpActionTimeoutMs } : {}),
  })
}

function listenServer(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error)
    server.once('error', onError)
    server.listen(port, host, (err) => {
      if (err) {
        reject(err)
        return
      }
      server.off('error', onError)
      resolve()
    })
  })
}

function closeOwnedDb(db) {
  if (!db) return
  try {
    if (db.open) db.close()
  } catch {
    // ignore
  }
}

async function cleanupFailedStart({ server, jobRunner, events, vite, ownedDb }) {
  await jobRunner?.stop().catch(() => {})
  events.closeAll()
  await vite?.close?.().catch(() => {})
  if (server.listening) {
    await new Promise((resolve) => server.close(() => resolve()))
  }
  closeOwnedDb(ownedDb)
}

async function closeServerResources({ server, jobRunner, events, vite, ownedDb }) {
  await jobRunner?.stop()
  events.closeAll()
  await vite?.close?.()
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
  })
  closeOwnedDb(ownedDb)
}

async function handleServerRequest({ req, res, host, port, vaultRoot, serverCtx, vite, staticRoot }) {
  const started = performance.now()
  res.once('finish', () => {
    addRequestBreadcrumb(req.method, new URL(req.url || '/', 'http://127.0.0.1').pathname, res.statusCode, performance.now() - started)
  })
  try {
    if (refuseForeignRequest(req, res, host)) return
    if (await handleApi(req, res, vaultRoot, serverCtx)) return
    if (vite) {
      vite.middlewares(req, res)
      return
    }
    const urlPath = new URL(req.url || '/', 'http://127.0.0.1').pathname
    if (staticRoot && trySendStatic(res, staticRoot, urlPath)) return
    res.writeHead(staticRoot ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(staticRoot
      ? `<!doctype html><html><head><title>A6</title></head><body><h1>Not found</h1></body></html>`
      : `<!doctype html><html><head><title>A6</title></head><body>
<h1>A6</h1><p>API is up on ${host}:${port}. UI is not started in API-only mode.</p>
</body></html>`)
  } catch (error) {
    if (sendRequestBodyError(res, error)) return
    recordError(vaultRoot, { source: 'runtime', name: error?.name, message: error?.message, stack: error?.stack, handled: true }, serverCtx)
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: error.message }))
    }
  }
}

export async function startServer(vaultRoot, ctx = {}) {
  const env = ctx.env || process.env
  const host = ctx.host || env.A6_HOST || SERVE_HOST
  const port = resolveServerPort(ctx, env)
  const staticRoot = resolveStaticRoot(ctx, env)
  const skipVite = shouldSkipVite(ctx, env, staticRoot)

  const { db, ownedDb } = openServerDb(vaultRoot, ctx, env)
  const bootCtx = { ...ctx, db }
  const server = createServer()
  const events = createEmEvents()
  let vite = null
  let jobRunner = null

  try {
    await rebuildIndex(vaultRoot, bootCtx)
    const replayed = await replayPending(vaultRoot, bootCtx)
    await ensureHomeBoardTitle(vaultRoot, bootCtx).catch(() => null)

    // Background jobs run only while this process is open (one runner per
    // vault via the app-data lease). `ctx.jobRunner === false` turns it off.
    jobRunner = createJobRunnerForServer({ vaultRoot, bootCtx, events, ctx })
    // Outside agents reach boards through `POST /mcp` (src/runtime/mcp.js).
    const mcp = createMcpForServer({ vaultRoot, ctx: bootCtx, env, events })
    const serverCtx = { ...bootCtx, events, jobRunner, mcp, homeTitleEnsured: true }

    if (!skipVite) {
      const { createServer: createViteServer } = await import('vite')
      vite = await createViteServer(viteServerConfig({ env, server, host, port }))
    }

    server.on('request', (req, res) => {
      handleServerRequest({ req, res, host, port, vaultRoot, serverCtx, vite, staticRoot })
    })

    await listenServer(server, port, host)
    await jobRunner?.start()
    warmEmCode(ctx)

    return {
      server,
      host,
      port: server.address().port,
      replayed,
      events,
      jobRunner,
      db,
      close: () => closeServerResources({ server, jobRunner, events, vite, ownedDb }),
    }
  } catch (error) {
    await cleanupFailedStart({ server, jobRunner, events, vite, ownedDb })
    throw error
  }
}
