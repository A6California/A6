/**
 * The Welcome board: a normal project board written once, when a vault is
 * first made. Its layout lives in welcome-board.json (exported visually from
 * A6 with scripts/export-welcome-board.mjs) and its bundled images live in
 * welcome-assets/. The user owns it after that: edit, archive or delete it,
 * and it never comes back.
 */
import { existsSync, readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { canvasFile } from '../lib/paths.js'
import { readCanvasView, saveAsset, saveCanvas, saveCanvasView } from '../storage/store.js'
import { emptyDocument } from './documents.js'

export const WELCOME_ID = 'welcome-to-a6'
export const WELCOME_TITLE = 'Welcome to A6'
export const WELCOME_HREF = `/project/${WELCOME_ID}`

const TEMPLATE_URL = new URL('./welcome-board.json', import.meta.url)
const ASSETS_DIR = fileURLToPath(new URL('./welcome-assets/', import.meta.url))
const ASSET_PREFIX = 'welcome-asset://'

const MIME_BY_EXT = {
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

let cachedTemplate = null

function loadTemplate() {
  if (!cachedTemplate) {
    cachedTemplate = JSON.parse(readFileSync(TEMPLATE_URL, 'utf8'))
  }
  return cachedTemplate
}

function cloneShapes(shapes) {
  return structuredClone(shapes || {})
}

export function welcomeShapes() {
  return Object.values(cloneShapes(loadTemplate().shapes))
}

export function welcomeDocument() {
  const tpl = loadTemplate()
  const base = emptyDocument()
  return {
    ...base,
    title: tpl.title || WELCOME_TITLE,
    currentPageId: tpl.currentPageId || base.currentPageId,
    pages: Array.isArray(tpl.pages) && tpl.pages.length ? structuredClone(tpl.pages) : base.pages,
    shapes: cloneShapes(tpl.shapes),
  }
}

async function hydrateWelcomeAssets(vaultRoot, snapshot, ctx) {
  const uploaded = new Map()
  for (const shape of Object.values(snapshot.shapes || {})) {
    const src = shape?.props?.src
    if (typeof src !== 'string' || !src.startsWith(ASSET_PREFIX)) continue
    const fileName = src.slice(ASSET_PREFIX.length)
    let href = uploaded.get(fileName)
    if (!href) {
      const bytes = readFileSync(`${ASSETS_DIR}${fileName}`)
      const mime = MIME_BY_EXT[extname(fileName).toLowerCase()] || 'application/octet-stream'
      const stored = await saveAsset(vaultRoot, bytes, mime, ctx)
      href = stored.href
      uploaded.set(fileName, href)
    }
    shape.props.src = href
  }
}

async function seedInitialCamera(vaultRoot, ctx) {
  const camera = loadTemplate().initialCamera
  if (!camera) return
  const existing = await readCanvasView(vaultRoot, 'project', WELCOME_ID, ctx)
  if (existing?.camera) return
  await saveCanvasView(vaultRoot, 'project', WELCOME_ID, { camera }, ctx)
}

/** Write the Welcome board if its file is not there. Only call this for a vault made just now. */
export async function seedWelcomeBoard(vaultRoot, ctx = {}) {
  if (existsSync(canvasFile(vaultRoot, 'project', WELCOME_ID))) return null
  const snapshot = welcomeDocument()
  await hydrateWelcomeAssets(vaultRoot, snapshot, ctx)
  const saved = await saveCanvas(vaultRoot, {
    kind: 'project',
    id: WELCOME_ID,
    snapshot,
    title: WELCOME_TITLE,
  }, ctx)
  await seedInitialCamera(vaultRoot, ctx)
  return saved
}
