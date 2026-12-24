// Window errors → the local runtime (POST /api/diagnostics/error).
//
// The runtime redacts and writes them to app-data whether or not sharing is
// on; sharing decides later what leaves the Mac. Breadcrumbs here are code
// labels only: route templates, API method + path template + status, and
// the data-testid of what was clicked. Never text the person typed or sees.

const ENDPOINT = '/api/diagnostics/error'
const CRUMBS_MAX = 30
const REPORTS_PER_PAGE = 20
const SAME_REPORT_GAP_MS = 5000

const crumbs = []
const recent = new Map()
let sentThisPage = 0
let installed = false
let nativeFetch = null

/** Same rule as src/lib/error-report.js: only short route words survive; ids become :id. */
export function routeTemplate(path) {
  return String(path || '').split(/[?#]/)[0].split('/')
    .map((segment, index) => (index === 0 || segment === '' || /^(?:[a-z]{1,20}|v\d)$/.test(segment) ? segment : ':id'))
    .join('/')
}

export function addCrumb(kind, label) {
  crumbs.push({ at: new Date().toISOString(), kind, label: String(label || '').slice(0, 120) })
  if (crumbs.length > CRUMBS_MAX) crumbs.splice(0, crumbs.length - CRUMBS_MAX)
}

/** PostHog chunk ids (added at build time for readable stacks), keyed by script URL. */
function chunkIdsFor(stack) {
  const map = globalThis._posthogChunkIds
  if (!map || typeof map !== 'object' || !stack) return {}
  const out = {}
  for (const [key, id] of Object.entries(map)) {
    const files = String(key).match(/https?:\/\/[^\s)]+?(?=:\d+:\d+)/g)
    const file = files?.[files.length - 1]
    if (file && stack.includes(file)) out[file] = id
  }
  return out
}

function shell() {
  return /\bA6Desktop\//.test(globalThis.navigator?.userAgent || '') ? 'desktop' : 'browser'
}

/** Report one error to the local runtime. Never throws; skips repeats and floods. */
export function reportError(error, { handled = false, componentStack = '' } = {}) {
  try {
    const err = error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Non-error thrown')
    const key = `${err.name}:${err.message}`
    const now = Date.now()
    if (sentThisPage >= REPORTS_PER_PAGE || now - (recent.get(key) || 0) < SAME_REPORT_GAP_MS) return
    recent.set(key, now)
    sentThisPage += 1
    const stack = String(err.stack || '')
    const body = JSON.stringify({
      name: err.name,
      message: err.message,
      stack: stack.slice(0, 16_000),
      componentStack: String(componentStack || '').slice(0, 4000),
      breadcrumbs: crumbs.slice(),
      chunkIds: chunkIdsFor(stack),
      handled,
      shell: shell(),
    })
    const send = nativeFetch || globalThis.fetch
    send?.(ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => {})
  } catch {
    // Reporting must never break the page.
  }
}

function wrapFetch() {
  nativeFetch = globalThis.fetch.bind(globalThis)
  globalThis.fetch = async (input, init) => {
    const started = performance.now()
    const method = (init?.method || input?.method || 'GET').toUpperCase()
    let path = ''
    try {
      const url = new URL(typeof input === 'string' ? input : input?.url || String(input), location.href)
      if (url.origin === location.origin && url.pathname.startsWith('/api/') && url.pathname !== ENDPOINT) path = url.pathname
    } catch {
      path = ''
    }
    try {
      const res = await nativeFetch(input, init)
      if (path) addCrumb('http', `${method} ${routeTemplate(path)} ${res.status} ${Math.round(performance.now() - started)}ms`)
      return res
    } catch (error) {
      if (path) addCrumb('http', `${method} ${routeTemplate(path)} failed`)
      throw error
    }
  }
}

function watchRoutes() {
  const note = () => addCrumb('route', routeTemplate(location.pathname))
  for (const name of ['pushState', 'replaceState']) {
    const original = history[name].bind(history)
    history[name] = (...args) => {
      const result = original(...args)
      note()
      return result
    }
  }
  addEventListener('popstate', note)
  note()
}

function watchClicks() {
  addEventListener('click', (event) => {
    const target = event.target?.closest?.('[data-testid]')
    const id = target?.getAttribute('data-testid')
    if (id && /^[\w-]{1,60}$/.test(id)) addCrumb('click', id)
  }, { capture: true, passive: true })
}

/** Install once at startup (src/main.jsx). */
export function installCrashReporting() {
  if (installed || typeof window === 'undefined') return
  installed = true
  if (typeof globalThis.fetch === 'function') wrapFetch()
  watchRoutes()
  watchClicks()
  addEventListener('error', (event) => {
    if (event.error || event.message) reportError(event.error || event.message)
  })
  addEventListener('unhandledrejection', (event) => {
    reportError(event.reason)
  })
}
