/**
 * `a6 capture <url...>` — save page shots as vault assets, and optionally
 * drop the folds into the existing staging tray on a board.
 *
 * No new vault folder. The tray marker stays `meta.source = "layout:staging-tray"`.
 * The page URL is `meta.page` (`{ url, kind, capturedAt }`), because `meta.source`
 * is already the layout marker and layout checks require that string.
 */

import { resolve } from 'node:path'
import { capturePages, factsAlt } from '../../server/agent-v2/fetchers/capturePage.js'
import { compileCanvasProgram } from '../../server/agent-v2/canvas-program/compile.js'
import { applyBatchToClosedBoard } from '../runtime/closed-board-write.js'
import { initVault } from './init.js'
import { putAsset } from '../vault/assets.js'
import { SERVE_HOST, SERVE_PORT } from '../lib/paths.js'
import { probeA6Health } from '../lib/listen-conflict.js'
import { slugify } from '../lib/slug.js'
import { listVaultBoards, loadCanvas, productCanvasId, productHref, rebuildIndex, saveCanvasView } from '../storage/store.js'

const FOLD_MIME = 'image/jpeg'

function boardId(board) {
  return board.kind === 'home' ? 'home' : board.id
}

function aliasesFor(board) {
  const id = boardId(board)
  const aliases = [id, board.canvasId, board.href]
  if (board.kind === 'project') aliases.push(`project:${id}`, `project-${id}`)
  if (board.kind === 'daily') aliases.push(`daily:${id}`, `daily-${id}`)
  return aliases.filter(Boolean)
}

/** Match an existing board. A title or a slug only matches a board that is already there. */
export function findVaultBoard(boards, ref) {
  const raw = String(ref || '').trim()
  if (!raw) return null
  const lowered = raw.toLowerCase()
  let slug = null
  try { slug = slugify(raw) } catch { slug = null }
  const open = (boards || []).filter((board) => !board.archived)
  return open.find((board) => {
    if (aliasesFor(board).some((alias) => alias === raw || alias.toLowerCase() === lowered)) return true
    if (board.title && board.title.toLowerCase() === lowered) return true
    return Boolean(slug) && slug === boardId(board)
  }) || null
}

export function formatBoardList(boards) {
  const open = (boards || []).filter((board) => !board.archived)
  if (!open.length) return 'This vault has no boards yet. Open A6 and create one, then pass its id.'
  const lines = ['Boards in this vault (pass the id, the file name under canvases/):']
  for (const board of open) {
    lines.push(`  ${boardId(board)}    ${board.title}    ${board.href}`)
  }
  return lines.join('\n')
}

export function unknownBoardError(ref, boards) {
  return `No board "${ref}".\n${formatBoardList(boards)}`
}

async function storeShot(vaultRoot, bytes, mime) {
  if (!bytes?.length) return null
  return putAsset(vaultRoot, bytes, mime)
}

/** Add one tray item per image file pulled from the page. */
function pushFileItems(items, files, page, capturedAt) {
  for (const file of files) {
    items.push({
      kind: 'image',
      src: file.href,
      alt: file.alt || 'Image from the page',
      section: 'Images',
      page: {
        url: file.sourceUrl || page.finalUrl || page.url,
        imageUrl: file.imageUrl || null,
        kind: 'asset',
        capturedAt,
      },
    })
  }
}

/** Add one tray item per cropped section of the page shot. */
function pushCropItems(items, crops, page, capturedAt) {
  for (const crop of crops) {
    items.push({
      kind: 'image',
      src: crop.href,
      alt: [crop.section, factsAlt(page.facts)].filter(Boolean).join('. '),
      section: crop.section || 'Subject',
      page: {
        url: crop.sourceUrl || page.finalUrl || page.url,
        kind: crop.kind || 'crop',
        capturedAt,
      },
    })
  }
}

/** Add the tray items for one page: its image files, else its crops, else its fold shot. */
function pushPageItems(items, page, capturedAt) {
  if (page.status !== 'captured') return
  const files = (page.assets?.files || []).filter((file) => file?.href)
  if (page.assetOnly && !files.length) return
  if (files.length) {
    pushFileItems(items, files, page, capturedAt)
    return
  }
  const crops = (page.assets?.crops || []).filter((crop) => crop?.href)
  if (crops.length) {
    pushCropItems(items, crops, page, capturedAt)
    return
  }
  if (!page.assets?.fold) return
  items.push({
    kind: 'image',
    src: page.assets.fold,
    alt: factsAlt(page.facts),
    section: 'References',
    page: { url: page.finalUrl || page.url, kind: 'fold', capturedAt },
  })
}

