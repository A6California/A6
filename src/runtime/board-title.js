import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { displayInboxTitle } from '../lib/home-board.js'
import { appDataPaths } from '../lib/paths.js'
import { getCanvas, withDb } from '../index/db.js'
import { productCanvasId } from '../storage/store.js'
import { boardFiles } from './workspace-search.js'

/**
 * A board's name as the sidebar shows it, so Em calls a board what the person
 * sees: the stored Home board is "Inbox" while it keeps its default title, and
 * a board with no title is "Untitled" (a daily board, its date).
 *
 * Test run 2026-11-21 (S7-1): Em named the open board "Idea", the name of its
 * one page, because the board's own title never reached her.
 */
export function boardDisplayTitle(kind, title, fallback = 'Untitled') {
  if (kind === 'home') return displayInboxTitle(title)
  return String(title || '').trim() || fallback
}

function parseSurfaceForIndex(surfaceId) {
  const id = String(surfaceId || '')
  if (id === 'home') return { kind: 'home', id: 'home', idKey: 'home', fallback: 'Untitled' }
  if (id.startsWith('daily-') && id.length > 6) {
    const day = id.slice(6)
    return { kind: 'daily', id: day, idKey: `daily:${day}`, fallback: day }
  }
  if (id.startsWith('project-') && id.length > 8) {
    const slug = id.slice(8)
    return { kind: 'project', id: slug, idKey: `project:${slug}`, fallback: 'Untitled' }
  }
  return null
}

async function readBoardTitleFromIndex(vaultRoot, parsed, ctx) {
  if (!parsed) return null
  if (!ctx?.db) {
    const sqlitePath = appDataPaths(vaultRoot, ctx?.env, ctx?.platform).sqlite
    if (!existsSync(sqlitePath)) return null
  }
  try {
    const row = await withDb(vaultRoot, ctx, (db) => getCanvas(db, parsed.idKey))
    if (!row) return null
    return boardDisplayTitle(parsed.kind, row.title, parsed.fallback)
  } catch {
    return null
  }
}

/** The open board's display title from SQLite or its vault file, or null when there is no such board yet. */
export async function readBoardTitle(vaultRoot, surfaceId, ctx = {}) {
  const fromIndex = await readBoardTitleFromIndex(vaultRoot, parseSurfaceForIndex(surfaceId), ctx)
  if (fromIndex !== null) return fromIndex
  const files = await boardFiles(vaultRoot).catch(() => [])
  const board = files.find((entry) => productCanvasId(entry.kind, entry.id) === surfaceId)
  if (!board) return surfaceId === 'home' ? boardDisplayTitle('home', '') : null
  const fallback = board.kind === 'daily' ? board.id : 'Untitled'
  try {
    const doc = JSON.parse(await readFile(board.file, 'utf8'))
    return boardDisplayTitle(board.kind, doc?.title, fallback)
  } catch {
    return boardDisplayTitle(board.kind, '', fallback)
  }
}
