/**
 * Settings → Em → Capture pages.
 *
 * Off until the person turns it on. The switch lives in OS app-data, never
 * the vault. `A6_CAPTURE_PAGES=1` turns it on without the click (tests).
 * `A6_CAPTURE_PAGES=0` forces it off.
 */

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { vaultAppData } from '../lib/paths.js'
import { atomicWriteJson } from '../lib/atomic-write.js'

export const CAPTURE_PAGES_FILE = 'capture-pages.json'

export function capturePagesPath(vaultRoot, env = process.env, platform = process.platform) {
  return join(vaultAppData(vaultRoot, env, platform), CAPTURE_PAGES_FILE)
}

export async function readCapturePages(vaultRoot, ctx = {}) {
  const file = capturePagesPath(vaultRoot, ctx.env, ctx.platform)
  if (!existsSync(file)) return { enabled: false }
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    return { enabled: raw?.enabled === true }
  } catch {
    return { enabled: false }
  }
}

export async function setCapturePagesEnabled(vaultRoot, enabled, ctx = {}) {
  await atomicWriteJson(
    capturePagesPath(vaultRoot, ctx.env, ctx.platform),
    { enabled: enabled === true },
    { keepBak: false },
  )
  return capturePagesEnabled(vaultRoot, ctx)
}

/** The Settings switch, unless the env flag forces it. */
export async function capturePagesEnabled(vaultRoot, ctx = {}) {
  const env = ctx.env || process.env
  const flag = String(env.A6_CAPTURE_PAGES ?? '').trim()
  if (flag === '0') return false
  if (flag === '1') return true
  const state = await readCapturePages(vaultRoot, ctx)
  return state.enabled === true
}
