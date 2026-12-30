import { existsSync } from 'node:fs'
import { readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { appDataPaths, vaultPaths } from '../lib/paths.js'
import { readSyncFolderWarning } from '../lib/sync-folder.js'
import { collectAssetHashesFromSnapshot, isAssetHash, listAssetFiles, removeAssetFile } from '../vault/assets.js'
import { migrateDocument } from '../vault/documents.js'
import { listAssets, listCanvases, withDb } from '../index/db.js'
import { rebuildIndex, reindexMemory } from '../storage/store.js'
import { isTurnRow, readTurnJournal, turnJournalPath } from '../runtime/turn-journal.js'
import { dictationModelsDir, modelsReady } from '../runtime/dictation/models.js'

const TEXT_FILE_RE = /\.(json|jsonl|md|toml|txt)$/i
const ASSET_REF_RE = /a6-asset:\/\/([a-f0-9]{64})|\/a6-asset\/([a-f0-9]{64})/g
const SCAN_MAX_BYTES = 64 * 1024 * 1024
const SKIPPED_TOP_FOLDERS = new Set(['assets', '.git', 'node_modules'])

/**
 * Every picture any file in the vault names, read from the files themselves.
 * `--gc` deletes, so it does not trust the index (a board that just arrived
 * by Dropbox or git is not in it yet) and it looks past boards: the profile
 * picture, style cards, notes and chats name pictures too.
 */
async function assetsNamedInVault(dir, found = new Set(), depth = 0) {
  if (depth > 8) return found
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!(depth === 0 && SKIPPED_TOP_FOLDERS.has(entry.name))) await assetsNamedInVault(full, found, depth + 1)
    } else if (entry.isFile() && TEXT_FILE_RE.test(entry.name)) {
      await addAssetsNamedIn(full, found)
    }
  }
  return found
}

async function addAssetsNamedIn(file, found) {
  const info = await stat(file).catch(() => null)
  if (!info || info.size > SCAN_MAX_BYTES) return
  const text = await readFile(file, 'utf8').catch(() => '')
  for (const match of text.matchAll(ASSET_REF_RE)) found.add(match[1] || match[2])
}

/** A file `--gc` may delete: named by a picture's hash, as A6 names what it stores. Anything else in the folder is yours. */
function isStoredAssetName(name) {
  const [hash, ...rest] = name.split('.')
  return isAssetHash(hash) && rest.length <= 1
}

/** Remove stored pictures nothing names. Returns the names removed. */
async function collectGarbage(vaultRoot, orphans, report) {
  if (report.errors.length) {
    report.warnings.push('gc skipped: a board could not be read, so its pictures cannot be told from unused ones. Fix the errors above first.')
    return []
  }
  const named = await assetsNamedInVault(vaultPaths(vaultRoot).root)
  const removed = []
  for (const name of orphans) {
    if (!isStoredAssetName(name) || named.has(name.split('.')[0])) continue
    await removeAssetFile(vaultRoot, name)
    removed.push(name)
  }
  return removed
}

export async function doctor(vaultRoot, flags = {}, ctx = {}) {
  const report = {
    vault: vaultPaths(vaultRoot).root,
    appData: appDataPaths(vaultRoot, ctx.env, ctx.platform).root,
    warnings: [],
    errors: [],
    rebuilt: false,
    reindexed: false,
    gcRemoved: [],
  }

  const env = ctx.env || process.env
  const modelsDir = dictationModelsDir(env, ctx.platform)
  report.dictation = env.A6_DICTATION === '0'
    ? { enabled: false }
    : { enabled: true, model: modelsReady(modelsDir) ? 'ready' : 'not downloaded', dir: modelsDir }

  const sync = await readSyncFolderWarning(vaultRoot, ctx)
  if (sync) report.warnings.push(sync)

  const sqlite = appDataPaths(vaultRoot, ctx.env, ctx.platform).sqlite
  if (flags.rebuild || !existsSync(sqlite)) {
    const rebuilt = await rebuildIndex(vaultRoot, ctx)
    report.rebuilt = true
    report.reindexed = true
    report.errors.push(...(rebuilt.errors || []))
  } else if (flags.reindex) {
    await reindexMemory(vaultRoot, ctx)
    report.reindexed = true
  }

  return withDb(vaultRoot, ctx, async (db) => {
    const canvases = listCanvases(db)
    const referenced = new Set()
    for (const row of canvases) {
      const file = join(vaultPaths(vaultRoot).root, row.snapshot_relpath)
      if (!existsSync(file)) {
        report.errors.push(`Missing canvas file ${row.snapshot_relpath}`)
        continue
      }
      try {
        const raw = JSON.parse(await readFile(file, 'utf8'))
        const { document } = migrateDocument(raw)
        for (const hash of collectAssetHashesFromSnapshot(document)) referenced.add(hash)
      } catch {
        report.errors.push(`Unreadable canvas ${row.snapshot_relpath}`)
      }
    }

    const files = await listAssetFiles(vaultRoot)
    const orphans = files.filter((name) => !referenced.has(name.split('.')[0]))
    if (orphans.length) report.warnings.push(`Unused assets: ${orphans.join(', ')}`)
    if (flags.gc) report.gcRemoved.push(...await collectGarbage(vaultRoot, orphans, report))

    for (const asset of listAssets(db)) {
      if (!files.some((name) => name.startsWith(`${asset.hash}.`))) {
        report.warnings.push(`Index lists asset ${asset.hash} with no file (placeholder on load)`)
      }
    }

    report.canvases = canvases.length
    report.assets = files.length
    const turns = await readTurnJournal(vaultRoot, ctx)
    report.museTurns = turns.filter(isTurnRow).length
    report.museTurnsPath = turnJournalPath(vaultRoot, ctx)
    return report
  })
}

export async function deleteAppDataSqlite(vaultRoot, ctx = {}) {
  const paths = appDataPaths(vaultRoot, ctx.env, ctx.platform)
  await rm(paths.sqlite, { force: true })
  await rm(`${paths.sqlite}-wal`, { force: true })
  await rm(`${paths.sqlite}-shm`, { force: true })
}
