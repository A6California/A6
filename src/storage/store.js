import { existsSync, readdirSync, statSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { atomicWriteJson } from '../lib/atomic-write.js'
import { DEFAULT_HOME_TITLE, displayHomeTitle, needsDefaultHomeTitle } from '../lib/home-board.js'
import { isBackgroundPattern, normalizeViewCamera } from '../lib/canvas-view.js'
import { appDataPaths, canvasFile, canvasRelpath, viewDefaultsFile, viewFile, vaultPaths } from '../lib/paths.js'
import { withoutSyncConflicts } from '../lib/sync-folder.js'
import { isDailyId, slugify } from '../lib/slug.js'
import {
  collectAssetHashesFromSnapshot,
  listAssetFiles,
  putAsset,
} from '../vault/assets.js'
import { dailyLeafMark, documentForWrite, emptyDocument, migrateDocument, StaleRevError } from '../vault/documents.js'
import { exportMemory, listMemory, memorySearchText } from '../vault/memory.js'
import {
  getCanvas,
  listAssets,
  listCanvases,
  openIndex,
  replaceIndexRows,
  replaceMemoryFts,
  upsertAsset,
  upsertCanvas,
  withDb,
} from '../index/db.js'

const MIME_FROM_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
}

export function canvasId(kind, id) {
  if (kind === 'home') return 'home'
  if (kind === 'daily') return `daily:${id}`
  if (kind === 'project') return `project:${id}`
  throw new Error(`Unknown kind ${kind}`)
}

export function parseCanvasId(id) {
  if (id === 'home') return { kind: 'home', id: 'home' }
  if (id.startsWith('daily:')) return { kind: 'daily', id: id.slice(6) }
  if (id.startsWith('project:')) return { kind: 'project', id: id.slice(8) }
  throw new Error(`Unknown canvas id ${id}`)
}

export function productHref(kind, id) {
  if (kind === 'home') return '/home'
  if (kind === 'daily') return `/canvas/${id}`
  if (kind === 'project') return `/project/${id}`
  return '/home'
}

export function productCanvasId(kind, id) {
  if (kind === 'home') return 'home'
  if (kind === 'daily') return `daily-${id}`
  if (kind === 'project') return `project-${id}`
  return id
}

function uniqueProjectSlug(title, taken) {
  let base
  try {
    base = slugify(title)
  } catch {
    base = 'board'
  }
  if (!taken.has(base)) return base
  let n = 2
  while (taken.has(`${base}-${n}`)) n += 1
  return `${base}-${n}`
}

const inboxShapesCache = new Map()

/**
 * Whether the stored Home board (the Inbox) has anything on it. Unreadable
 * files count as used, so a board is never hidden by mistake.
 */
async function inboxHasShapes(vaultRoot) {
  const file = vaultPaths(vaultRoot).home
  let info
  try {
    info = statSync(file)
  } catch {
    return false
  }
  const cached = inboxShapesCache.get(file)
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.used
  let used = true
  try {
    const shapes = JSON.parse(await readFile(file, 'utf8'))?.shapes
    used = Boolean(shapes) && Object.keys(shapes).length > 0
  } catch {
    used = true
  }
  inboxShapesCache.set(file, { mtimeMs: info.mtimeMs, size: info.size, used })
  return used
}

export async function listVaultBoards(vaultRoot, ctx = {}) {
  return withDb(vaultRoot, ctx, async (db) => {
    return listCanvases(db).map((row) => {
      const parsed = parseCanvasId(row.id)
      return {
        id: parsed.id,
        kind: row.kind,
        title: row.kind === 'home' ? displayHomeTitle(row.title) : (row.title || parsed.id),
        starred: Boolean(row.starred),
        archived: Boolean(row.archived),
        rev: row.rev,
        updatedAt: row.updated_at,
        createdAt: row.created_at ?? null,
        canvasId: productCanvasId(row.kind, parsed.id),
        href: productHref(row.kind, parsed.id),
      }
    })
  })
}

