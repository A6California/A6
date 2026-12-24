/**
 * Optional `x-user-id` for /api/memory/* in local dev.
 * Honored Guest (localStorage `hawkhill:session`) has no HttpOnly cookie; the server
 * accepts this header only when not on production API runtime (see resolveRequestUserId).
 */

export function getMemoryApiHeaders({ jsonContentType = false } = {}) {
  let userId = null
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem('hawkhill:session')
      if (raw) userId = JSON.parse(raw)?.user?.id || null
    } catch {
      /* ignore */
    }
  }
  return {
    ...(jsonContentType ? { 'Content-Type': 'application/json' } : {}),
    ...(userId ? { 'x-user-id': userId } : {}),
  }
}
