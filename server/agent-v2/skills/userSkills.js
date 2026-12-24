/**
 * User skills — in-memory store for local Em.
 *
 * HawkHill persisted these in Vercel KV. a6-local keeps the same read API
 * and exposes setUserSkills() as a hook for a later vault-backed writer.
 */

const store = new Map() // userId -> skills[]

/**
 * @param {string} userId
 * @returns {Promise<Array<{id, name, description, body, tools, enabled}>>}
 */
export async function loadUserSkills(userId) {
  if (!userId) return []
  return store.get(userId) || []
}

/** Invalidate cached skills for a user. */
export function invalidateUserSkills(userId) {
  if (userId) store.delete(userId)
}

/** Hook for a later local writer (vault / CLI). */
export function setUserSkills(userId, skills) {
  if (!userId) return
  const next = Array.isArray(skills) ? skills.map(migrate).filter(Boolean) : []
  store.set(userId, next)
}

function migrate(raw) {
  if (!raw || typeof raw !== 'object') return null
  const body =
    typeof raw.body === 'string' && raw.body.length
      ? raw.body
      : typeof raw.instructions === 'string'
        ? raw.instructions
        : ''
  return {
    id: String(raw.id || ''),
    name: String(raw.name || '').trim().toLowerCase(),
    description: String(raw.description || '').trim(),
    body,
    tools: Array.isArray(raw.tools) ? raw.tools : null,
    enabled: raw.enabled !== false,
  }
}

/** Find a user skill by slug or id — used by the load_skill handler. */
export function findUserSkill(userSkills, skillId) {
  if (!skillId || !Array.isArray(userSkills)) return null
  const needle = String(skillId).toLowerCase()
  return (
    userSkills.find((s) => s.enabled && (s.name === needle || s.id === needle)) ||
    null
  )
}
