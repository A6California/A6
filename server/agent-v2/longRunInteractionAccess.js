/**
 * Espen-only access for experimental Em long-run interactions.
 *
 * This gate covers both inline milestone chapters and mid-stream steering.
 * It accepts one authenticated user ID, never a broad founder/demo audience.
 * The existing model-trial allowlist is reused only when it contains exactly
 * one ID; a broader list fails closed.
 */

function singleUserId(value) {
  const ids = String(value || '')
    .split(',')
    .map(id => id.trim())
    .filter(Boolean)
  return ids.length === 1 ? ids[0] : ''
}

export function isEmLongRunEspenUser({
  userId,
  espenUserId = process.env.MUSE_LONG_RUN_ESPEN_USER_ID ||
    singleUserId(process.env.MUSE_V2_TRIAL_MODEL_USER_IDS),
} = {}) {
  if (!userId || !espenUserId) return false
  return String(userId).trim() === String(espenUserId).trim()
}

/**
 * Inline "Milestone" chat chapters (A6-304).
 *
 * Off by default: the bubbles restated confirmed tool results ("Applied a
 * canvas update") next to the todo-plan card and the closing reply. Mid-stream
 * steering stays on the Espen long-run gate. Set MUSE_MILESTONE_CHAPTERS=1
 * only if you need the old bubbles for a debug replay.
 */
export function areEmMilestoneChaptersEnabled() {
  const raw = String(process.env.MUSE_MILESTONE_CHAPTERS || '').trim().toLowerCase()
  return raw === '1' || raw === 'true' || raw === 'on'
}
