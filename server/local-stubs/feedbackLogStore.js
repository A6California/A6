/**
 * Local feedback log: one JSON line per rating or reaction, in OS app-data
 * (`feedback.jsonl`, next to the turn journal). It never leaves the machine.
 * Hosted A6 keeps its own store in KV; this file replaces that stub here.
 */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, open, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export const MAX_FEEDBACK_LINES = 5000

async function appendLine(filePath, record) {
  await mkdir(dirname(filePath), { recursive: true })
  const fh = await open(filePath, 'a')
  try {
    await fh.writeFile(`${JSON.stringify(record)}\n`, 'utf8')
    await fh.sync()
  } finally {
    await fh.close()
  }
}

/**
 * @param {object} payload  verdict, note, messageId, outputPreview, …
 * @param {{ userId?: string, path?: string, now?: () => Date }} options
 */
export async function appendFeedbackLog(payload, { userId, path, now } = {}) {
  if (!path) throw new Error('Feedback logging is unavailable here')
  const entry = {
    id: `fb-${randomUUID()}`,
    timestamp: (typeof now === 'function' ? now() : new Date()).toISOString(),
    ...(userId ? { userId } : {}),
    ...payload,
  }
  await appendLine(path, entry)
  return entry
}

export async function readFeedbackLogs({ path, limit = 200 } = {}) {
  if (!path || !existsSync(path)) return []
  const text = await readFile(path, 'utf8')
  const rows = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    try { rows.push(JSON.parse(line)) } catch { /* skip a torn line */ }
  }
  return rows.slice(-Math.min(Math.max(1, limit), MAX_FEEDBACK_LINES))
}
