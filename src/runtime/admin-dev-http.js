/**
 * HTTP routes for local Admin Dev mode (`/api/admin-dev/*`).
 *
 * When Admin Dev is disabled (the default for all public installs):
 *   - `GET /api/admin-dev/status` returns `200 { enabled: false }` (no paths or flags)
 *   - every other route returns `403 { code: 'admin_dev_disabled' }`
 * No HTTP route may enable Admin Dev mode on disk.
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { appDataPaths } from '../lib/paths.js'
import { isValidAdminDevFlagName, readAdminDevConfig, setAdminDevFlags } from './admin-dev.js'
import { readJsonBody } from './request.js'

const TRACE_NAME_RE = /^[A-Za-z0-9._-]+\.json$/
const DEFAULT_TRACE_LIMIT = 30
const MAX_TRACE_LIMIT = 100
const MAX_TRACE_READ_BYTES = 8 * 1024 * 1024

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function sendDisabled(res) {
  send(res, 403, { error: 'Admin dev mode is not enabled on this machine.', code: 'admin_dev_disabled' })
}

function resolveTracesDir(vaultRoot, env = process.env, platform = process.platform) {
  const override = String(env.A6_TRACE_DIR || '').trim().replace(/^~(?=[/\\]|$)/, homedir())
  return override || appDataPaths(vaultRoot, env, platform).traces
}

function statusPayload(cfg, vaultRoot, ctx) {
  const env = ctx.env || process.env
  const paths = appDataPaths(vaultRoot, env, ctx.platform)
  return {
    enabled: true,
    source: cfg.source,
    configPath: cfg.configPath,
    vaultRoot,
    appDataDir: paths.root,
    tracesDir: resolveTracesDir(vaultRoot, env, ctx.platform),
    flags: cfg.flags,
  }
}

function clip(text, max = 140) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function clampLimit(raw) {
  const num = Number.parseInt(String(raw ?? ''), 10)
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_TRACE_LIMIT
  return Math.min(num, MAX_TRACE_LIMIT)
}

function extractRootMs(root) {
  const start = Date.parse(root?.start_time || '')
  const end = Date.parse(root?.end_time || '')
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null
  return end - start
}

function finiteOrNull(value) {
  return Number.isFinite(value) ? value : null
}

function voiceCallTextSummary(raw, turns) {
  const summaryTitle = raw.summary?.title || ''
  const firstUser = turns.find((t) => t?.role === 'user')?.text || ''
  return {
    title: clip(summaryTitle || firstUser || 'Voice call', 90),
    preview: clip(firstUser || summaryTitle || '', 160),
  }
}

function summarizeVoiceCallTrace(raw, meta) {
  const turns = Array.isArray(raw.turns) ? raw.turns : []
  const workItems = Array.isArray(raw.workEvents) ? raw.workEvents : (Array.isArray(raw.workOutputs) ? raw.workOutputs : [])
  const text = voiceCallTextSummary(raw, turns)
  return {
    ...meta,
    kind: 'voice-call',
    at: raw.endedAt || raw.at || raw.startedAt || meta.at,
    surfaceId: String(raw.surfaceId || ''),
    model: String(raw.model || ''),
    durationSec: finiteOrNull(raw.durationSec),
    estimatedCostUsd: finiteOrNull(raw.estimatedCostUsd),
    turnCount: turns.length,
    workCount: workItems.length,
    ok: true,
    ...text,
  }
}

function extractEmTurnToolInfo(runs) {
  const toolRuns = runs.slice(1).filter((r) => r?.run_type === 'tool')
  return {
    toolCount: toolRuns.length,
    tools: toolRuns.map((r) => r?.name).filter(Boolean).slice(0, 12),
  }
}

function extractEmTurnBoardMeta(root) {
  const md = root.extra?.metadata || {}
  return {
    surfaceId: String(root.inputs?.board || md.surfaceId || ''),
    model: String(md.model || ''),
    ms: Number.isFinite(md.ms) ? md.ms : extractRootMs(root),
  }
}

function extractEmTurnOutcome(root) {
  const errorText = root.error ? clip(root.error, 160) : ''
  return {
    ok: root.outputs?.ok !== false && !root.error,
    error: errorText,
    replyPreview: clip(root.outputs?.reply || '', 180),
  }
}

function summarizeEmTurnTrace(raw, meta) {
  const runs = Array.isArray(raw.runs) ? raw.runs : []
  const root = runs[0] || {}
  const inputMessage = root.inputs?.message || ''
  return {
    ...meta,
    kind: 'em-turn',
    at: root.start_time || meta.at,
    ...extractEmTurnBoardMeta(root),
    ...extractEmTurnOutcome(root),
    ...extractEmTurnToolInfo(runs),
    title: clip(inputMessage || 'Em turn', 90),
    preview: clip(inputMessage, 160),
  }
}

function isVoiceCallTrace(raw, name) {
  return raw?.kind === 'voice-call' || String(name || '').startsWith('voice-call-')
}

async function summarizeTraceFile(dir, entry) {
  const meta = {
    name: entry.name,
    kind: 'json',
    at: new Date(entry.mtimeMs).toISOString(),
    sizeBytes: entry.size,
  }
  if (entry.size > MAX_TRACE_READ_BYTES) {
    return { ...meta, ok: false, error: 'Trace exceeds read size limit.', title: entry.name, preview: '' }
  }
  try {
    const raw = JSON.parse(await readFile(join(dir, entry.name), 'utf8'))
    if (isVoiceCallTrace(raw, entry.name)) return summarizeVoiceCallTrace(raw, meta)
    if (Array.isArray(raw?.runs)) return summarizeEmTurnTrace(raw, meta)
    return { ...meta, ok: true, title: entry.name, preview: '' }
  } catch {
    return { ...meta, ok: false, error: 'Unreadable JSON trace.', title: entry.name, preview: '' }
  }
}

async function statTraceEntries(dir) {
  let names = []
  try {
    names = await readdir(dir)
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
  const jsonNames = names.filter((name) => TRACE_NAME_RE.test(name) && !name.includes('..'))
  const stats = await Promise.all(jsonNames.map(async (name) => {
    try {
      const info = await stat(join(dir, name))
      return info.isFile() ? { name, mtimeMs: info.mtimeMs, size: info.size } : null
    } catch {
      return null
    }
  }))
  return stats
    .filter(Boolean)
    .sort((a, b) => (b.mtimeMs - a.mtimeMs) || b.name.localeCompare(a.name))
}

async function listRecentTraces(dir, limit) {
  const entries = (await statTraceEntries(dir)).slice(0, limit)
  return Promise.all(entries.map((entry) => summarizeTraceFile(dir, entry)))
}

function isSafeTraceName(rawName) {
  return typeof rawName === 'string' && TRACE_NAME_RE.test(rawName) && !rawName.includes('..')
}

async function readTraceByName(dir, rawName) {
  if (!isSafeTraceName(rawName)) {
    return { status: 400, body: { error: 'Invalid trace filename.' } }
  }
  const base = resolve(dir)
  const full = resolve(dir, rawName)
  if (!full.startsWith(base + sep)) {
    return { status: 400, body: { error: 'Invalid trace filename.' } }
  }
  let text = ''
  try {
    const info = await stat(full)
    if (!info.isFile()) return { status: 404, body: { error: 'Trace not found.' } }
    if (info.size > MAX_TRACE_READ_BYTES) return { status: 413, body: { error: 'Trace exceeds read size limit.' } }
    text = await readFile(full, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { status: 404, body: { error: 'Trace not found.' } }
    throw error
  }
  try {
    return { status: 200, body: { name: rawName, trace: JSON.parse(text) } }
  } catch {
    return { status: 500, body: { error: 'Trace file is not valid JSON.' } }
  }
}

function validateFlagPatch(body) {
  const raw = body?.flags && typeof body.flags === 'object' && !Array.isArray(body.flags) ? body.flags : body
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'Expected a JSON object of boolean flags.' }
  }
  const patch = {}
  let count = 0
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue
    if (!isValidAdminDevFlagName(key) || typeof value !== 'boolean') {
      return { error: `Flag "${key}" must be a valid name with a boolean value.` }
    }
    patch[key] = value
    count += 1
  }
  if (!count) return { error: 'Provide at least one boolean flag to update.' }
  return { patch }
}

async function handleFlagsPost(req, res, vaultRoot, ctx) {
  const body = await readJsonBody(req)
  const parsed = validateFlagPatch(body)
  if (parsed.error) {
    send(res, 400, { error: parsed.error })
    return true
  }
  const next = await setAdminDevFlags(parsed.patch, ctx)
  send(res, 200, statusPayload(next, vaultRoot, ctx))
  return true
}

async function handleTraceDetailGet(res, tracesDir, encodedName) {
  let decoded = ''
  try {
    decoded = decodeURIComponent(encodedName)
  } catch {
    send(res, 400, { error: 'Invalid trace filename.' })
    return true
  }
  const result = await readTraceByName(tracesDir, decoded)
  send(res, result.status, result.body)
  return true
}

async function dispatchEnabledRoute(req, res, { pathname, rawPath, url }, vaultRoot, ctx) {
  if (rawPath.startsWith('/api/admin-dev/traces/') && rawPath.includes('..')) {
    send(res, 400, { error: 'Invalid trace filename.' })
    return true
  }
  if (req.method === 'POST' && pathname === '/api/admin-dev/flags') {
    return handleFlagsPost(req, res, vaultRoot, ctx)
  }
  if (req.method !== 'GET') return false
  const tracesDir = resolveTracesDir(vaultRoot, ctx.env || process.env, ctx.platform)
  if (pathname === '/api/admin-dev/traces') {
    const traces = await listRecentTraces(tracesDir, clampLimit(url.searchParams.get('limit')))
    send(res, 200, { tracesDir, traces })
    return true
  }
  if (pathname.startsWith('/api/admin-dev/traces/')) {
    return handleTraceDetailGet(res, tracesDir, pathname.slice('/api/admin-dev/traces/'.length))
  }
  return false
}

/** Handle `/api/admin-dev/*` requests. Returns true if handled. */
export async function handleAdminDevApi(req, res, vaultRoot, ctx = {}) {
  const rawPath = String(req.url || '').split('?', 1)[0]
  const url = new URL(req.url, 'http://127.0.0.1')
  const pathname = url.pathname
  if (!pathname.startsWith('/api/admin-dev/') && !rawPath.startsWith('/api/admin-dev/')) return false

  const cfg = await readAdminDevConfig(ctx)
  if (req.method === 'GET' && pathname === '/api/admin-dev/status') {
    send(res, 200, cfg.enabled ? statusPayload(cfg, vaultRoot, ctx) : { enabled: false })
    return true
  }
  if (!cfg.enabled) {
    sendDisabled(res)
    return true
  }
  return dispatchEnabledRoute(req, res, { pathname, rawPath, url }, vaultRoot, ctx)
}
