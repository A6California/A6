import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteJson } from '../../lib/atomic-write.js'
import { appDataRoot } from '../../lib/paths.js'

export const DICTATION_DEFAULTS = Object.freeze({ cleanup: true })

/** Dictation settings belong to this Mac, not the vault: OS app-data `dictation.json`. */
export function dictationSettingsFile(env = process.env, platform = process.platform) {
  return join(appDataRoot(env, platform), 'dictation.json')
}

export async function loadDictationSettings(env, platform) {
  const file = dictationSettingsFile(env, platform)
  if (!existsSync(file)) return { ...DICTATION_DEFAULTS }
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'))
    return { cleanup: saved.cleanup !== false }
  } catch {
    return { ...DICTATION_DEFAULTS }
  }
}

export async function saveDictationSettings(patch, env, platform) {
  const next = { ...(await loadDictationSettings(env, platform)) }
  if (typeof patch?.cleanup === 'boolean') next.cleanup = patch.cleanup
  await atomicWriteJson(dictationSettingsFile(env, platform), next, { keepBak: false })
  return next
}