/**
 * The boards a person picks from (sidebar, Desk, ⌘K). Same as listVaultBoards,
 * except an Inbox with nothing on it is left out: new people never see one.
 * Sync, check-ins and Em still read every board through listVaultBoards.
 */
export async function listShownBoards(vaultRoot, ctx = {}) {
  const boards = await listVaultBoards(vaultRoot, ctx)
  if (!boards.some((board) => board.kind === 'home') || await inboxHasShapes(vaultRoot)) return boards
  return boards.filter((board) => board.kind !== 'home')
}

export async function createProjectBoard(vaultRoot, { title } = {}, ctx = {}) {
  const existing = await listVaultBoards(vaultRoot, ctx)
  const projects = existing.filter((board) => board.kind === 'project')
  const explicit = String(title || '').trim()
  const boardTitle = explicit || 'Untitled'
  const slug = uniqueProjectSlug(explicit || 'board', new Set(projects.map((board) => board.id)))
  const saved = await saveCanvas(vaultRoot, {
    kind: 'project',
    id: slug,
    snapshot: emptyDocument(),
    title: boardTitle,
  }, ctx)
  return {
    id: slug,
    kind: 'project',
    title: boardTitle,
    canvasId: `project-${slug}`,
    href: `/project/${slug}`,
    rev: saved.rev,
    createdAt: saved.document.createdAt ?? null,
  }
}

export async function renameProjectBoard(vaultRoot, { id, title }, ctx = {}) {
  return renameBoard(vaultRoot, { kind: 'project', id, title }, ctx)
}

async function loadBoardForRename(vaultRoot, kind, boardId, ctx) {
  const loaded = await loadCanvas(vaultRoot, kind, boardId, ctx)
  if (loaded) return loaded
  if (kind === 'home') return { document: emptyDocument(), view: null, rev: null }
  throw new Error('Board not found')
}

export async function renameBoard(vaultRoot, { kind, id, title }, ctx = {}) {
  if (kind !== 'project' && kind !== 'home') throw new Error('Only home and project boards can be renamed')
  const nextTitle = String(title || '').trim()
  if (!nextTitle) throw new Error('Title is required')
  const boardId = kind === 'home' ? 'home' : id
  const loaded = await loadBoardForRename(vaultRoot, kind, boardId, ctx)
  const saved = await saveCanvas(vaultRoot, {
    kind,
    id: boardId,
    snapshot: {
      ...loaded.document,
      camera: loaded.view?.camera,
    },
    expectedRev: loaded.rev,
    metadataOnly: true,
    title: nextTitle,
  }, ctx)
  return {
    id: boardId,
    kind,
    title: nextTitle,
    starred: Boolean(loaded.document.starred),
    archived: Boolean(loaded.document.archived),
    canvasId: productCanvasId(kind, boardId),
    href: productHref(kind, boardId),
    rev: saved.rev,
  }
}

/** Pin or archive a project board, or the Inbox (the stored Home board). */
export async function patchBoard(vaultRoot, { kind = 'project', id, starred, archived }, ctx = {}) {
  if (kind !== 'project' && kind !== 'home') throw new Error('Only project boards and the Inbox can be pinned or archived')
  const boardId = kind === 'home' ? 'home' : id
  const loaded = await loadCanvas(vaultRoot, kind, boardId, ctx)
  if (!loaded) throw new Error('Board not found')
  const nextStarred = starred === undefined ? Boolean(loaded.document.starred) : Boolean(starred)
  const nextArchived = archived === undefined ? Boolean(loaded.document.archived) : Boolean(archived)
  const saved = await saveCanvas(vaultRoot, {
    kind,
    id: boardId,
    snapshot: {
      ...loaded.document,
      camera: loaded.view?.camera,
      starred: nextStarred,
      archived: nextArchived,
    },
    expectedRev: loaded.rev,
    metadataOnly: true,
    title: loaded.document.title,
  }, ctx)
  return {
    id: boardId,
    kind,
    title: kind === 'home' ? displayHomeTitle(loaded.document.title) : loaded.document.title,
    starred: nextStarred,
    archived: nextArchived,
    canvasId: productCanvasId(kind, boardId),
    href: productHref(kind, boardId),
    rev: saved.rev,
  }
}

