// Error reports: one redacted shape for renderer, runtime and Electron errors.
//
// Everything here runs before a report is written to app-data, so the local
// journal and what Settings → Privacy and Feedback may send are the same
// redacted row. Rules (docs/TRACING.md): no vault content, file names,
// paths outside the app, URLs, keys, emails or long quoted text.

import { createHash } from 'node:crypto'

export const MESSAGE_MAX = 300
export const FRAMES_MAX = 40
export const BREADCRUMBS_MAX = 30
const LABEL_MAX = 120
const SOURCES = new Set(['renderer', 'runtime', 'electron-main', 'render-process-gone', 'child-process-gone'])
const VAULT_DIRS = new Set(['canvases', 'assets', 'threads', 'comments', 'notes', 'memory', 'styles', '.a6'])

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** A path root as a pattern that matches either slash direction. */
function rootPattern(root) {
  const trimmed = String(root).replace(/[\\/]+$/, '')
  return trimmed.split(/[\\/]/).map(escapeRegExp).join('[\\\\/]')
}

const PATH_TAIL = String.raw`((?:[\\/][^\s'"():,<>]*)?)`

function fromNodeModules(path) {
  const at = path.search(/node_modules[\\/]/)
  return at >= 0 ? path.slice(at).replace(/\\/g, '/') : null
}

function vaultTail(rest) {
  if (!rest || rest === '/' || rest === '\\') return ''
  const first = rest.replace(/^[\\/]/, '').split(/[\\/]/)[0]
  return VAULT_DIRS.has(first) ? `/${first}/…` : '/…'
}

/**
 * Redact free text: an error message, a stack line or a log line.
 * `roots` holds the machine's paths: { vaultRoot, appRoot, home }.
 */
