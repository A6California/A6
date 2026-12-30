/**
 * Local Admin Dev mode: machine-local persistent config in OS app-data root
 * (`~/Library/Application Support/a6/admin-dev.json` on macOS).
 *
 * Lives outside every vault so it persists across vaults and A6.app updates,
 * and can never be committed or shipped to public users. No HTTP route may
 * enable it; only editing the file on disk, running `node scripts/admin-dev.mjs on`,
 * or setting `A6_ADMIN_DEV=1` (tests) turns it on.
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { appDataRoot } from '../lib/paths.js'
import { atomicWriteJson } from '../lib/atomic-write.js'

export const ADMIN_DEV_FILE = 'admin-dev.json'
export const DEFAULT_ADMIN_DEV_FLAGS = Object.freeze({ voiceDebugBar: false })

const FLAG_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/
const MAX_FLAGS = 32

const writeQueues = new Map()

function inTurn(file, work) {
  const run = (writeQueues.get(file) || Promise.resolve()).then(work, work)
  const settled = run.catch(() => {})
  writeQueues.set(file, settled)
  settled.then(() => {
    if (writeQueues.get(file) === settled) writeQueues.delete(file)
  })
  return run
}

function parseBoolEnv(raw) {
  const text = String(raw ?? '').trim().toLowerCase()
  if (text === '1' || text === 'true' || text === 'on') return true
  if (text === '0' || text === 'false' || text === 'off') return false
  return null
}

/** Whether a flag name is safe and valid for persistence in admin-dev.json. */
export function isValidAdminDevFlagName(name) {
  return typeof name === 'string' && FLAG_NAME_RE.test(name)
}

function sanitizeFlags(rawFlags) {
  const out = { ...DEFAULT_ADMIN_DEV_FLAGS }
  if (!rawFlags || typeof rawFlags !== 'object' || Array.isArray(rawFlags)) return out
  let count = 0
  for (const [key, value] of Object.entries(rawFlags)) {
    if (count >= MAX_FLAGS) break
    if (!isValidAdminDevFlagName(key) || typeof value !== 'boolean') continue
    out[key] = value
    count += 1
  }
  return out
}

function mergeFlagPatch(currentFlags, patch) {
  const next = { ...currentFlags }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return next
  for (const [key, value] of Object.entries(patch)) {
    if (!isValidAdminDevFlagName(key) || typeof value !== 'boolean') continue
    next[key] = value
  }
  return sanitizeFlags(next)
}

/** Absolute path to the machine-local `admin-dev.json` file. */
export function adminDevPath(env = process.env, platform = process.platform) {
  return join(appDataRoot(env, platform), ADMIN_DEV_FILE)
}

async function readRawAdminDevFile(file) {
  if (!existsSync(file)) return null
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** Read current Admin Dev state and persisted dev flags. */
export async function readAdminDevConfig(ctx = {}) {
  const env = ctx.env || process.env
  const file = adminDevPath(env, ctx.platform)
  const raw = await readRawAdminDevFile(file)
  const envOverride = parseBoolEnv(env.A6_ADMIN_DEV)
  const fileEnabled = raw?.enabled === true
  const enabled = envOverride !== null ? envOverride : fileEnabled
  const source = envOverride !== null ? 'env' : (fileEnabled ? 'file' : 'none')
  return {
    enabled,
    source,
    configPath: file,
    flags: sanitizeFlags(raw?.flags),
  }
}

function disabledError() {
  return Object.assign(new Error('Admin dev mode is not enabled on this machine.'), {
    code: 'admin_dev_disabled',
  })
}

/**
 * Persist flag changes while Admin Dev is already enabled.
 * Refuses to run when disabled and never flips `enabled` from false to true on disk.
 */
export async function setAdminDevFlags(patch = {}, ctx = {}) {
  const current = await readAdminDevConfig(ctx)
  if (!current.enabled) throw disabledError()
  const file = current.configPath
  await inTurn(file, async () => {
    const raw = await readRawAdminDevFile(file)
    const nextFlags = mergeFlagPatch(sanitizeFlags(raw?.flags), patch)
    await atomicWriteJson(file, {
      v: 1,
      enabled: raw?.enabled === true,
      flags: nextFlags,
    }, { keepBak: false })
  })
  return readAdminDevConfig(ctx)
}

/**
 * Write `admin-dev.json` directly (local CLI and unit tests ONLY).
 * Never expose this function through HTTP routes.
 */
export async function writeAdminDevConfig({ enabled, flags } = {}, ctx = {}) {
  const env = ctx.env || process.env
  const file = adminDevPath(env, ctx.platform)
  await inTurn(file, async () => {
    const raw = await readRawAdminDevFile(file)
    const nextEnabled = typeof enabled === 'boolean' ? enabled : raw?.enabled === true
    const baseFlags = sanitizeFlags(raw?.flags)
    const nextFlags = flags ? mergeFlagPatch(baseFlags, flags) : baseFlags
    await atomicWriteJson(file, {
      v: 1,
      enabled: nextEnabled,
      flags: nextFlags,
    }, { keepBak: false })
  })
  return readAdminDevConfig(ctx)
}