export async function ensureHomeBoardTitle(vaultRoot, ctx = {}) {
  const loaded = await loadCanvas(vaultRoot, 'home', 'home', ctx)
  if (!loaded) return null
  const title = loaded.document.title
  // Already "Home": nothing to migrate. Without this check every board list
  // rewrote the whole Home file and bumped its rev.
  if (title === DEFAULT_HOME_TITLE || !needsDefaultHomeTitle(title)) return title
  try {
    await saveCanvas(vaultRoot, {
      kind: 'home',
      id: 'home',
      snapshot: {
        ...loaded.document,
        camera: loaded.view?.camera,
      },
      expectedRev: loaded.rev,
      metadataOnly: true,
      title: DEFAULT_HOME_TITLE,
    }, ctx)
  } catch (error) {
    // A Home save landed between our read and write. The rename is cosmetic
    // and retries on the next list, so it must never fail the list itself.
    if (!(error instanceof StaleRevError)) throw error
  }
  return DEFAULT_HOME_TITLE
}

async function readJsonWithBak(file) {
  for (const candidate of [file, `${file}.bak`]) {
    if (!existsSync(candidate)) continue
    try {
      return { raw: JSON.parse(await readFile(candidate, 'utf8')), from: candidate }
    } catch {
      // try next
    }
  }
  return { raw: null, from: null }
}

/** Stable JSON: the same value with keys in any order prints the same. */
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

const REV_FIELDS = new Set(['rev', 'contentRev'])
const withoutRevs = (document) => Object.fromEntries(Object.entries(document).filter(([key]) => !REV_FIELDS.has(key)))

/** Two vault documents that would write the same board, revision counters aside. */
export function sameDocument(a, b) {
  return stableJson(withoutRevs(a)) === stableJson(withoutRevs(b))
}

const canvasLocks = new Map()

function withCanvasLock(idKey, fn) {
  const prev = canvasLocks.get(idKey) || Promise.resolve()
  const next = prev.then(fn, fn)
  canvasLocks.set(idKey, next.catch(() => {}))
  return next
}

function isMissingExpectedRev(onDisk, checkedRev, expectedRev) {
  return Boolean(onDisk) && checkedRev > 0 && (expectedRev == null || !Number.isInteger(expectedRev))
}

/**
 * Write a canvas file.
 *
 * Content writes (the canvas client, board creation, replay) carry shapes and
 * pages and are checked against `contentRev`, the last write that changed
 * them. Metadata writes (rename, star, archive) pass `metadataOnly`: they keep
 * the shapes on disk, bump `rev` only, and are checked against `rev`.
 */