export function redactText(text, roots = {}, max = MESSAGE_MAX) {
  if (text == null) return ''
  let out = String(text)
  // file:///Users/x → /Users/x, so the path rules below see it.
  out = out.replace(/file:\/\/\/?(?=[A-Za-z]:[\\/])|file:\/\//g, '')
  // The local runtime's own URLs become app-relative (assets/index-abc.js).
  out = out.replace(/https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/([^\s'"()?#]*)(?:[?#][^\s'"():]*)?/g, '$1')
  out = out.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s'"()<>]+/gi, '<url>')
  out = out.replace(/[^\s@<>"'()]+@[^\s@<>"'()]+\.[a-z]{2,}/gi, '<email>')

  const { vaultRoot, appRoot, home } = roots
  const rules = []
  if (vaultRoot) rules.push([vaultRoot, (_, rest) => `<vault>${vaultTail(rest)}`])
  if (appRoot) rules.push([appRoot, (_, rest) => (rest ? rest.replace(/^[\\/]/, '').replace(/\\/g, '/') : '<app>')])
  if (home) rules.push([home, (_, rest) => fromNodeModules(rest) || (rest ? '<path>' : '~')])
  rules.sort((a, b) => String(b[0]).length - String(a[0]).length)
  for (const [root, replace] of rules) {
    out = out.replace(new RegExp(rootPattern(root) + PATH_TAIL, 'gi'), replace)
  }
  // Packaged app frames outside the known root still drop the bundle location.
  out = out.replace(/(?:[A-Za-z]:)?[^\s'"():,<>]*app\.asar[\\/]/g, '')
  // Any other absolute path: keep node_modules frames, hide the rest.
  out = out.replace(/(?<=^|[\s'"(=,[])(?:[A-Za-z]:)?(?:[\\/][^\s'"():,<>\\/]+){2,}[\\/]?/g, (match) => (
    /^\/api\//.test(match) ? templatePath(match) : fromNodeModules(match) || '<path>'
  ))
  out = out
    .replace(/\b(?:sk|pk|rk|phc|phx|ghp|gho|ghs|ghu|github_pat|xox[abprs])[-_][A-Za-z0-9_-]{8,}/g, '<secret>')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '<secret>')
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '<secret>')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '<secret>')
    // Quoted prose (any space, or 17+ characters) and JSON bodies are where names, titles and model replies show up.
    .replace(/(["'`])([^"'`\n]*\s[^"'`\n]*|[^"'`\n]{17,})\1/g, '$1<text>$1')
    .replace(/\{[^{}]*\{[^{}]*\}[^{}]*\}|\{[^{}]{12,}\}/g, '{…}')
    .replace(/\d{7,}/g, '<n>')
  return out.length > max ? `${out.slice(0, max - 1)}…` : out
}

/**
 * An API or page path with ids taken out: /api/canvas/project-kiln → /api/canvas/:id.
 * Only short all-letter segments (route words) survive; board ids, dates and slugs do not.
 */
export function templatePath(path) {
  const clean = String(path || '').split(/[?#]/)[0]
  return clean
    .split('/')
    .map((segment, index) => (index === 0 || segment === '' || /^(?:[a-z]{1,20}|v\d)$/.test(segment) ? segment : ':id'))
    .join('/')
}

const V8_FRAME = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?\s*$/
const V8_BARE = /^\s*at (?:(.+?) \()?([^():]+)\)?\s*$/
const GECKO_FRAME = /^\s*(.*?)@(.+?):(\d+):(\d+)\s*$/

/** Frames from a V8 (Chromium, Node, Electron) or Gecko / WebKit stack, outermost last. */
export function parseStack(stack) {
  const frames = []
  for (const line of String(stack || '').split('\n')) {
    let match = line.match(V8_FRAME)
    if (match) {
      frames.push({ function: match[1] || '', filename: match[2], lineno: Number(match[3]), colno: Number(match[4]) })
    } else if ((match = line.match(V8_BARE)) && line.trim().startsWith('at ')) {
      frames.push({ function: match[1] || '', filename: match[2], lineno: null, colno: null })
    } else if ((match = line.match(GECKO_FRAME))) {
      frames.push({ function: match[1] || '', filename: match[2], lineno: Number(match[3]), colno: Number(match[4]) })
    }
    if (frames.length >= FRAMES_MAX) break
  }
  return frames
}

function isInApp(filename) {
  if (!filename) return false
  return !/^(?:node:|<|internal[\\/]|electron[\\/]|native\b|eval\b)|node_modules[\\/]|<anonymous>|^<path>|^~/.test(filename)
}

function cleanFunction(name) {
  const text = String(name || '').trim()
  return /^[\w$.<>[\] -]{1,120}$/.test(text) ? text.replace(/^async /, '') : ''
}

/** Redacted frames; `chunkIds` maps a raw file URL to its PostHog chunk id (readable source maps). */
export function redactFrames(frames, roots, chunkIds = {}) {
  return frames.slice(0, FRAMES_MAX).map((frame) => {
    const filename = redactText(frame.filename, roots, 200)
    const chunkId = typeof chunkIds?.[frame.filename] === 'string' ? chunkIds[frame.filename].slice(0, 80) : null
    return {
      function: cleanFunction(frame.function),
      filename,
      lineno: Number.isFinite(frame.lineno) ? frame.lineno : null,
      colno: Number.isFinite(frame.colno) ? frame.colno : null,
      inApp: isInApp(filename),
      ...(chunkId ? { chunkId } : {}),
    }
  })
}

/** React's component stack, as component names only. */
export function componentNames(componentStack) {
  const names = []
  for (const line of String(componentStack || '').split('\n')) {
    const match = line.match(/^\s*(?:at\s+)?([A-Z][\w$.]{0,60})\b/)
    if (match && !names.includes(match[1])) names.push(match[1])
    if (names.length >= 12) break
  }
  return names
}

const HTTP_CRUMB = /^(GET|HEAD|POST|PUT|PATCH|DELETE) (\/\S{0,80}) (\d{3} \d{1,7}ms|\d{3}|failed)$/

/**
 * A breadcrumb as stored, or null. Each kind has a fixed format, so a label
 * can only ever be code: an API call, a route template, a data-testid.
 */
export function cleanBreadcrumb(crumb) {
  if (!crumb || typeof crumb !== 'object') return null
  const at = typeof crumb.at === 'string' && !Number.isNaN(Date.parse(crumb.at)) ? crumb.at : null
  const raw = String(crumb.label || '').slice(0, LABEL_MAX)
  let label = null
  if (crumb.kind === 'http') {
    const match = raw.match(HTTP_CRUMB)
    if (match) label = `${match[1]} ${templatePath(match[2])} ${match[3]}`
  } else if (crumb.kind === 'route') {
    if (/^\/\S{0,80}$/.test(raw)) label = templatePath(raw)
  } else if (crumb.kind === 'click') {
    if (/^[\w-]{1,60}$/.test(raw)) label = raw
  }
  return label ? { ...(at ? { at } : {}), kind: crumb.kind, label } : null
}

function errorName(name) {
  const text = String(name || '')
  return /^[A-Za-z][\w]{0,39}$/.test(text) ? text : 'Error'
}

function fingerprintOf(source, name, frames, message) {
  const top = frames.find((frame) => frame.inApp)
  const basis = top ? `${top.filename}:${top.function}` : message.replace(/\d+/g, '#')
  return createHash('sha256').update(`${source}|${name}|${basis}`).digest('hex').slice(0, 16)
}

/**
 * One error report row, ready for app-data `errors.jsonl`.
 * `input`: { source, name, message, stack, componentStack, breadcrumbs, chunkIds, handled, at }
 * `app`: { version, runtime, electron, shell }
 */
export function buildErrorReport(input = {}, { roots = {}, app = {}, now = new Date() } = {}) {
  const source = SOURCES.has(input.source) ? input.source : 'runtime'
  const name = errorName(input.name)
  const message = redactText(String(input.message || name).split('\n')[0], roots)
  const frames = redactFrames(parseStack(input.stack), roots, input.chunkIds)
  const components = componentNames(input.componentStack)
  const breadcrumbs = (Array.isArray(input.breadcrumbs) ? input.breadcrumbs : [])
    .slice(-BREADCRUMBS_MAX)
    .map(cleanBreadcrumb)
    .filter(Boolean)
  return {
    v: 1,
    at: now.toISOString(),
    source,
    name,
    message,
    handled: input.handled === true,
    frames,
    ...(components.length ? { components } : {}),
    breadcrumbs,
    fingerprint: fingerprintOf(source, name, frames, message),
    app: {
      version: String(app.version || ''),
      runtime: ['node', 'electron', 'browser'].includes(app.runtime) ? app.runtime : 'node',
      ...(app.electron ? { electron: String(app.electron).slice(0, 20) } : {}),
      ...(app.shell === 'desktop' || app.shell === 'browser' ? { shell: app.shell } : {}),
    },
  }
}

/** The report as readable log text (local a6.log only). */
export function formatReport(row) {
  const lines = [`${row.name}: ${row.message}`]
  for (const frame of row.frames.slice(0, 8)) {
    const where = frame.lineno != null ? `${frame.filename}:${frame.lineno}:${frame.colno}` : frame.filename
    lines.push(`    at ${frame.function ? `${frame.function} (${where})` : where}`)
  }
  return lines.join('\n')
}
