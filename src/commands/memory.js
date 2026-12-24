import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { exportMemory, listMemory, removeMemory } from '../vault/memory.js'
import { listDreamNoteKeys, noteKind, readDreamNote, removeDreamNote, dreamNoteRelpath } from '../vault/dream-notes.js'
import { reindexMemory } from '../storage/store.js'
import { appDataPaths } from '../lib/paths.js'
import { createDreamer } from '../runtime/dreaming.js'
import { createVaultKv } from '../runtime/vault-kv.js'
import { searchMemoryFts, openIndex } from '../index/db.js'

/** Daily and weekly notes (memory/days, memory/weeks) as list rows. */
export const NOTE_KINDS = ['days', 'weeks']

async function noteRows(vaultRoot, kind) {
  const keys = await listDreamNoteKeys(vaultRoot)
  const rows = []
  for (const bucket of NOTE_KINDS) {
    if (kind && kind !== bucket) continue
    for (const key of keys[bucket]) {
      const note = await readDreamNote(vaultRoot, key).catch(() => null)
      if (!note) continue
      rows.push({
        kind: bucket,
        id: key,
        path: dreamNoteRelpath(key),
        ...(note.meta.chats != null ? { chats: note.meta.chats } : {}),
        ...(note.meta.days != null ? { days: note.meta.days } : {}),
        sources: note.meta.sources ?? null,
        generatedAt: note.meta.generated_at || null,
        edited: note.edited,
        chars: note.text.length,
      })
    }
  }
  return rows
}

export async function memoryLs(vaultRoot, kind, ctx = {}) {
  if (NOTE_KINDS.includes(kind)) return noteRows(vaultRoot, kind)
  const rows = await listMemory(vaultRoot, kind)
  return kind ? rows : [...rows, ...await noteRows(vaultRoot)]
}

/** The text of one daily (YYYY-MM-DD) or weekly (YYYY-Www) note, or null. */
export async function memoryShow(vaultRoot, key) {
  if (!noteKind(key)) return null
  const note = await readDreamNote(vaultRoot, key)
  return note ? note.text : null
}

export async function memoryRm(vaultRoot, id, ctx = {}) {
  if (noteKind(id)) return removeDreamNote(vaultRoot, id)
  const removed = await removeMemory(vaultRoot, id)
  await reindexMemory(vaultRoot, ctx)
  return removed
}

export async function memoryExport(vaultRoot) {
  const out = await exportMemory(vaultRoot)
  for (const bucket of NOTE_KINDS) {
    out[bucket] = []
    for (const row of await noteRows(vaultRoot, bucket)) {
      const note = await readDreamNote(vaultRoot, row.id)
      out[bucket].push({ ...row, text: note?.text || '' })
    }
  }
  return out
}

export function memorySearch(vaultRoot, query, ctx = {}) {
  const db = openIndex(vaultRoot, ctx.env, ctx.platform)
  return searchMemoryFts(db, query)
}

/**
 * `a6 memory draft 2026-W39`: re-dream a past week with the current prompts and
 * save the drafts next to app-data, never in the vault, so a new weekly note can
 * be compared with the one on disk. Returns the result and where it was saved.
 */
export async function memoryDraft(vaultRoot, week, ctx = {}) {
  const dreamer = createDreamer({
    vaultRoot,
    ctx,
    kv: createVaultKv(vaultRoot, ctx),
    fetchImpl: ctx.dreamFetch || fetch,
    ...(ctx.timeZone ? { timeZone: ctx.timeZone } : {}),
    log: { warn: () => {} },
  })
  const result = await dreamer.draftWeek(week)
  if (result.status === 'skipped') return { result, dir: null }
  const dir = join(appDataPaths(vaultRoot, ctx.env, ctx.platform).root, 'dream-drafts', week)
  await mkdir(dir, { recursive: true })
  for (const { day, status, body } of result.days) {
    if (status === 'drafted' && body) await writeFile(join(dir, `${day}.md`), `${body}\n`)
  }
  if (result.body) await writeFile(join(dir, `${week}.md`), `${result.body}\n`)
  return { result, dir }
}