export async function saveCanvas(vaultRoot, { kind, id, snapshot, expectedRev = null, title, metadataOnly = false }, ctx = {}) {
  const slug = kind === 'project' ? slugify(id) : kind === 'daily' ? id : 'home'
  if (kind === 'daily' && !isDailyId(slug)) throw new Error('Daily id must be YYYY-MM-DD')
  const idKey = canvasId(kind, slug)
  return withCanvasLock(idKey, () => withDb(vaultRoot, ctx, async (db) => {
    const file = canvasFile(vaultRoot, kind, slug)
    const existingRow = getCanvas(db, idKey)
    const filePresent = existsSync(file)
    const onDisk = filePresent ? (await readJsonWithBak(file)).raw : null
    // A file that is there but cannot be parsed is not an empty board.
    // Treating it as missing would overwrite the bytes with a new document.
    if (filePresent && !onDisk) {
      const error = new Error(`Canvas file exists but could not be read: ${file}`)
      error.code = 'CANVAS_UNREADABLE'
      throw error
    }
    const diskRev = onDisk && Number.isInteger(onDisk.rev) ? onDisk.rev : (existingRow?.rev ?? 0)
    const diskContentRev = onDisk && Number.isInteger(onDisk.contentRev) ? onDisk.contentRev : diskRev
    const checkedRev = metadataOnly ? diskRev : diskContentRev
    if (isMissingExpectedRev(onDisk, checkedRev, expectedRev)) {
      throw new StaleRevError(checkedRev, expectedRev)
    }
    if (expectedRev != null && checkedRev !== expectedRev) {
      throw new StaleRevError(checkedRev, expectedRev)
    }
    const nextRev = diskRev + 1
    // Stamp the creation time on the first write only, so editing an older
    // board never makes it look new.
    const createdAt = onDisk?.createdAt ?? existingRow?.created_at ?? (onDisk || existingRow ? null : Date.now())
    // A metadata write keeps whatever shapes are on disk now, never the
    // caller's copy, so it cannot roll back a content save it raced with.
    const body = metadataOnly && onDisk ? migrateDocument(onDisk).document : documentForWrite(snapshot)
    const document = {
      ...body,
      title: title ?? snapshot?.title ?? onDisk?.title ?? (kind === 'home' ? DEFAULT_HOME_TITLE : slug),
      starred: snapshot?.starred ?? onDisk?.starred ?? false,
      archived: snapshot?.archived ?? onDisk?.archived ?? false,
      rev: nextRev,
      contentRev: metadataOnly ? diskContentRev : nextRev,
      ...(Number.isFinite(createdAt) ? { createdAt } : {}),
      ...dailyLeafMark(body, onDisk),
    }
    // The canvas re-sends an unchanged board when it opens and when you leave
    // it. The file's own time is the board's last edit (Recent in the
    // sidebar), so a save that changes nothing must not touch the file.
    const kept = onDisk ? migrateDocument(onDisk).document : null
    if (kept && sameDocument(kept, document)) {
      return { id: idKey, rev: diskRev, contentRev: diskContentRev, path: file, document: kept, unchanged: true }
    }
    await atomicWriteJson(file, document)
    upsertCanvas(db, {
      id: idKey,
      kind,
      title: document.title,
      snapshotRelpath: canvasRelpath(kind, slug),
      rev: nextRev,
      updatedAt: Date.now(),
      starred: document.starred,
      archived: document.archived,
      createdAt: document.createdAt,
    })
    return { id: idKey, rev: nextRev, contentRev: document.contentRev, path: file, document }
  }))
}

export async function loadCanvas(vaultRoot, kind, id, ctx = {}) {
  const slug = kind === 'project' ? slugify(id) : kind === 'daily' ? id : 'home'
  // Reads check the id as writes do, so `daily-../../x` cannot read a file outside the vault.
  if (kind === 'daily' && !isDailyId(slug)) return null
  const file = canvasFile(vaultRoot, kind, slug)
  const { raw } = await readJsonWithBak(file)
  if (!raw) return null
  const { document, view: legacyView, migrated } = migrateDocument(raw)
  const idKey = canvasId(kind, slug)
  const saved = await readViewFile(vaultRoot, idKey, ctx)
  // Older vault files carried the camera inline; app-data wins once written.
  const legacyCamera = raw.camera ? normalizeViewCamera(legacyView.camera) : null
  return withDb(vaultRoot, ctx, async (db) => {
    const row = getCanvas(db, idKey)
    return {
      id: idKey,
      document,
      view: { camera: saved.camera ?? legacyCamera },
      migrated,
      rev: document.rev || row?.rev || 0,
      contentRev: document.contentRev ?? (document.rev || row?.rev || 0),
      path: file,
    }
  })
}

async function readJsonObject(file) {
  if (!existsSync(file)) return {}
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  } catch {
    return {}
  }
}

async function readViewFile(vaultRoot, idKey, ctx = {}) {
  const raw = await readJsonObject(viewFile(vaultRoot, idKey, ctx.env, ctx.platform))
  return {
    camera: normalizeViewCamera(raw.camera),
    background: isBackgroundPattern(raw.background) ? raw.background : null,
  }
}

function viewIdKey(kind, id) {
  const slug = kind === 'project' ? slugify(id) : kind === 'daily' ? id : 'home'
  if (kind === 'daily' && !isDailyId(slug)) throw new Error('Daily id must be YYYY-MM-DD')
  return canvasId(kind, slug)
}

