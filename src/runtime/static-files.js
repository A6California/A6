import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'

const MIME = {
  css: 'text/css; charset=utf-8',
  gif: 'image/gif',
  html: 'text/html; charset=utf-8',
  ico: 'image/x-icon',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  js: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8',
  // The PDF worker is built as .mjs. A browser runs a module only when it is served as JavaScript.
  mjs: 'text/javascript; charset=utf-8',
  png: 'image/png',
  svg: 'image/svg+xml',
  txt: 'text/plain; charset=utf-8',
  wasm: 'application/wasm',
  webp: 'image/webp',
  woff: 'font/woff',
  woff2: 'font/woff2',
}

function safeJoin(root, urlPath) {
  const decoded = decodeURIComponent(String(urlPath || '/').split('?')[0] || '/')
  const relative = decoded.replace(/^\/+/, '')
  const abs = resolve(root, relative)
  const base = resolve(root)
  if (abs !== base && !abs.startsWith(base + sep)) return null
  return abs
}

export function resolveStaticFile(staticRoot, urlPath) {
  const requested = safeJoin(staticRoot, urlPath)
  if (!requested) return null
  if (existsSync(requested) && statSync(requested).isFile()) return requested
  const index = join(resolve(staticRoot), 'index.html')
  if (existsSync(index) && statSync(index).isFile()) return index
  return null
}

export function contentTypeFor(filePath) {
  const ext = extname(filePath).slice(1).toLowerCase()
  return MIME[ext] || 'application/octet-stream'
}

export function sendStaticFile(res, filePath) {
  res.writeHead(200, {
    'content-type': contentTypeFor(filePath),
    'cache-control': extname(filePath) === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
  })
  createReadStream(filePath).pipe(res)
}

export function trySendStatic(res, staticRoot, urlPath) {
  const filePath = resolveStaticFile(staticRoot, urlPath)
  if (!filePath) return false
  sendStaticFile(res, filePath)
  return true
}
