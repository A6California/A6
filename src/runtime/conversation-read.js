/**
 * Conversations saved on each board: the vault keeps every board's chat at
 * threads/<surfaceId>.jsonl. canvas_bash and the elsewhere note read them here.
 * Em reads them with canvas_bash; the read_conversation tool that lived here
 * retired with classic Em.
 */
import { open, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { vaultPaths } from '../lib/paths.js'

const MAX_FILE_BYTES = 2 * 1024 * 1024

/** Local calendar date, matching the client's todayDateKey (same machine). */
export function localDateKey(date = new Date()) {
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${m}-${d}`
}

function messageText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join(' ')
  }
  return ''
}

export async function threadFiles(vaultRoot) {
  const dir = vaultPaths(vaultRoot).threads
  let entries = []
  try { entries = await readdir(dir, { withFileTypes: true }) } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const files = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
    const file = join(dir, entry.name)
    try {
      const info = await stat(file)
      files.push({ surfaceId: entry.name.slice(0, -6), file, size: info.size, mtimeMs: info.mtimeMs })
    } catch { /* vanished between readdir and stat */ }
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs)
}

/** Reads at most MAX_FILE_BYTES from the end of the file; skips malformed lines. */
export async function readMessages(file, size) {
  const length = Math.min(size, MAX_FILE_BYTES)
  const handle = await open(file, 'r')
  let text
  try {
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, size - length)
    text = buffer.toString('utf8')
  } finally {
    await handle.close()
  }
  const lines = text.split(/\r?\n/)
  if (length < size) lines.shift()
  const messages = []
  for (const line of lines) {
    if (!line.trim()) continue
    let row
    try { row = JSON.parse(line) } catch { continue }
    if (row?.role !== 'user' && row?.role !== 'assistant') continue
    const content = messageText(row.content)
    if (!content.trim()) continue
    const at = row.timestamp || row.createdAt || row.ts || null
    messages.push({ role: row.role, content, ...(at ? { at: String(at) } : {}) })
  }
  return { messages, truncated: length < size }
}
