import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { atomicWriteFile, atomicWriteJson } from '../lib/atomic-write.js'
import { vaultPaths } from '../lib/paths.js'

export const MEMORY_KINDS = ['facts', 'episodes', 'summaries', 'skills', 'identity']

function fileFor(paths, kind) {
  if (kind === 'facts') return paths.facts
  if (kind === 'episodes') return paths.episodes
  if (kind === 'summaries') return paths.summaries
  if (kind === 'skills') return paths.skills
  if (kind === 'identity') return paths.identity
  throw new Error(`Unknown memory kind: ${kind}`)
}

export async function readJsonl(filePath) {
  if (!existsSync(filePath)) return []
  const text = await readFile(filePath, 'utf8')
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line, index) => {
      try {
        return [{ ...JSON.parse(line), _line: index }]
      } catch {
        return []
      }
    })
}

export async function writeJsonl(filePath, rows) {
  const body = rows
    .map((row) => {
      const copy = { ...row }
      delete copy._line
      return JSON.stringify(copy)
    })
    .join('\n')
  await atomicWriteFile(filePath, body ? `${body}\n` : '')
}

export async function listMemory(vaultRoot, kind) {
  const paths = vaultPaths(vaultRoot)
  if (kind === 'identity') {
    if (!existsSync(paths.identity)) return []
    const identity = JSON.parse(await readFile(paths.identity, 'utf8'))
    return [{ kind: 'identity', id: 'identity', ...identity }]
  }
  if (kind) {
    const rows = await readJsonl(fileFor(paths, kind))
    return rows.map((row) => ({ kind, id: row.id, ...row }))
  }
  const all = []
  for (const k of MEMORY_KINDS) {
    all.push(...await listMemory(vaultRoot, k))
  }
  return all
}

export async function appendMemory(vaultRoot, kind, record) {
  if (kind === 'identity') {
    await atomicWriteJson(vaultPaths(vaultRoot).identity, record)
    return record
  }
  const file = fileFor(vaultPaths(vaultRoot), kind)
  const rows = await readJsonl(file)
  // A row needs an id to be removed later (`a6 memory rm`, Settings → Em).
  const id = record.id ?? `${kind}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const row = { createdAt: new Date().toISOString(), ...record, id }
  rows.push(row)
  await writeJsonl(file, rows)
  return row
}

export async function removeMemory(vaultRoot, id) {
  if (id === 'identity') {
    await atomicWriteJson(vaultPaths(vaultRoot).identity, {})
    return 1
  }
  let removed = 0
  const paths = vaultPaths(vaultRoot)
  for (const kind of ['facts', 'episodes', 'summaries', 'skills']) {
    const file = fileFor(paths, kind)
    const rows = await readJsonl(file)
    const next = rows.filter((row) => row.id !== id)
    if (next.length !== rows.length) {
      removed += rows.length - next.length
      await writeJsonl(file, next)
    }
  }
  return removed
}

export async function exportMemory(vaultRoot) {
  const out = {}
  for (const kind of MEMORY_KINDS) {
    out[kind] = await listMemory(vaultRoot, kind)
  }
  return out
}

export function memorySearchText(record) {
  const parts = [record.id, record.kind, record.text, record.body, record.title, record.summary]
  if (record.content) parts.push(typeof record.content === 'string' ? record.content : JSON.stringify(record.content))
  return parts.filter(Boolean).join(' ')
}