/** Fold or crop shots as staging-tray items. `meta.page` carries the URL; `source` stays the tray marker. */
export function referenceItems(pages, capturedAt = new Date().toISOString()) {
  const items = []
  for (const page of pages) {
    pushPageItems(items, page, capturedAt)
  }
  return items
}

/** Compile a stageArtifacts tray against a live or saved board. Does not write. */
export function compileReferenceTray({ storeState, title, items, hint }) {
  return compileCanvasProgram({
    program: {
      version: 1,
      steps: [{
        op: 'stageArtifacts',
        title: title || 'References',
        kicker: 'References',
        items,
        ...(hint ? { hint } : {}),
      }],
    },
    storeState: {
      shapes: storeState?.shapes || {},
      currentPageId: storeState?.currentPageId,
    },
  })
}

function pageUrl(page) {
  return page.finalUrl || page.url
}

function emptyAssets() {
  return { fold: null, full: null, heroes: [], crops: [], files: [] }
}

/** Save each crop shot. Returns how many saved crops Em can look at. */
async function storeCrops(root, page, assets, look) {
  let cropShots = 0
  for (const crop of page.crops || []) {
    const saved = await storeShot(root, crop.bytes, FOLD_MIME)
    if (!saved) continue
    const storedCrop = {
      href: saved.href,
      kind: crop.kind || 'crop',
      section: crop.section || 'Subject',
      sourceUrl: crop.sourceUrl || pageUrl(page),
    }
    assets.crops.push(storedCrop)
    if (crop.bytes?.length) {
      cropShots += 1
      look.push({ url: storedCrop.sourceUrl, bytes: crop.bytes })
    }
  }
  return cropShots
}

/** Save each image file pulled from the page. */
async function storeImages(root, page, assets, look) {
  for (const image of page.images || []) {
    const mime = image.mime || 'image/jpeg'
    const saved = await storeShot(root, image.bytes, mime)
    if (!saved) continue
    assets.files.push({
      href: saved.href,
      imageUrl: image.imageUrl || null,
      sourceUrl: pageUrl(page),
      alt: image.alt || '',
      kind: image.kind || 'img',
    })
    if (image.bytes?.length) {
      look.push({ url: image.imageUrl || pageUrl(page), bytes: image.bytes, mime })
    }
  }
}

async function storeHeroes(root, page, assets) {
  for (const hero of page.heroes || []) {
    const saved = await storeShot(root, hero.bytes, hero.mime || 'image/png')
    if (saved) assets.heroes.push({ href: saved.href, src: hero.src, mime: hero.mime })
  }
}

/** Save one captured page's shots. Em looks at its crops and files, else its fold. */
async function storePageAssets(root, page, folds, look) {
  const assets = emptyAssets()
  assets.fold = await storeShot(root, page.fold, FOLD_MIME)
  assets.full = await storeShot(root, page.full, FOLD_MIME)
  const hasFold = Boolean(page.fold?.length && assets.fold)
  if (hasFold) folds.push({ url: pageUrl(page), bytes: page.fold })
  const cropShots = await storeCrops(root, page, assets, look)
  await storeImages(root, page, assets, look)
  await storeHeroes(root, page, assets)
  if (!cropShots && !assets.files.length && hasFold) {
    look.push({ url: pageUrl(page), bytes: page.fold })
  }
  return assets
}

function storedAssets(assets) {
  return {
    fold: assets.fold?.href || null,
    full: assets.full?.href || null,
    heroes: assets.heroes,
    crops: assets.crops,
    files: assets.files,
  }
}

/** What a caller gets back for one page: no bytes. */
function storedPage(page, assets) {
  return {
    url: page.url,
    finalUrl: page.finalUrl || null,
    status: page.status,
    reason: page.reason || null,
    ms: page.ms || null,
    facts: page.facts || null,
    hiddenOverlays: page.hiddenOverlays || 0,
    cropFallback: page.cropFallback || null,
    assetOnly: page.assetOnly === true,
    outlinks: Array.isArray(page.outlinks) ? page.outlinks.slice(0, 24) : [],
    assets: storedAssets(assets),
  }
}

