/**
 * User-facing bylines on background results, local names.
 *
 * The recipe and research templates in `server/agent-v2` now sign their work
 * "by A6". Jobs stored before that change still carry the old "Muse" bylines,
 * so local renames them here at the host boundary: on the ops the window reads
 * for its board, just before they land. Boards already saved with the old
 * words are left as they are.
 *
 * Only whole visible phrases are matched, never ids, classes or routes.
 */
const RENAMES = [
  // Card footer on scheduled briefings and user recipes.
  [/\bPrepared by Muse\b/g, 'Prepared by A6'],
  // Morning briefing subtitle: "Monday, Sep 28 - Design Founder - Muse Daily".
  [/\bMuse Daily\b/g, 'Daily briefing'],
  // User recipe subtitle: "Monday, Sep 28 - research brief - Muse recipe".
  [/\bMuse recipe\b/g, 'Recipe by A6'],
  // Research report dateline: "Sep 27, 2026 · Deep dive · Muse Research".
  [/\bMuse Research\b/g, 'Research by A6'],
  // Meeting notes footer: "Extracted by Muse from Zoom transcript".
  [/\bExtracted by Muse\b/g, 'Extracted by A6'],
]

/** Config fields that carry words a person reads on the board. */
const TEXT_FIELDS = ['content', 'label', 'title', 'text']

export function relabelText(value) {
  if (typeof value !== 'string' || !value.includes('Muse')) return value
  return RENAMES.reduce((text, [pattern, next]) => text.replace(pattern, next), value)
}

/** Returns a copy of one canvas op with the visible bylines renamed. */
export function relabelOp(op) {
  const config = op?.params?.config
  if (!config || typeof config !== 'object') return op
  let changed = false
  const nextConfig = { ...config }
  for (const field of TEXT_FIELDS) {
    const next = relabelText(config[field])
    if (next !== config[field]) {
      nextConfig[field] = next
      changed = true
    }
  }
  if (!changed) return op
  return { ...op, params: { ...op.params, config: nextConfig } }
}

export function relabelOps(ops) {
  return Array.isArray(ops) ? ops.map(relabelOp) : ops
}
