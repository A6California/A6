// One-way canvas sync from the vault to hosted A6 Beta.
//
// This file only plans: which boards would go up, which are unchanged, and
// which changed on both sides since the last push. It never writes to Beta.
// The vault stays the source of truth; Beta is never read back into it.

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteJson } from '../lib/atomic-write.js'
import { canvasFile, vaultAppData } from '../lib/paths.js'
import { listVaultBoards } from '../storage/store.js'

const ASSET_RE = /a6-asset:\/\/([a-f0-9]{64})/g

export const SYNC_STATE_FILE = 'cloud-sync.json'

export function syncStatePath(vaultRoot, env = process.env, platform = process.platform) {
  return join(vaultAppData(vaultRoot, env, platform), SYNC_STATE_FILE)
}

// What was last pushed, per Beta board id: the local file hash and the
// Beta updatedAt that push produced. App-data, not the vault: it describes
// this machine's pushes, and losing it only means the next run re-checks.
export async function readSyncState(vaultRoot, env = process.env, platform = process.platform) {
  const file = syncStatePath(vaultRoot, env, platform)
  if (!existsSync(file)) return emptyState()
  try {
    return normalizeState(JSON.parse(await readFile(file, 'utf8')))
  } catch {
    return emptyState()
  }
}

function emptyState() {
  return { boards: {}, assets: {}, settings: { nightly: true }, lastRun: null }
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeState(raw) {
  const state = emptyState()
  if (!isObject(raw)) return state
  if (isObject(raw.boards)) state.boards = raw.boards
  if (isObject(raw.assets)) state.assets = raw.assets
  if (isObject(raw.settings)) state.settings = { ...state.settings, ...raw.settings }
  if (isObject(raw.lastRun)) state.lastRun = raw.lastRun
  return state
}

export async function writeSyncState(vaultRoot, state, env = process.env, platform = process.platform) {
  await atomicWriteJson(syncStatePath(vaultRoot, env, platform), normalizeState(state), { keepBak: false })
}

export async function readLocalBoards(vaultRoot, ctx = {}) {
  const boards = await listVaultBoards(vaultRoot, ctx)
  const out = []
  for (const board of boards) {
    if (board.archived) continue
    const file = canvasFile(vaultRoot, board.kind, board.id)
    if (!existsSync(file)) continue
    const text = await readFile(file, 'utf8')
    const assets = new Set()
    for (const match of text.matchAll(ASSET_RE)) assets.add(match[1])
    out.push({
      cloudId: board.canvasId,
      kind: board.kind,
      localId: board.id,
      title: board.title,
      hash: createHash('sha256').update(text).digest('hex'),
      bytes: Buffer.byteLength(text),
      assets: [...assets],
    })
  }
  return out
}

// A conflict never overwrites Beta. The Mac version goes up next to it as a
// project board, so a daily id on Beta is never reused for something else.
export function sideCopyId(cloudId) {
  return `project-from-mac-${cloudId}`
}

/**
 * @param {{ local: Array, remote: Array<{ canvasId: string, updatedAt?: string }>, state?: { boards: object } }} input
 * @returns {{ push: Array, conflict: Array, unchanged: Array }}
 */
export function planCloudSync({ local, remote, state = { boards: {} } }) {
  const remoteById = new Map((remote || []).map((row) => [row.canvasId, row]))
  const plan = { push: [], conflict: [], unchanged: [] }
  for (const board of local) {
    const last = state.boards?.[board.cloudId]
    const cloud = remoteById.get(board.cloudId)
    if (last && last.localHash === board.hash) {
      plan.unchanged.push({ ...board, reason: 'not changed on this Mac since the last push' })
      continue
    }
    if (!cloud) {
      plan.push.push({ ...board, reason: last ? 'gone from Beta; push again' : 'new on Beta' })
      continue
    }
    if (last && last.cloudUpdatedAt && cloud.updatedAt === last.cloudUpdatedAt) {
      plan.push.push({ ...board, baseUpdatedAt: cloud.updatedAt, reason: 'changed on this Mac' })
      continue
    }
    plan.conflict.push({
      ...board,
      cloudUpdatedAt: cloud.updatedAt || null,
      sideCopyId: sideCopyId(board.cloudId),
      reason: last ? 'changed on this Mac and on Beta' : 'already on Beta, never pushed from this Mac',
    })
  }
  return plan
}

// Beta's hosted MCP endpoint answers JSON or a one-event SSE stream.
export function parseMcpResponse(text) {
  const trimmed = String(text || '').trim()
  if (trimmed.startsWith('{')) return JSON.parse(trimmed)
  const data = trimmed
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .join('')
  if (!data) throw new Error('Beta answered with no data')
  return JSON.parse(data)
}

// Read-only: lists the signed-in user's Beta boards through the existing
// a6_list_boards MCP tool.
export async function fetchBetaBoards({ url, token, fetchImpl = globalThis.fetch }) {
  if (!url || !token) throw new Error('Set A6_BETA_MCP_URL and A6_BETA_TOKEN, or pass --remote <file>')
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'a6_list_boards', arguments: {} },
    }),
  })
  if (!res.ok) throw new Error(`Beta said ${res.status} when listing boards`)
  const reply = parseMcpResponse(await res.text())
  if (reply.error) throw new Error(`Beta MCP error: ${reply.error.message || 'unknown'}`)
  const content = reply.result?.content?.find((item) => item.type === 'text')
  if (!content) throw new Error('Beta returned no board list')
  return boardsFromListing(JSON.parse(content.text))
}

export function boardsFromListing(listing) {
  const rows = Array.isArray(listing) ? listing : listing?.canvases
  if (!Array.isArray(rows)) throw new Error('Board list has no canvases array')
  return rows.filter((row) => row && typeof row.canvasId === 'string')
}

export function formatPlan(plan) {
  const lines = []
  const assets = new Set([...plan.push, ...plan.conflict].flatMap((b) => b.assets))
  lines.push(`Would push ${plan.push.length} board(s), ${plan.conflict.length} conflict(s) as side copies, ${plan.unchanged.length} unchanged.`)
  if (assets.size) lines.push(`Would upload up to ${assets.size} image(s) the boards use.`)
  for (const b of plan.push) lines.push(`  push      ${b.cloudId}  "${b.title}"  (${b.reason})`)
  for (const b of plan.conflict) lines.push(`  conflict  ${b.cloudId}  "${b.title}"  -> ${b.sideCopyId}  (${b.reason})`)
  lines.push('Dry run: nothing was sent to Beta.')
  return lines.join('\n')
}
