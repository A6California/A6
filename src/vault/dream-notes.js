import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteFile } from '../lib/atomic-write.js'
import { vaultPaths } from '../lib/paths.js'

/**
 * Daily and weekly "dream" notes: plain markdown in the vault.
 *
 *   memory/days/YYYY-MM-DD.md
 *   memory/weeks/YYYY-Www.md
 *
 * Each note starts with a small front-matter block. `hash` is the hash of the
 * body A6 wrote; if the body no longer matches, the person edited the note.
 * Em always reads the file as it is now, and A6 never overwrites an edited
 * note.
 */

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const WEEK_RE = /^\d{4}-W\d{2}$/

export function dreamNotePaths(vaultRoot) {
  const memory = vaultPaths(vaultRoot).memory
  return { days: join(memory, 'days'), weeks: join(memory, 'weeks') }
}

export function noteKind(key) {
  if (DAY_RE.test(String(key))) return 'day'
  if (WEEK_RE.test(String(key))) return 'week'
  return null
}

export function dreamNoteFile(vaultRoot, key) {
  const kind = noteKind(key)
  if (!kind) throw new Error(`Not a day or week: ${key}`)
  const dirs = dreamNotePaths(vaultRoot)
  return join(kind === 'day' ? dirs.days : dirs.weeks, `${key}.md`)
}

export function dreamNoteRelpath(key) {
  return `memory/${noteKind(key) === 'day' ? 'days' : 'weeks'}/${key}.md`
}

export function bodyHash(body) {
  return createHash('sha256').update(String(body).replace(/\r\n/g, '\n').trim()).digest('hex').slice(0, 16)
}

/** Split `---` front-matter (flat `key: value` lines) from the body. */
export function parseNote(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n')
  const match = raw.match(/^---\n([\s\S]*?)\n---\n?/)
  if (!match) return { meta: {}, body: raw.trim() }
  const meta = {}
  for (const line of match[1].split('\n')) {
    const at = line.indexOf(':')
    if (at <= 0) continue
    const key = line.slice(0, at).trim()
    const value = line.slice(at + 1).trim()
    meta[key] = /^\d+$/.test(value) ? Number(value) : value
  }
  return { meta, body: raw.slice(match[0].length).trim() }
}

/** Front-matter + body. `meta.hash` is always recomputed from the body. */
export function formatNote(meta, body) {
  const cleanBody = String(body).replace(/\r\n/g, '\n').trim()
  const lines = Object.entries({ ...meta, hash: bodyHash(cleanBody) })
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key}: ${String(value).replace(/\n/g, ' ')}`)
  return `---\n${lines.join('\n')}\n---\n${cleanBody}\n`
}

/** `{ key, kind, meta, body, edited, text }` or null when there is no note. */
export async function readDreamNote(vaultRoot, key) {
  const file = dreamNoteFile(vaultRoot, key)
  if (!existsSync(file)) return null
  const text = await readFile(file, 'utf8')
  const { meta, body } = parseNote(text)
  // No hash at all: written by hand, so it is the person's note.
  const edited = !meta.hash || meta.hash !== bodyHash(body)
  return { key, kind: noteKind(key), meta, body, edited, text }
}

/**
 * Write a note unless one is already there. An existing note is never
 * replaced; with `replace: true` only an unedited one is (edited notes are
 * kept, and the caller journals `kept`).
 *
 * @returns {Promise<{ status: 'written' | 'exists' | 'kept-edited', chars: number }>}
 */
export async function writeDreamNote(vaultRoot, key, { meta = {}, body }, { replace = false } = {}) {
  const existing = await readDreamNote(vaultRoot, key)
  if (existing?.edited) return { status: 'kept-edited', chars: 0 }
  if (existing && !replace) return { status: 'exists', chars: 0 }
  const text = formatNote(meta, body)
  await atomicWriteFile(dreamNoteFile(vaultRoot, key), text, { keepBak: false })
  return { status: 'written', chars: text.length }
}

async function keysIn(dir, re) {
  let entries = []
  try { entries = await readdir(dir) } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  return entries
    .filter((name) => name.endsWith('.md') && re.test(name.slice(0, -3)))
    .map((name) => name.slice(0, -3))
    .sort()
}

/** Keys of the notes in the vault, oldest first. */
export async function listDreamNoteKeys(vaultRoot) {
  const dirs = dreamNotePaths(vaultRoot)
  return { days: await keysIn(dirs.days, DAY_RE), weeks: await keysIn(dirs.weeks, WEEK_RE) }
}

export async function removeDreamNote(vaultRoot, key) {
  if (!noteKind(key)) return 0
  const file = dreamNoteFile(vaultRoot, key)
  if (!existsSync(file)) return 0
  await rm(file, { force: true })
  return 1
}

/** `## Heading` → lines under it (bullets without the dash). Unknown text stays under ''. */
export function noteSections(body) {
  const sections = new Map()
  let current = ''
  for (const rawLine of String(body || '').split('\n')) {
    const line = rawLine.trim()
    const heading = line.match(/^##+\s+(.*)$/)
    if (heading) {
      current = heading[1].trim().toLowerCase()
      if (!sections.has(current)) sections.set(current, [])
      continue
    }
    if (!line || /^#\s/.test(line)) continue
    const item = line.replace(/^[-*•]\s+/, '').trim()
    if (!item) continue
    if (!sections.has(current)) sections.set(current, [])
    sections.get(current).push(item)
  }
  return sections
}