/**
 * Save captured pages as vault assets. Bytes stay off the returned pages.
 * `folds` is the jpeg bytes, in page order, for Em to look at.
 */
export async function storeCapturedPages(vaultRoot, pages) {
  const root = resolve(vaultRoot)
  const stored = []
  const folds = []
  const look = []
  for (const page of pages) {
    const assets = page.status === 'captured'
      ? await storePageAssets(root, page, folds, look)
      : emptyAssets()
    stored.push(storedPage(page, assets))
  }
  return { pages: stored, folds, look }
}

async function listeningA6(vaultRoot, ctx) {
  if (ctx.place === 'file') return null
  const env = ctx.env || process.env
  const host = env.A6_HOST || SERVE_HOST
  const port = Number(env.A6_PORT || SERVE_PORT)
  const fetchImpl = ctx.fetch || globalThis.fetch
  const probe = await probeA6Health({ host, port, fetchImpl })
  if (probe.kind !== 'a6') return null
  const theirs = probe.body?.vault ? resolve(probe.body.vault) : ''
  if (!theirs || theirs !== resolve(vaultRoot)) return null
  return { host, port, home: probe.home, fetchImpl }
}

async function handToOpenWindow(running, { surfaceId, title, operations }) {
  const res = await running.fetchImpl(`http://${running.host}:${running.port}/api/muse/jobs/place`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      surfaceId,
      title,
      operations: operations.map((op, index) => ({
        opId: op.id || `capture-${index}`,
        actionType: op.actionType,
        params: op.params,
      })),
    }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const error = new Error(
      `A6 is open at ${running.home}, so this board was not written from the command line. `
      + `Handing the folds to that window failed (${res.status}${body.error ? `: ${body.error}` : ''}). `
      + 'Assets were saved. Ask Em to capture the pages, or quit A6 and run the command again.',
    )
    error.code = 'CAPTURE_DELIVER_FAILED'
    throw error
  }
  return body
}

/**
 * Capture URLs into `assets/` and, when `board` is set, stage the fold shots.
 * An unknown board id is refused. The command does not create a board.
 * When A6 is already open on this vault, the folds go to that window.
 * Blocked, timed-out, and empty pages are reported and not placed.
 */
export async function captureToVault(vaultRoot, urls, {
  board = null,
  title = 'References',
  allowLoopback = false,
  ctx = {},
  capture = capturePages,
} = {}) {
  const root = resolve(vaultRoot)
  await initVault(root, ctx)
  await rebuildIndex(root, ctx)
  let match = null
  if (board) {
    const boards = await listVaultBoards(root, ctx)
    match = findVaultBoard(boards, board)
    if (!match) {
      const error = new Error(unknownBoardError(board, boards))
      error.code = 'UNKNOWN_BOARD'
      throw error
    }
  }
  let captured
  try {
    captured = await capture(urls, { allowLoopback, env: ctx.env })
  } catch (error) {
    error.report = error.message
    throw error
  }
  const { pages, folds } = await storeCapturedPages(root, captured)
  const items = referenceItems(pages)
  let tray = null
  if (match && items.length) {
    try {
      tray = await stageReferenceTray(root, {
        board: match,
        title: title || 'References',
        items,
        ctx,
      })
    } catch (error) {
      error.report = formatCaptureReport({ pages, tray: null })
      throw error
    }
  }
  return { vault: root, pages, folds, tray }
}

function trayImageIds(operations) {
  return operations
    .filter((op) => op.actionType === 'create' && op.params?.type === 'image')
    .map((op) => op.params?.config?.id)
    .filter(Boolean)
}

