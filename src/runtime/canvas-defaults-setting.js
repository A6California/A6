/**
 * Settings → Canvas: the starting style for new items (src/lib/canvas-defaults.js).
 * Lives in OS app-data next to this vault, never in the vault itself.
 */

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { vaultAppData } from '../lib/paths.js'
import { atomicWriteJson } from '../lib/atomic-write.js'
import { mergeCanvasDefaults, normalizeCanvasDefaults } from '../lib/canvas-defaults.js'

export const CANVAS_DEFAULTS_FILE = 'canvas-defaults.json'

export function canvasDefaultsPath(vaultRoot, env = process.env, platform = process.platform) {
  return join(vaultAppData(vaultRoot, env, platform), CANVAS_DEFAULTS_FILE)
}

export async function readCanvasDefaults(vaultRoot, ctx = {}) {
  const file = canvasDefaultsPath(vaultRoot, ctx.env, ctx.platform)
  if (!existsSync(file)) return {}
  try {
    return normalizeCanvasDefaults(JSON.parse(await readFile(file, 'utf8')))
  } catch {
    return {}
  }
}

/** `patch` is `{ group: { key: value | null } }`; `reset: true` goes back to A6's defaults. */
/** One save at a time per file, so quick picks in a row each build on the last. */
const queues = new Map()

export function saveCanvasDefaults(vaultRoot, { patch, reset } = {}, ctx = {}) {
  const file = canvasDefaultsPath(vaultRoot, ctx.env, ctx.platform)
  const run = (queues.get(file) || Promise.resolve()).catch(() => {}).then(async () => {
    const next = reset ? {} : mergeCanvasDefaults(await readCanvasDefaults(vaultRoot, ctx), patch)
    await atomicWriteJson(file, next, { keepBak: false })
    return next
  })
  queues.set(file, run)
  run.finally(() => { if (queues.get(file) === run) queues.delete(file) }).catch(() => {})
  return run
}