/**
 * Camera and background pattern for one board, plus the pattern the person
 * picked last on any board (what a board without its own choice shows).
 * Works for boards that have no vault file yet.
 */
export async function readCanvasView(vaultRoot, kind, id, ctx = {}) {
  const idKey = viewIdKey(kind, id)
  const view = await readViewFile(vaultRoot, idKey, ctx)
  const defaults = await readJsonObject(viewDefaultsFile(vaultRoot, ctx.env, ctx.platform))
  return {
    ...view,
    lastBackground: isBackgroundPattern(defaults.lastBackground) ? defaults.lastBackground : null,
  }
}

/**
 * The only writer of board view state. Merges the fields given, so a camera
 * save never clears the pattern and a pattern save never moves the camera.
 */
export async function saveCanvasView(vaultRoot, kind, id, { camera, background, remember = true } = {}, ctx = {}) {
  const idKey = viewIdKey(kind, id)
  const nextCamera = camera === undefined ? undefined : normalizeViewCamera(camera)
  if (camera !== undefined && !nextCamera) throw new Error('camera needs finite x, y and a positive z')
  if (background !== undefined && !isBackgroundPattern(background)) throw new Error('Unknown background pattern')
  return withCanvasLock(`view:${idKey}`, async () => {
    const file = viewFile(vaultRoot, idKey, ctx.env, ctx.platform)
    const current = await readJsonObject(file)
    const next = {
      ...current,
      ...(nextCamera ? { camera: nextCamera } : {}),
      ...(background !== undefined ? { background } : {}),
    }
    await atomicWriteJson(file, next)
    if (background !== undefined && remember) {
      const defaultsFile = viewDefaultsFile(vaultRoot, ctx.env, ctx.platform)
      const defaults = await readJsonObject(defaultsFile)
      await atomicWriteJson(defaultsFile, { ...defaults, lastBackground: background })
    }
    return readCanvasView(vaultRoot, kind, id, ctx)
  })
}

/**
 * Give every board that is already there, and has no pattern of its own, the
 * pattern it shows right now. Call this before the pattern for new boards
 * changes (a pick with `remember`, or Settings → Background for new boards),
 * so the new default only reaches boards made after. Without it, a board you
 * never picked on quietly followed your latest pick on any other board.
 * "Already there" = a vault file, or a view file (you opened and moved it).
 * @returns {Promise<number>} how many boards were given their pattern
 */
export async function keepBoardBackgrounds(vaultRoot, pattern, ctx = {}) {
  if (!isBackgroundPattern(pattern)) return 0
  const ids = new Set(catalogCanvasFiles(vaultRoot).map((c) => canvasId(c.kind, c.id)))
  const viewDir = appDataPaths(vaultRoot, ctx.env, ctx.platform).view
  if (existsSync(viewDir)) {
    for (const name of await readdir(viewDir)) {
      if (name.endsWith('.json') && !name.startsWith('_')) ids.add(basename(name, '.json'))
    }
  }
  let kept = 0
  for (const idKey of ids) {
    await withCanvasLock(`view:${idKey}`, async () => {
      const file = viewFile(vaultRoot, idKey, ctx.env, ctx.platform)
      const current = await readJsonObject(file)
      if (isBackgroundPattern(current.background)) return
      await atomicWriteJson(file, { ...current, background: pattern })
      kept += 1
    })
  }
  return kept
}

export async function saveAsset(vaultRoot, buffer, mime, ctx = {}) {
  const stored = await putAsset(vaultRoot, buffer, mime)
  return withDb(vaultRoot, ctx, async (db) => {
    upsertAsset(db, stored)
    return stored
  })
}

