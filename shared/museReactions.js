/**
 * Reactions on Em chat messages: five active duotone glyphs, saved on the vault thread row.
 *
 * Thumbs up and down on Em's reply double as the user's rating (one per reply,
 * the newest wins). Em can also react back on the user's message with `up`,
 * `heart`, `idea`, or `check`, and A6 puts Em's `done` checkmark on the user's
 * message automatically when a requested board change lands.
 */

export const REACTIONS = Object.freeze([
  { id: 'up', label: 'Helpful', rating: 'up', emCanGive: true },
  { id: 'down', label: 'Not quite', rating: 'down' },
  { id: 'heart', label: 'Love it', emCanGive: true },
  { id: 'idea', label: 'Good idea', emCanGive: true },
  { id: 'check', label: 'Good to go', emCanGive: true },
  // Legacy user reactions kept so older vault threads still display cleanly.
  { id: 'celebrate', label: 'Celebrate', legacy: true },
  { id: 'thanks', label: 'Thank you', legacy: true },
  // Em's own: put on your message when the board change it asked for landed.
  { id: 'done', label: 'Done on the board', em: true },
])

/** What the React tray offers you: the 5 crisp duotone glyphs (no Em-only or legacy marks). */
export const TRAY_REACTIONS = Object.freeze(REACTIONS.filter((r) => !r.em && !r.legacy))
/** What Em can actively give back on the person's message (excludes negative rating, legacy, and runtime-only done). */
export const EM_REACTIONS = Object.freeze(REACTIONS.filter((r) => r.emCanGive))
export const EM_REACTION_IDS = Object.freeze(EM_REACTIONS.map((r) => r.id))

const EM_GIVE_IDS = new Set(EM_REACTION_IDS)
const EM_ALLOWED_IDS = new Set(REACTIONS.filter((r) => r.em || r.emCanGive).map((r) => r.id))
const USER_IDS = new Set(REACTIONS.filter((r) => !r.em).map((r) => r.id))

const BY_ID = new Map(REACTIONS.map((r) => [r.id, r]))
const RATING_IDS = new Set(REACTIONS.filter((r) => r.rating).map((r) => r.id))
const WHO = new Set(['user', 'em'])
export const MAX_REACTIONS_PER_MESSAGE = 6

export function isReaction(id) {
  return BY_ID.has(id)
}

export function isUserReaction(id) {
  return USER_IDS.has(id)
}

/** True for any reaction Em may hold on a row (`done` plus Em's expressive reactions). */
export function isEmReaction(id) {
  return EM_ALLOWED_IDS.has(id)
}

/** True for expressive reactions Em may actively choose to give (`up`, `heart`, `idea`, `check`). */
export function canEmGiveReaction(id) {
  return EM_GIVE_IDS.has(id)
}

function isAllowedFor(id, by) {
  return by === 'em' ? EM_ALLOWED_IDS.has(id) : USER_IDS.has(id)
}

export function reactionLabel(id) {
  return BY_ID.get(id)?.label || ''
}

/** 'up' | 'down' when the glyph is a rating, else null. */
export function ratingOf(id) {
  return BY_ID.get(id)?.rating || null
}

/** Known glyphs only, one per (who, glyph), at most one user rating. */
export function normalizeReactions(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const out = []
  let rated = false
  for (const item of value) {
    const id = typeof item === 'string' ? item : item?.id
    const by = typeof item === 'string' ? 'user' : (WHO.has(item?.by) ? item.by : 'user')
    if (!isAllowedFor(id, by)) continue
    const key = `${by}:${id}`
    if (seen.has(key)) continue
    if (by === 'user' && RATING_IDS.has(id)) {
      if (rated) continue
      rated = true
    }
    seen.add(key)
    out.push({ id, by })
    if (out.length >= MAX_REACTIONS_PER_MESSAGE) break
  }
  return out
}

/**
 * Turn a glyph on or off for one person. Rating glyphs are exclusive: 👍
 * replaces 👎 and the other way round.
 */
export function toggleReaction(reactions, id, by = 'user') {
  const list = normalizeReactions(reactions)
  if (!isReaction(id)) return list
  const has = list.some((r) => r.id === id && r.by === by)
  if (has) return list.filter((r) => !(r.id === id && r.by === by))
  const rest = RATING_IDS.has(id) && by === 'user'
    ? list.filter((r) => !(r.by === 'user' && RATING_IDS.has(r.id)))
    : list
  return normalizeReactions([...rest, { id, by }])
}

/** The user's rating on a row, if any: 'up' | 'down' | null. */
export function userRating(reactions) {
  const hit = normalizeReactions(reactions).find((r) => r.by === 'user' && RATING_IDS.has(r.id))
  return hit ? ratingOf(hit.id) : null
}

/** A message's time in epoch ms, or 0 when it has none (older rows). */
export function messageAt(row) {
  const at = Number(row?.at)
  return Number.isFinite(at) && at > 0 ? Math.round(at) : 0
}
