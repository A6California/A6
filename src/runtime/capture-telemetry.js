/**
 * Local-only, removable capture/hunt telemetry for diagnosing real browsing sessions.
 *
 * Writes compact outcome rows to `<appData>/<vaultId>/capture-telemetry.jsonl`
 * (never into the vault, never sent off-machine, no page HTML or secrets).
 * Remove by deleting this file, `scripts/capture-telemetry-report.mjs`, and the
 * `recordCaptureTelemetry` calls in `em-turn-setup.js`, `capturePage.js`, `referenceHunt.js`.
 */

import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { vaultAppData } from '../lib/paths.js'

export const CAPTURE_TELEMETRY_FILE = 'capture-telemetry.jsonl'

export function captureTelemetryEnabled(env = process.env) {
  return env?.A6_CAPTURE_TELEMETRY === '1'
}

export function captureTelemetryPath(vaultRoot, env = process.env, platform = process.platform) {
  return join(vaultAppData(vaultRoot, env, platform), CAPTURE_TELEMETRY_FILE)
}

function stripUrlQuery(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  try {
    const parsed = new URL(s)
    return `${parsed.origin}${parsed.pathname}`.slice(0, 240)
  } catch {
    return s.split(/[?#]/)[0].slice(0, 240)
  }
}

function hostOfUrl(url) {
  try {
    return new URL(String(url || '')).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return ''
  }
}

function finiteInt(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.round(n) : fallback
}

function nullableInt(value) {
  return Number.isFinite(value) ? Math.round(value) : null
}

function countFrom(obj, keys) {
  if (!obj || typeof obj !== 'object') return 0
  for (const key of keys) {
    const val = obj[key]
    if (Array.isArray(val)) return val.length
    if (Number.isFinite(val)) return Math.round(val)
  }
  return 0
}

function rescuedFrom(page) {
  const top = countFrom(page, ['rescued', 'crossOriginRescued'])
  return top || finiteInt(page?.telemetry?.crossOriginRescued, 0)
}

function compactPageRow(page) {
  const rawUrl = page?.finalUrl || page?.url
  return {
    url: stripUrlQuery(page?.url),
    finalUrl: page?.finalUrl ? stripUrlQuery(page.finalUrl) : null,
    host: hostOfUrl(rawUrl),
    status: page?.status || 'unknown',
    reason: page?.reason || null,
    httpStatus: nullableInt(page?.httpStatus),
    ms: nullableInt(page?.ms),
    images: countFrom(page, ['imageCount', 'images', 'files']),
    heroes: countFrom(page, ['heroCount', 'heroes']),
    crops: countFrom(page, ['cropCount', 'crops']),
    blank: Boolean(page?.blank),
    rescued: rescuedFrom(page),
  }
}

const ARGS_SCALAR_KEYS = ['target', 'frame', 'section', 'maxImages', 'count', 'place', 'urlCount', 'queryCount']

function compactArgs(args) {
  if (!args || typeof args !== 'object') return {}
  const out = {}
  for (const key of ARGS_SCALAR_KEYS) {
    if (args[key] !== undefined && args[key] !== null) out[key] = args[key]
  }
  if (typeof args.focus === 'string' && args.focus.trim()) out.focus = args.focus.trim().slice(0, 80)
  return out
}

const HUNT_INT_KEYS = ['cast', 'opened', 'keepers', 'held', 'swaps', 'failed']

function compactHunt(hunt) {
  if (!hunt || typeof hunt !== 'object') return undefined
  const out = {}
  for (const key of HUNT_INT_KEYS) out[key] = finiteInt(hunt[key], 0)
  return out
}

function compactTelemetryEntry(entry = {}) {
  const pages = Array.isArray(entry.pages) ? entry.pages.map(compactPageRow) : []
  const hunt = compactHunt(entry.hunt)
  return {
    v: 1,
    at: entry.at || new Date().toISOString(),
    kind: entry.kind || 'capture_page',
    surfaceId: entry.surfaceId || null,
    turnId: entry.turnId || null,
    ms: nullableInt(entry.ms),
    placed: Boolean(entry.placed),
    args: compactArgs(entry.args),
    pages,
    ...(hunt ? { hunt } : {}),
  }
}

export async function appendCaptureTelemetry(vaultRoot, entry, ctx = {}) {
  if (!vaultRoot) return null
  try {
    const file = captureTelemetryPath(vaultRoot, ctx.env, ctx.platform)
    const dir = vaultAppData(vaultRoot, ctx.env, ctx.platform)
    await mkdir(dir, { recursive: true })
    const row = compactTelemetryEntry(entry)
    await appendFile(file, `${JSON.stringify(row)}\n`, 'utf8')
    return row
  } catch {
    return null
  }
}

export async function readCaptureTelemetry(vaultRoot, ctx = {}) {
  if (!vaultRoot) return []
  try {
    const file = captureTelemetryPath(vaultRoot, ctx.env, ctx.platform)
    const raw = await readFile(file, 'utf8')
    const rows = []
    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        rows.push(JSON.parse(trimmed))
      } catch {
        /* ignore malformed line */
      }
    }
    return rows
  } catch {
    return []
  }
}

function bump(map, key, by = 1) {
  if (!key) return
  map[key] = (map[key] || 0) + by
}

function addFailure(summary, page) {
  const reason = page.reason || page.status
  bump(summary.reasons, reason)
  if (page.host) bump(summary.failingHosts, page.host)
  if (page.url) {
    const k = `${page.url} (${reason})`
    bump(summary.failingUrls, k)
  }
}

function collectPageStats(summary, page) {
  summary.pagesTotal += 1
  if (page.status === 'captured') summary.capturedPages += 1
  else if (page.status === 'blocked') summary.blockedPages += 1
  else if (page.status === 'timeout') summary.timeoutPages += 1
  else summary.emptyPages += 1
  summary.crossOriginRescued += Number(page.rescued) || 0
  if (page.status !== 'captured') addFailure(summary, page)
}

function sortEntriesDesc(obj, limit = 10) {
  return Object.entries(obj)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([key, count]) => ({ key, count }))
}

export function summarizeCaptureTelemetry(rows = []) {
  const summary = {
    totalRuns: 0,
    byKind: {},
    pagesTotal: 0,
    capturedPages: 0,
    blockedPages: 0,
    timeoutPages: 0,
    emptyPages: 0,
    crossOriginRescued: 0,
    avgMs: 0,
    reasons: {},
    failingHosts: {},
    failingUrls: {},
  }
  let msSum = 0
  let msCount = 0
  for (const row of rows || []) {
    if (!row || typeof row !== 'object') continue
    summary.totalRuns += 1
    bump(summary.byKind, row.kind || 'unknown')
    if (Number.isFinite(row.ms)) {
      msSum += row.ms
      msCount += 1
    }
    for (const page of row.pages || []) collectPageStats(summary, page)
  }
  return {
    totalRuns: summary.totalRuns,
    byKind: summary.byKind,
    pagesTotal: summary.pagesTotal,
    capturedPages: summary.capturedPages,
    blockedPages: summary.blockedPages,
    timeoutPages: summary.timeoutPages,
    emptyPages: summary.emptyPages,
    crossOriginRescued: summary.crossOriginRescued,
    avgMs: msCount ? Math.round(msSum / msCount) : 0,
    topReasons: sortEntriesDesc(summary.reasons),
    topFailingHosts: sortEntriesDesc(summary.failingHosts),
    topFailingUrls: sortEntriesDesc(summary.failingUrls),
  }
}
