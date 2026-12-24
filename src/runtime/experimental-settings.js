/**
 * Settings → Beta features: Background dreaming, Editions, and Voice mode.
 *
 * All stay off until the person turns them on. The switches live in OS
 * app-data (`experimental.json`, kept for backwards compatibility), never the vault.
 * `A6_DREAMING=1|true|on`, `A6_EDITIONS=1|true|on`, and `A6_VOICE_MODE=1|true|on`
 * turn them on without the click (tests); `=0|false|off` force them off.
 */

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { vaultAppData } from '../lib/paths.js'
import { atomicWriteJson } from '../lib/atomic-write.js'

export const EXPERIMENTAL_FILE = 'experimental.json'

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

function parseBoolFlag(raw) {
  const text = String(raw ?? '').trim().toLowerCase()
  if (text === '1' || text === 'true' || text === 'on') return true
  if (text === '0' || text === 'false' || text === 'off') return false
  return null
}

export function experimentalSettingsPath(vaultRoot, env = process.env, platform = process.platform) {
  return join(vaultAppData(vaultRoot, env, platform), EXPERIMENTAL_FILE)
}

export async function readExperimentalSettings(vaultRoot, ctx = {}) {
  const defaults = { dreaming: false, editions: false, voiceMode: false }
  if (!vaultRoot) return defaults
  const file = experimentalSettingsPath(vaultRoot, ctx.env, ctx.platform)
  if (!existsSync(file)) return defaults
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    return {
      dreaming: raw?.dreaming === true,
      editions: raw?.editions === true,
      voiceMode: raw?.voiceMode === true,
    }
  } catch {
    return defaults
  }
}

/** The Settings switch for background dreaming, unless A6_DREAMING forces it. */
export async function dreamingEnabled(vaultRoot, ctx = {}) {
  const env = ctx.env || process.env
  const flag = parseBoolFlag(env.A6_DREAMING)
  if (flag !== null) return flag
  return (await readExperimentalSettings(vaultRoot, ctx)).dreaming === true
}

/** The Settings switch for Editions, unless A6_EDITIONS forces it. */
export async function editionsEnabledForVault(vaultRoot, ctx = {}) {
  const env = ctx.env || process.env
  const flag = parseBoolFlag(env.A6_EDITIONS)
  if (flag !== null) return flag
  return (await readExperimentalSettings(vaultRoot, ctx)).editions === true
}

/** The Settings switch for Voice mode, unless A6_VOICE_MODE forces it. */
export async function voiceModeEnabled(vaultRoot, ctx = {}) {
  const env = ctx.env || process.env
  const flag = parseBoolFlag(env.A6_VOICE_MODE)
  if (flag !== null) return flag
  return (await readExperimentalSettings(vaultRoot, ctx)).voiceMode === true
}

export async function setExperimentalSettings(vaultRoot, patch = {}, ctx = {}) {
  const file = experimentalSettingsPath(vaultRoot, ctx.env, ctx.platform)
  await inTurn(file, async () => {
    const current = await readExperimentalSettings(vaultRoot, ctx)
    const next = {
      dreaming: typeof patch?.dreaming === 'boolean' ? patch.dreaming : current.dreaming,
      editions: typeof patch?.editions === 'boolean' ? patch.editions : current.editions,
      voiceMode: typeof patch?.voiceMode === 'boolean' ? patch.voiceMode : current.voiceMode,
    }
    await atomicWriteJson(file, next, { keepBak: false })
  })
  return {
    dreaming: await dreamingEnabled(vaultRoot, ctx),
    editions: await editionsEnabledForVault(vaultRoot, ctx),
    voiceMode: await voiceModeEnabled(vaultRoot, ctx),
  }
}
