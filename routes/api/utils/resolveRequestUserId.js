/** Local identity helpers — no hosted auth. */

export function isProductionApiRuntime() {
  return false
}

export function allowDevIdentityFallbacks() {
  return true
}

export function resolveRequestUserId(_req, session) {
  return session?.id || null
}
