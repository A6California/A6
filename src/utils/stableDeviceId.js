/**
 * Stable device ID persisted in localStorage.
 * Must match the value sent as `userId` on POST /api/muse/v2 so durable-job
 * polling (GET /api/muse/jobs) resolves the same KV namespace.
 */
export function getStableDeviceId() {
  const KEY = 'a6:device-id'
  try {
    let id = localStorage.getItem(KEY)
    if (!id) {
      id = `dev-${Math.random().toString(36).slice(2, 10)}`
      localStorage.setItem(KEY, id)
    }
    return id
  } catch {
    return 'dev-user'
  }
}
