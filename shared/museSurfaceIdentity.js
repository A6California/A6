/**
 * Canvas-sync ids identify persisted boards, not Em page conversations.
 * Keep this pure so client and server enforce the same boundary.
 */
export function isCanvasSyncSurfaceId(id) {
  return typeof id === 'string' && /^project-[0-9a-f-]{6,}/i.test(id.trim())
}
