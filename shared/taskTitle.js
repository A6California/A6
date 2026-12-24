/** Shared by the task store (server) and the Em panel (browser). */

const TITLE_MAX_WORDS = 5

/**
 * A short checklist headline: the given title, else the goal's first clause.
 * Cut to five words; a cut goal ends with an ellipsis so it reads as partial.
 */
export function shortTaskTitle(title, goal = '') {
  const given = String(title || '').trim()
  const source = given || String(goal || '').split(/[:;.\n]|\s[—–-]\s/)[0]
  const words = source.trim().split(/\s+/).filter(Boolean)
  const cut = words.slice(0, TITLE_MAX_WORDS).join(' ').replace(/[\s,;:.—–-]+$/, '').slice(0, 60)
  return !given && words.length > TITLE_MAX_WORDS ? `${cut}…` : cut
}
