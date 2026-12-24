/**
 * Resolve an OpenRouter key for local Em without hosted account storage.
 */

export function openRouterKeyFromCtx(ctx) {
  const fromEnvA6 = process.env.A6_OPENROUTER_API_KEY
  if (typeof fromEnvA6 === 'string' && fromEnvA6.trim()) return fromEnvA6.trim()
  const fromEnv = process.env.OPENROUTER_API_KEY
  if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim()
  const fromCtx = ctx?.openRouterApiKey
  if (typeof fromCtx === 'string' && fromCtx.trim()) return fromCtx.trim()
  return null
}