/** Hand the compiled tray to the A6 window that is open on this vault. */
async function deliverToWindow(running, { board, title, compiled, surfaceId }) {
  const placed = await handToOpenWindow(running, {
    surfaceId,
    title: title || 'References',
    operations: compiled.operations,
  })
  const imageIds = trayImageIds(compiled.operations)
  return {
    boardId: boardId(board),
    kind: board.kind,
    href: productHref(board.kind, board.id),
    surfaceId,
    delivered: true,
    wroteFile: false,
    jobId: placed.jobId || null,
    frameId: compiled.operations.find((op) => op.params?.type === 'frame')?.params?.config?.id || null,
    imageIds,
    note: `A6 is open at ${running.home}. The folds were handed to that window on ${productHref(board.kind, board.id)}. Open that board if you are looking at another one.`,
  }
}

/**
 * No window open on this vault: the closed-board writer applies the tray to
 * the board file with the board engine, the same code the window runs. Then
 * point the view at the tray.
 */
async function writeTrayToFile(vaultRoot, { board, loaded, compiled, surfaceId, ctx }) {
  const written = await applyBatchToClosedBoard(vaultRoot, {
    kind: board.kind,
    id: board.id,
    batch: { goal: 'Reference tray', operations: compiled.operations },
    loaded,
  }, ctx)
  const { shapes } = written
  const made = written.answer.createdIds.map((id) => shapes[id]).filter(Boolean)
  if (!made.length) {
    throw new Error(`The tray could not be placed on ${boardId(board)}: ${written.answer.errors.join(' ') || 'the board took none of it'}`)
  }
  const frame = made.findLast((shape) => shape.type === 'frame') || null
  if (frame) {
    await saveCanvasView(vaultRoot, board.kind, board.id, {
      camera: cameraForFrame(frame),
    }, ctx)
  }
  const images = Object.values(shapes).filter((shape) => shape.meta?.page?.url)
  return {
    boardId: boardId(board),
    kind: board.kind,
    href: productHref(board.kind, board.id),
    surfaceId,
    delivered: false,
    wroteFile: true,
    rev: written.rev,
    frameId: frame?.id || null,
    imageIds: images.map((shape) => shape.id),
  }
}

/** Place fold shots with the existing stageArtifacts tray. `board` is a listVaultBoards row. */
export async function stageReferenceTray(vaultRoot, { board, title, items, ctx = {} }) {
  const loaded = await loadCanvas(vaultRoot, board.kind, board.id, ctx)
  if (!loaded) throw new Error(`No board ${boardId(board)}.`)
  const compiled = compileReferenceTray({
    storeState: {
      shapes: loaded.document.shapes || {},
      currentPageId: loaded.document.currentPageId,
    },
    title,
    items,
  })
  if (!compiled.ok) throw new Error(compiled.errors.join(' '))
  const surfaceId = productCanvasId(board.kind, board.id)
  const running = await listeningA6(vaultRoot, ctx)
  if (running) return deliverToWindow(running, { board, title, compiled, surfaceId })
  return writeTrayToFile(vaultRoot, { board, loaded, compiled, surfaceId, ctx })
}

/** Put the tray's top-left inside a 1280×800 window, zooming out only if it must. */
export function cameraForFrame(frame, viewport = { w: 1280, h: 800 }) {
  const padX = 36
  const padY = 64
  const z = Math.min(
    1,
    (viewport.w - padX * 2) / Math.max(frame.w, 1),
    (viewport.h - padY * 2) / Math.max(frame.h, 1),
  )
  return {
    x: Math.round(padX / z - frame.x),
    y: Math.round(padY / z - frame.y),
    z: Math.round(z * 1000) / 1000,
  }
}

export function formatCaptureReport(result) {
  const lines = []
  for (const page of result.pages) {
    const why = page.reason ? `  ${page.reason}` : ''
    lines.push(`${page.status.padEnd(9)} ${page.url}${why}`)
    if (page.assets?.fold) lines.push(`          fold ${page.assets.fold}`)
    if (page.facts?.title) lines.push(`          ${page.facts.title}`)
  }
  if (result.tray?.note) lines.push(result.tray.note)
  if (result.tray) {
    const where = result.tray.delivered ? 'handed to the open window' : 'written on'
    lines.push(`Tray ${where} ${result.tray.href} (${result.tray.imageIds.length} reference${result.tray.imageIds.length === 1 ? '' : 's'})`)
  } else if (result.pages.some((page) => page.status === 'captured')) {
    lines.push('Assets saved. Pass --board <id> to place the folds in a staging tray. The id is the file name under canvases/projects/.')
  }
  return lines.join('\n')
}
