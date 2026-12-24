// Local error journal and log (OS app-data, never the vault).
//
// Every caught error is written here whether or not the person shares
// diagnostics, so nothing is lost even when sharing is off. Sharing
// (src/sync/diagnostics.js) later reads `errors.jsonl` and sends the rows
// written after it was turned on. Writes are synchronous so a crash that is
// about to end the process still lands on disk.

import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname } from 'node:path'
import { format } from 'node:util'
import { buildErrorReport, formatReport, redactText, templatePath } from './error-report.js'
import { getPackageRoot, packageInfo } from './package-info.js'
import { appDataPaths } from './paths.js'

export const ERRORS_MAX_BYTES = 512 * 1024
export const LOG_MAX_BYTES = 1024 * 1024
export const SAME_ERROR_GAP_MS = 60 * 1000
export const ERRORS_PER_HOUR = 60
const LOG_LINE_MAX = 1000
const CRUMBS_MAX = 30

const crumbs = []
const lastSeen = new Map()
let hourStart = 0
let hourCount = 0
let suppressed = 0

/** Machine paths that redaction hides. */
export function redactionRoots(vaultRoot, ctx = {}) {
  const env = ctx.env || process.env
  return { vaultRoot, appRoot: getPackageRoot(), home: env.HOME || env.USERPROFILE || homedir() }
}

function rotatedName(file) {
  return file.replace(/(\.[a-z]+)$/, '.1$1')
}

/** The journal file and its one rotated copy, oldest first. */
export function rotatedFiles(file) {
  return [rotatedName(file), file]
}

function appendRotating(file, text, maxBytes) {
  mkdirSync(dirname(file), { recursive: true })
  if (existsSync(file) && statSync(file).size + Buffer.byteLength(text) > maxBytes) {
    renameSync(file, rotatedName(file))
  }
  appendFileSync(file, text, 'utf8')
}

/** One line in app-data `a6.log`, redacted. Never throws. */
export function appendLog(vaultRoot, level, message, ctx = {}, now = new Date()) {
  if (!vaultRoot) return
  try {
    const text = redactText(message, redactionRoots(vaultRoot, ctx), LOG_LINE_MAX)
    const line = text.split('\n').map((part, index) => (index ? `    ${part.trim()}` : part)).join('\n')
    appendRotating(appDataPaths(vaultRoot, ctx.env, ctx.platform).log, `${now.toISOString()} ${level} ${line}\n`, LOG_MAX_BYTES)
  } catch {
    // Logging must never break the app.
  }
}

/** Remember a step (API call, route, click) to attach to the next error. */
export function addBreadcrumb(kind, label, now = new Date()) {
  crumbs.push({ at: now.toISOString(), kind, label: String(label || '') })
  if (crumbs.length > CRUMBS_MAX) crumbs.splice(0, crumbs.length - CRUMBS_MAX)
}

export function breadcrumbs() {
  return crumbs.slice()
}

/** A finished local API request as a breadcrumb: method, path without ids, status, time. */
export function addRequestBreadcrumb(method, path, status, ms) {
  if (!String(path || '').startsWith('/api/')) return
  addBreadcrumb('http', `${method} ${templatePath(path)} ${status} ${Math.round(ms)}ms`)
}

function runtimeApp() {
  const electron = process.versions?.electron
  return { version: packageInfo().version, runtime: electron ? 'electron' : 'node', ...(electron ? { electron } : {}) }
}

function allowed(fingerprint, nowMs) {
  if (nowMs - hourStart > 60 * 60 * 1000) {
    hourStart = nowMs
    hourCount = 0
  }
  const last = lastSeen.get(fingerprint)
  if ((last && nowMs - last < SAME_ERROR_GAP_MS) || hourCount >= ERRORS_PER_HOUR) {
    suppressed += 1
    return false
  }
  lastSeen.set(fingerprint, nowMs)
  if (lastSeen.size > 500) lastSeen.delete(lastSeen.keys().next().value)
  hourCount += 1
  return true
}

/**
 * Record one error: redact it, then append it to `errors.jsonl` and `a6.log`.
 * The same error again within a minute, or more than 60 an hour, is counted
 * but not written. Returns the row, or null when skipped. Never throws.
 */
export function recordError(vaultRoot, input, ctx = {}, now = new Date()) {
  if (!vaultRoot) return null
  try {
    const roots = redactionRoots(vaultRoot, ctx)
    const row = buildErrorReport(
      { breadcrumbs: breadcrumbs(), ...input },
      { roots, app: { ...runtimeApp(), ...(input.app || {}) }, now },
    )
    if (!allowed(row.fingerprint, now.getTime())) return null
    if (suppressed) {
      row.suppressedBefore = suppressed
      suppressed = 0
    }
    const paths = appDataPaths(vaultRoot, ctx.env, ctx.platform)
    appendRotating(paths.errors, `${JSON.stringify(row)}\n`, ERRORS_MAX_BYTES)
    appendLog(vaultRoot, 'error', `[${row.source}] ${formatReport(row)}`, ctx, now)
    return row
  } catch {
    return null
  }
}

/** Tests only: forget breadcrumbs and throttling. */
export function resetErrorJournal() {
  crumbs.length = 0
  lastSeen.clear()
  hourStart = 0
  hourCount = 0
  suppressed = 0
}

function asError(value) {
  if (value instanceof Error) return value
  return { name: 'Error', message: typeof value === 'string' ? value : format('%o', value), stack: '' }
}

let installed = null

/**
 * Catch what would otherwise vanish in this process: uncaught exceptions,
 * unhandled rejections, and console.warn / console.error (log only).
 * `uncaughtExceptionMonitor` watches without changing how Node exits, and
 * Node turns an unhandled rejection into an uncaught exception by default.
 * `rejections: true` adds an `unhandledRejection` listener for hosts that
 * only warn on them (Electron main). Safe to call twice; the latest vault wins.
 */
export function installProcessCapture({ vaultRoot, ctx = {}, source = 'runtime', rejections = false } = {}) {
  if (installed) {
    Object.assign(installed, { vaultRoot, ctx, source })
    return installed
  }
  installed = { vaultRoot, ctx, source }
  const state = installed
  process.on('uncaughtExceptionMonitor', (error) => {
    const err = asError(error)
    recordError(state.vaultRoot, { source: state.source, name: err.name, message: err.message, stack: err.stack, handled: false }, state.ctx)
  })
  if (rejections) {
    process.on('unhandledRejection', (reason) => {
      const err = asError(reason)
      console.error('Unhandled rejection:', err.stack || err.message)
      recordError(state.vaultRoot, { source: state.source, name: err.name, message: err.message, stack: err.stack, handled: false }, state.ctx)
    })
  }
  let inLog = false
  for (const level of ['warn', 'error']) {
    const original = console[level].bind(console)
    console[level] = (...args) => {
      original(...args)
      if (inLog) return
      inLog = true
      try {
        appendLog(state.vaultRoot, level, format(...args), state.ctx)
      } finally {
        inLog = false
      }
    }
  }
  appendLog(vaultRoot, 'info', `A6 ${packageInfo().version} ${source} started (${process.platform} ${process.arch}${process.versions?.electron ? `, Electron ${process.versions.electron}` : ''})`, ctx)
  return installed
}
