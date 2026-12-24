import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { appDataPaths } from '../lib/paths.js'

const SCHEMA_VERSION = 2

export function openIndex(vaultRoot, env, platform) {
  const paths = appDataPaths(vaultRoot, env, platform)
  mkdirSync(dirname(paths.sqlite), { recursive: true })
  const db = new Database(paths.sqlite)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  migrate(db)
  return db
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS canvases (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      title TEXT,
      snapshot_relpath TEXT NOT NULL,
      rev INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS assets (
      hash TEXT PRIMARY KEY,
      mime TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      relpath TEXT NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(content, source, tokenize='porter');
  `)
  const row = db.prepare('SELECT version FROM schema_version LIMIT 1').get()
  if (!row) {
    db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(SCHEMA_VERSION)
  } else if (row.version < SCHEMA_VERSION) {
    db.prepare('UPDATE schema_version SET version = ?').run(SCHEMA_VERSION)
  }
  ensureColumn(db, 'canvases', 'starred', 'INTEGER NOT NULL DEFAULT 0')
  ensureColumn(db, 'canvases', 'archived', 'INTEGER NOT NULL DEFAULT 0')
  ensureColumn(db, 'canvases', 'created_at', 'INTEGER')
}

function ensureColumn(db, table, column, spec) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all()
  if (cols.some((col) => col.name === column)) return
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${spec}`)
}

export function upsertCanvas(db, { id, kind, title, snapshotRelpath, rev, updatedAt, starred, archived, createdAt }) {
  db.prepare(`
    INSERT INTO canvases (id, kind, title, snapshot_relpath, rev, updated_at, starred, archived, created_at)
    VALUES (@id, @kind, @title, @snapshotRelpath, @rev, @updatedAt, @starred, @archived, @createdAt)
    ON CONFLICT(id) DO UPDATE SET
      kind = excluded.kind,
      title = excluded.title,
      snapshot_relpath = excluded.snapshot_relpath,
      rev = excluded.rev,
      updated_at = excluded.updated_at,
      starred = excluded.starred,
      archived = excluded.archived,
      created_at = COALESCE(canvases.created_at, excluded.created_at)
  `).run({
    id,
    kind,
    title: title ?? null,
    snapshotRelpath,
    rev,
    updatedAt,
    starred: starred ? 1 : 0,
    archived: archived ? 1 : 0,
    createdAt: Number.isFinite(createdAt) ? createdAt : null,
  })
}

export function getCanvas(db, id) {
  return db.prepare('SELECT * FROM canvases WHERE id = ?').get(id) ?? null
}

export function listCanvases(db) {
  return db.prepare('SELECT * FROM canvases ORDER BY id').all()
}

export function upsertAsset(db, { hash, mime, bytes, relpath }) {
  db.prepare(`
    INSERT INTO assets (hash, mime, bytes, relpath)
    VALUES (@hash, @mime, @bytes, @relpath)
    ON CONFLICT(hash) DO UPDATE SET
      mime = excluded.mime,
      bytes = excluded.bytes,
      relpath = excluded.relpath
  `).run({ hash, mime, bytes, relpath })
}

export function listAssets(db) {
  return db.prepare('SELECT * FROM assets ORDER BY hash').all()
}

export function replaceMemoryFts(db, rows) {
  db.exec('DELETE FROM memory_fts')
  const insert = db.prepare('INSERT INTO memory_fts (content, source) VALUES (?, ?)')
  const tx = db.transaction((items) => {
    for (const item of items) insert.run(item.content, item.source)
  })
  tx(rows)
}

export function searchMemoryFts(db, query) {
  const safe = `"${String(query).replace(/"/g, '""')}"`
  return db.prepare('SELECT content, source FROM memory_fts WHERE memory_fts MATCH ?').all(safe)
}

export async function withDb(vaultRoot, ctx, fn) {
  const owned = !ctx?.db
  const db = ctx?.db ?? openIndex(vaultRoot, ctx?.env, ctx?.platform)
  try {
    return await fn(db)
  } finally {
    if (owned) db.close()
  }
}

export function wipeIndexTables(db) {
  db.exec('DELETE FROM canvases; DELETE FROM assets; DELETE FROM memory_fts;')
}

/**
 * Swap the whole index for these rows, in one transaction.
 *
 * One transaction because every write outside one is its own disk commit: a
 * rebuild over a few thousand images is a few thousand commits. And all or
 * nothing, so a rebuild that fails leaves the previous index in place rather
 * than an emptied one.
 */
export function replaceIndexRows(db, { canvases, assets }) {
  db.transaction(() => {
    wipeIndexTables(db)
    for (const row of canvases) upsertCanvas(db, row)
    for (const row of assets) upsertAsset(db, row)
  })()
}
