function parseUserIds(value) {
  return new Set(String(value || '')
    .split(',')
    .map(userId => userId.trim())
    .filter(Boolean))
}

/**
 * Resolve the consequential-action policy for one Em request.
 * A global frontier rollout takes precedence; otherwise the frontier policy is
 * enabled only for explicitly allowlisted authenticated user ids.
 */
export function resolveConsequentialPolicy({
  userId,
  globalPolicy = process.env.MUSE_CONSEQUENTIAL_POLICY,
  frontierUserIds = process.env.MUSE_CONSEQUENTIAL_POLICY_USER_IDS,
} = {}) {
  if (globalPolicy === 'frontier') return 'frontier'
  if (userId && parseUserIds(frontierUserIds).has(String(userId).trim())) return 'frontier'
  return 'scoped'
}
