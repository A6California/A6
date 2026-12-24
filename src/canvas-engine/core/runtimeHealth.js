/**
 * Local runtime liveness for vault write-behind.
 * IndexedDB always caches; when the Node process is down we keep a banner
 * and replay the latest snapshot once /health returns.
 */

export const RUNTIME_HEALTH_POLL_MS = 4000

export function nextRuntimeDownState(wasDown, healthOk) {
  const runtimeDown = !healthOk
  return {
    runtimeDown,
    shouldReplay: Boolean(wasDown) && healthOk,
  }
}

export function isVaultUnreachable({ versionStatus, saveReason } = {}) {
  if (versionStatus === 'error') return true
  if (saveReason === 'error') return true
  if (typeof saveReason === 'string' && /^http-5\d\d$/.test(saveReason)) return true
  return false
}

export async function probeRuntimeHealth(fetchImpl = globalThis.fetch) {
  try {
    const res = await fetchImpl('/health', { cache: 'no-store' })
    if (!res.ok) return false
    const data = await res.json().catch(() => ({}))
    return data.ok === true
  } catch {
    return false
  }
}
