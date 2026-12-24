import { execFileSync } from 'node:child_process'
import { SERVE_HOST } from './paths.js'

export function describeListenConflict(port, execFile = execFileSync) {
  let listener = ''
  try {
    const out = execFile('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], {
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const row = String(out).trim().split('\n')[1]
    if (row) {
      const cols = row.split(/\s+/)
      listener = `${cols[0]} pid ${cols[1]}`
    }
  } catch {
    /* lsof missing, or the port is already free again */
  }
  const who = listener ? ` (${listener})` : ''
  return `Port ${port} is already in use${who}. A leftover A6 serve is the usual cause. Stop it, wait a second, and try again — or run A6_PORT=7341 npx a6 serve.`
}

export function desktopHomeUrl(host = SERVE_HOST, port = 7340) {
  return `http://${host}:${port}/`
}

export async function probeA6Health({
  host = SERVE_HOST,
  port,
  fetchImpl = fetch,
  timeoutMs = 800,
} = {}) {
  const home = desktopHomeUrl(host, port)
  try {
    const res = await fetchImpl(`http://${host}:${port}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (res.ok) {
      const body = await res.json().catch(() => ({}))
      if (body && body.ok === true) {
        return { kind: 'a6', home, body }
      }
    }
    return { kind: 'other', home }
  } catch {
    return { kind: 'free', home }
  }
}

export async function waitForA6Health({
  host = SERVE_HOST,
  port,
  fetchImpl = fetch,
  attempts = 40,
  delayMs = 150,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  for (let i = 0; i < attempts; i += 1) {
    const probe = await probeA6Health({ host, port, fetchImpl })
    if (probe.kind === 'a6') return probe
    if (probe.kind === 'other') {
      const error = new Error(describeListenConflict(port))
      error.code = 'EADDRINUSE'
      throw error
    }
    await sleep(delayMs)
  }
  const error = new Error(`A6 did not become ready on ${desktopHomeUrl(host, port)}`)
  error.code = 'A6_NOT_READY'
  throw error
}

export async function resolveListenConflict({
  host = SERVE_HOST,
  port,
  fetchImpl = fetch,
} = {}) {
  const probe = await probeA6Health({ host, port, fetchImpl })
  if (probe.kind === 'a6') {
    return {
      kind: 'already-running',
      home: probe.home,
      message: `A6 is already listening on ${probe.home}. Opening that tab instead of starting another.`,
    }
  }
  return { kind: 'busy', message: describeListenConflict(port) }
}
