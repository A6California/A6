import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteFile } from '../lib/atomic-write.js'
import { vaultPaths } from '../lib/paths.js'
import { bodyHash, formatNote, parseNote } from './dream-notes.js'

/**
 * Agent-facing dreaming artifacts in the vault:
 *
 * - `memory/em-playbook.md` — Em's compact working-style & craft playbook for
 *   this user. Hash-protected like dream notes: if the person edited it by
 *   hand, dreaming never overwrites it. Every automatic update keeps the prior
 *   copy in `memory/.em-playbook.prev.md` for 1-step revert.
 * - `memory/workspace-index.md` — compiled navigation map of active boards,
 *   key topics, and open threads, mounted in `canvas_bash` at
 *   `/canvases/memory/index.md` with a compact TOC in Em's live prompt.
 */

export function playbookFile(vaultRoot) {
  return join(vaultPaths(vaultRoot).memory, 'em-playbook.md')
}

export function playbookBackupFile(vaultRoot) {
  return join(vaultPaths(vaultRoot).memory, '.em-playbook.prev.md')
}

export function workspaceIndexFile(vaultRoot) {
  return join(vaultPaths(vaultRoot).memory, 'workspace-index.md')
}

export async function readPlaybook(vaultRoot) {
  const file = playbookFile(vaultRoot)
  if (!existsSync(file)) return null
  const text = await readFile(file, 'utf8')
  const { meta, body } = parseNote(text)
  const edited = !meta.hash || meta.hash !== bodyHash(body)
  return { meta, body, edited, text }
}

/**
 * Write `memory/em-playbook.md` unless hand-edited (`edited === true`).
 * Keeps a 1-step backup of the prior file so `a6 dream playbook --revert` can
 * restore it cleanly.
 */
export async function writePlaybook(vaultRoot, { meta = {}, body }, { force = false } = {}) {
  const existing = await readPlaybook(vaultRoot)
  if (existing?.edited && !force) return { status: 'kept-edited', chars: 0 }
  const nextText = formatNote({ a6: 'em-playbook', ...meta }, body)
  if (existing && existing.text === nextText) return { status: 'unchanged', chars: nextText.length }
  if (existing) {
    await atomicWriteFile(playbookBackupFile(vaultRoot), existing.text, { keepBak: false })
  }
  await atomicWriteFile(playbookFile(vaultRoot), nextText, { keepBak: false })
  return { status: 'written', chars: nextText.length }
}

export async function revertPlaybook(vaultRoot) {
  const backup = playbookBackupFile(vaultRoot)
  if (!existsSync(backup)) return { status: 'no-backup' }
  const prevText = await readFile(backup, 'utf8')
  await atomicWriteFile(playbookFile(vaultRoot), prevText, { keepBak: false })
  await rm(backup, { force: true })
  return { status: 'reverted', chars: prevText.length }
}

export async function readWorkspaceIndex(vaultRoot) {
  const file = workspaceIndexFile(vaultRoot)
  if (!existsSync(file)) return null
  const text = await readFile(file, 'utf8')
  const { meta, body } = parseNote(text)
  return { meta, body, text }
}

export async function writeWorkspaceIndex(vaultRoot, { meta = {}, body }) {
  const nextText = formatNote({ a6: 'workspace-index', ...meta }, body)
  const existing = await readWorkspaceIndex(vaultRoot)
  if (existing && existing.text === nextText) return { status: 'unchanged', chars: nextText.length }
  await atomicWriteFile(workspaceIndexFile(vaultRoot), nextText, { keepBak: false })
  return { status: 'written', chars: nextText.length }
}

function parseProjectEntries(body) {
  const entries = []
  let inProjects = false
  for (const raw of String(body || '').split('\n')) {
    const line = raw.trim()
    if (/^##\s+Project boards/i.test(line)) { inProjects = true; continue }
    if (/^##\s+/.test(line)) { inProjects = false; continue }
    if (!inProjects || !line.startsWith('- ')) continue
    const match = line.match(/^\-\s+\*\*([^*]+)\*\*\s+\(`\/canvases\/([^`]+)\.md`/)
    if (match) entries.push({ title: match[1].trim(), id: match[2].trim() })
  }
  return entries
}

/**
 * Compact Table of Contents from `memory/workspace-index.md` for Em's live
 * memory block: active project names + pointer to `/canvases/memory/index.md`.
 */
export function workspaceIndexToc(body, maxChars = 320) {
  const projects = parseProjectEntries(body)
  const pointer = 'Full workspace map (boards, topics, open threads): /canvases/memory/index.md via canvas_bash.'
  if (!projects.length) return pointer.slice(0, maxChars)
  const prefix = 'Active projects: '
  const picked = []
  let used = prefix.length + pointer.length + 1
  for (const p of projects) {
    const item = `${p.title} (${p.id})`
    const sep = picked.length ? ', ' : ''
    if (used + sep.length + item.length > maxChars) break
    picked.push(item)
    used += sep.length + item.length
  }
  if (!picked.length) return pointer.slice(0, maxChars)
  const more = projects.length > picked.length ? ` (+${projects.length - picked.length} more)` : ''
  const listLine = `${prefix}${picked.join(', ')}${used + more.length <= maxChars ? more : ''}`
  return `${listLine}\n${pointer}`
}
