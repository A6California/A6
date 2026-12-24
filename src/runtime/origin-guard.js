const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function hostnameOf(hostHeader) {
  try {
    return new URL(`http://${hostHeader}`).hostname.toLowerCase()
  } catch {
    return ''
  }
}

function parseHttpOrigin(origin) {
  try {
    const page = new URL(origin)
    return page.protocol === 'http:' || page.protocol === 'https:' ? page : null
  } catch {
    return null
  }
}

function isCrossSiteFetch(req) {
  const method = String(req.method || 'GET').toUpperCase()
  if (!MUTATING_METHODS.has(method)) return false
  const site = String(req.headers?.['sec-fetch-site'] || '').trim().toLowerCase()
  return Boolean(site) && site !== 'same-origin' && site !== 'none'
}

function matchesAllowedOrigins(page, allowedOrigins) {
  const target = page.origin.toLowerCase()
  for (const entry of allowedOrigins) {
    const parsed = parseHttpOrigin(entry)
    if (parsed && parsed.origin.toLowerCase() === target) return true
  }
  return false
}

/**
 * Refuse a request addressed to any name but this machine's own.
 *
 * A page at `http://attacker.example:7340` can re-point its name at 127.0.0.1
 * (DNS rebinding). The browser then treats the runtime as that page's own
 * site, sends no Origin on its reads, and lets it read every board, chat and
 * memory. The Host header still carries the attacker's name, so the runtime
 * refuses on that. `boundHost` is the address `a6 serve` was told to bind
 * (A6_HOST), when it is a real name and not a catch-all.
 *
 * A request with no Host header (HTTP/1.0 tools) is let through: browsers
 * always send one. Returns true when a 421 has been written.
 */
export function rejectForeignHost(req, res, boundHost = '') {
  const raw = String(req.headers?.host || '')
  if (!raw) return false
  const name = hostnameOf(raw)
  if (LOOPBACK.has(name)) return false
  const bound = hostnameOf(boundHost)
  if (bound && bound !== '0.0.0.0' && bound !== '[::]' && name === bound) return false
  res.writeHead(421, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: 'A6 only answers at its own local address (127.0.0.1).' }))
  return true
}

/**
 * Inspect `Sec-Fetch-Site` (on mutating methods) and `Origin` to verify that
 * a request comes from A6's own page or a non-browser local client (CLI, curl,
 * MCP client, Electron main process).
 *
 * Returns `{ ok: true, reason }` when allowed, or `{ ok: false, reason }` when
 * a cross-origin browser page attempted the request.
 */
export function checkRequestOrigin(req, allowedOrigins = null) {
  if (isCrossSiteFetch(req)) return { ok: false, reason: 'cross-site' }
  const origin = req.headers?.origin
  if (!origin) return { ok: true, reason: 'no-origin' }
  const page = parseHttpOrigin(origin)
  if (!page) return { ok: false, reason: 'invalid-origin' }
  if (allowedOrigins) {
    return matchesAllowedOrigins(page, allowedOrigins)
      ? { ok: true, reason: 'allowed-origin' }
      : { ok: false, reason: 'foreign-origin' }
  }
  const host = String(req.headers?.host || '').toLowerCase()
  const same = host ? page.host.toLowerCase() === host : LOOPBACK.has(page.hostname)
  return same ? { ok: true, reason: 'same-origin' } : { ok: false, reason: 'foreign-origin' }
}

/**
 * True when the request comes from A6's own page, or from something that is
 * not a web page at all.
 *
 * A web page on another site can post to 127.0.0.1 too. Browsers send
 * cross-origin writes as simple requests and only block the *read*, so the
 * runtime has to refuse them itself. Requests with no Origin header (CLI,
 * curl, Electron main process) are allowed. A request with an Origin must
 * come from the same host and port it is addressed to, which is A6's own
 * page: a page on another local port (a dev server, a notebook) is a
 * different site and is refused. `rejectForeignHost` has already checked that
 * the address is this machine's.
 */
export function fromOwnPage(req, allowedOrigins = null) {
  return checkRequestOrigin(req, allowedOrigins).ok
}

/**
 * Guard every write under /api/. Returns true when the request was refused
 * and a 403 has been written.
 */
export function rejectForeignWrite(req, res, allowedOrigins = null) {
  const method = String(req.method || 'GET').toUpperCase()
  if (method === 'GET' || method === 'HEAD') return false
  const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
  if (!pathname.startsWith('/api/')) return false
  if (checkRequestOrigin(req, allowedOrigins).ok) return false
  res.writeHead(403, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: 'The local runtime only accepts changes from A6’s own page.' }))
  return true
}
