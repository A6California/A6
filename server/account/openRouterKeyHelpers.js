/**
 * Compatibility wrapper — agent-v2 imports this path from HawkHill.
 */

import { openRouterKeyFromCtx } from './openRouterKeyFromCtx.js'

export { openRouterKeyFromCtx }

/**
 * The shared job worker asks for the user's key with only (kv, userId).
 * Locally the key lives in app-data `secrets.toml`, so the job runner gives
 * its own kv a `resolveOpenRouterApiKey()` that reads it. Env keys still win.
 */
export async function resolveOpenRouterApiKeyForUser(kv, _userId) {
  const fromEnv = openRouterKeyFromCtx()
  if (fromEnv) return fromEnv
  if (typeof kv?.resolveOpenRouterApiKey === 'function') {
    const key = await kv.resolveOpenRouterApiKey()
    if (typeof key === 'string' && key.trim()) return key.trim()
  }
  return null
}
