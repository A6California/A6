/**
 * A runtime of its own for one spec.
 *
 * Most specs share the one runtime Playwright starts. A spec about the
 * runtime itself (it stops, it comes back, its app data is gone) needs one it
 * can stop and start without touching the others. This starts `a6 serve` on
 * its own port, with its own folder and its own app data under the OS temp
 * dir, and hands back the ways to stop it, start it again and throw it away.
 * No model key is passed on.
 */
import { spawn } from 'node:child_process'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(fileURLToPath(new URL('../../..', import.meta.url)))
const CLI = join(REPO, 'bin', 'a6.js')
const HOST = '127.0.0.1'
const KEYS = ['OPENROUTER_API_KEY', 'A6_OPENROUTER_API_KEY', 'A6_BASE_URL', 'A6_LANGSMITH_API_KEY', 'A6_BETA_TESTER']

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

async function healthy(baseUrl) {
  try {
    const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1500) })
    return res.ok
  } catch {
    return false
  }
}

async function waitFor(check, what, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await sleep(250)
  }
  throw new Error(`Timed out waiting for ${what}`)
}

function run(args, env) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: REPO, env, stdio: 'ignore' })
    child.once('exit', (code) => (code === 0 ? done() : fail(new Error(`a6 ${args[0]} exited ${code}`))))
    child.once('error', fail)
  })
}

/**
 * Start a runtime on `port`. Returns:
 *   baseUrl   where the app is served
 *   vault     the folder that holds the boards
 *   appData   the app-data folder (a rebuildable index, per docs/ARCHITECTURE.md)
 *   stop()    stop the runtime; the folder and app data stay
 *   start()   start it again on the same port, folder and app data
 *   remove()  stop it and delete the folder and app data
 */
export async function startOwnRuntime(port) {
  const dir = await mkdtemp(join(tmpdir(), 'a6-own-runtime-'))
  const vault = join(dir, 'vault')
  const appData = join(dir, 'appdata')
  const baseUrl = `http://${HOST}:${port}`
  // The built app, as the Mac app serves it. The dev server would reload every
  // open page when the runtime restarts, which no installed A6 does.
  const env = { ...process.env, A6_HOST: HOST, A6_PORT: String(port), A6_VAULT: vault, A6_APPDATA: appData, A6_NO_BROWSER: '1', A6_STATIC_ROOT: join(REPO, 'dist') }
  for (const key of KEYS) delete env[key]
  await access(join(REPO, 'dist', 'index.html')).catch(() => {
    throw new Error('No built app in dist/. Run `npm run build` first: this spec serves the built app, as the Mac app does.')
  })
  if (await healthy(baseUrl)) throw new Error(`Port ${port} already serves A6; refusing to use someone else's runtime`)
  await run(['init', vault], env)

  let child = null
  const start = async () => {
    child = spawn(process.execPath, [CLI, 'serve', '--vault', vault], { cwd: REPO, env, stdio: 'ignore' })
    await waitFor(() => healthy(baseUrl), `the runtime on port ${port} to answer`, 120_000)
  }
  const stop = async () => {
    if (!child) return
    // Hold on to this process: `child` will name the next one after start().
    const stopping = child
    child = null
    const gone = new Promise((done) => stopping.once('exit', done))
    stopping.kill('SIGTERM')
    const forceAfter = setTimeout(() => stopping.kill('SIGKILL'), 5000)
    await gone
    clearTimeout(forceAfter)
    await waitFor(async () => !(await healthy(baseUrl)), `the runtime on port ${port} to stop answering`, 15_000)
  }
  const remove = async () => {
    await stop()
    await rm(dir, { recursive: true, force: true })
  }
  await start()
  return { baseUrl, vault, appData, start, stop, remove }
}
