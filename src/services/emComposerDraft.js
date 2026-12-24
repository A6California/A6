/**
 * Unsent text in Em's composer, kept per conversation.
 *
 * Moving to another board half-way through a message is normal (to look
 * something up), so the words wait on the board they were written for and
 * come back when you return. They never follow you to another board.
 * Sending, or clearing the box, drops the draft. Like chat apps, drafts
 * also survive a reload; only the most recent few are kept.
 */

export const DRAFT_STORAGE_PREFIX = 'a6:em-draft:'
export const MAX_DRAFTS = 30

export function draftStorageKey(conversationId) {
  const id = String(conversationId || 'home').trim() || 'home'
  return `${DRAFT_STORAGE_PREFIX}${id}`
}

function storage() {
  try { return globalThis.localStorage || null } catch { return null }
}

export function readComposerDraft(conversationId) {
  const store = storage()
  if (!store) return ''
  try {
    const raw = store.getItem(draftStorageKey(conversationId))
    if (!raw) return ''
    const parsed = JSON.parse(raw)
    return typeof parsed?.text === 'string' ? parsed.text : ''
  } catch {
    return ''
  }
}

/** Oldest drafts go first once there are more than MAX_DRAFTS. */
function pruneDrafts(store) {
  const drafts = []
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i)
    if (!key?.startsWith(DRAFT_STORAGE_PREFIX)) continue
    let at = 0
    try { at = Number(JSON.parse(store.getItem(key))?.at) || 0 } catch { /* unreadable: oldest */ }
    drafts.push({ key, at })
  }
  if (drafts.length <= MAX_DRAFTS) return
  drafts.sort((a, b) => a.at - b.at)
  for (const { key } of drafts.slice(0, drafts.length - MAX_DRAFTS)) store.removeItem(key)
}

export function writeComposerDraft(conversationId, text) {
  const store = storage()
  if (!store) return
  const key = draftStorageKey(conversationId)
  try {
    if (typeof text !== 'string' || !text.trim()) {
      store.removeItem(key)
      return
    }
    const isNew = store.getItem(key) == null
    store.setItem(key, JSON.stringify({ text, at: Date.now() }))
    if (isNew) pruneDrafts(store)
  } catch { /* storage full or blocked: the draft just lives in memory */ }
}