function catalogCanvasFiles(vaultRoot) {
  const paths = vaultPaths(vaultRoot)
  const canvases = []
  if (existsSync(paths.home)) {
    canvases.push({ kind: 'home', id: 'home', file: paths.home, rel: 'canvases/home.json' })
  }
  if (existsSync(paths.daily)) {
    for (const name of withoutSyncConflicts(readdirSync(paths.daily))) {
      if (!name.endsWith('.json')) continue
      canvases.push({
        kind: 'daily',
        id: basename(name, '.json'),
        file: join(paths.daily, name),
        rel: `canvases/daily/${name}`,
      })
    }
  }
  if (existsSync(paths.projects)) {
    for (const name of withoutSyncConflicts(readdirSync(paths.projects))) {
      if (!name.endsWith('.json')) continue
      canvases.push({
        kind: 'project',
        id: basename(name, '.json'),
        file: join(paths.projects, name),
        rel: `canvases/projects/${name}`,
      })
    }
  }
  return canvases
}

/**
 * Read every board file and every image name, and work out the index rows.
 * Nothing is written here: the reads are slow and async, the write is one
 * short transaction (replaceIndexRows).
 *
 * An image is indexed once however many boards point at it, and also when no
 * board does. `assetRows` is keyed by hash so "already have it" is one lookup.
 * Asking the index table instead, once per image, made launch time grow with
 * the square of the image count: about 6 s at 4,000 images.
 */
async function collectIndexRows(vaultRoot) {
  const errors = []
  const canvases = []
  const assetRows = new Map()
  const assetFiles = await listAssetFiles(vaultRoot)
  const assetIndex = new Map(assetFiles.map((name) => [name.split('.')[0], name]))
  const addAsset = (hash) => {
    const name = assetIndex.get(hash)
    if (name && !assetRows.has(hash)) assetRows.set(hash, assetRow(vaultRoot, hash, name))
  }

  for (const item of catalogCanvasFiles(vaultRoot)) {
    const { raw, from } = await readJsonWithBak(item.file)
    if (!raw) {
      errors.push(`Unreadable canvas ${item.rel}`)
      continue
    }
    const { document } = migrateDocument(raw)
    canvases.push({
      id: canvasId(item.kind, item.id),
      kind: item.kind,
      title: document.title ?? item.id,
      snapshotRelpath: item.rel,
      rev: document.rev || 1,
      updatedAt: Date.now(),
      starred: document.starred,
      archived: document.archived,
      createdAt: document.createdAt,
    })
    for (const hash of collectAssetHashesFromSnapshot(document)) addAsset(hash)
    if (from?.endsWith('.bak')) errors.push(`Used backup for ${item.rel}`)
  }
  for (const hash of assetIndex.keys()) addAsset(hash)

  return { canvases, assets: [...assetRows.values()], errors }
}

export async function rebuildIndex(vaultRoot, ctx = {}) {
  return withDb(vaultRoot, ctx, async (db) => {
    const { errors, ...rows } = await collectIndexRows(vaultRoot)
    replaceIndexRows(db, rows)
    await reindexMemory(vaultRoot, { ...ctx, db })
    return { canvases: listCanvases(db), assets: listAssets(db), errors }
  })
}

function assetRow(vaultRoot, hash, name) {
  const abs = join(vaultPaths(vaultRoot).assets, name)
  const ext = name.split('.').pop()
  let bytes = 0
  try { bytes = statSync(abs).size } catch { /* placeholder */ }
  return {
    hash,
    mime: MIME_FROM_EXT[ext] || 'application/octet-stream',
    bytes,
    relpath: `assets/${name}`,
  }
}

export async function reindexMemory(vaultRoot, ctx = {}) {
  return withDb(vaultRoot, ctx, async (db) => {
    const rows = []
    for (const record of await listMemory(vaultRoot)) {
      rows.push({
        content: memorySearchText(record),
        source: `${record.kind}:${record.id}`,
      })
    }
    const threadDir = vaultPaths(vaultRoot).threads
    if (existsSync(threadDir)) {
      for (const name of await readdir(threadDir)) {
        if (!name.endsWith('.jsonl')) continue
        const text = await readFile(join(threadDir, name), 'utf8')
        rows.push({ content: text, source: `thread:${basename(name, '.jsonl')}` })
      }
    }
    replaceMemoryFts(db, rows)
    return rows.length
  })
}

export { exportMemory, listCanvases, openIndex, appDataPaths, withDb }
