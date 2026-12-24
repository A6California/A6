/**
 * Keyword + trigram rank for Option A recall (A0).
 * Trigram primitive lives in trigramSimilarity.js (shared with consolidator dedup).
 */

import { trigramSimilarity } from './trigramSimilarity.js'

export { trigramSimilarity }

export const RECALL_SCORE_FLOOR = 0.35

export function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2)
}

export function scoreMemoryText(query, text) {
  const q = String(query || '').trim().toLowerCase()
  const t = String(text || '').toLowerCase()
  if (!q || !t) return 0
  if (t.includes(q)) return 10 + trigramSimilarity(q, t)

  const tokens = tokenize(q)
  if (!tokens.length) return trigramSimilarity(q, t)

  let hits = 0
  for (const token of tokens) {
    if (t.includes(token)) hits += 1
  }
  const tokenScore = (hits / tokens.length) * 5
  return tokenScore + trigramSimilarity(q, t) * 3
}

/**
 * @param {object[]} items
 * @param {object} opts
 * @param {string} [opts.query]
 * @param {(item: object) => string} opts.getText
 * @param {(item: object) => number} [opts.boost]
 * @param {number} opts.topN
 */
export function rankAndTake(items, { query, getText, boost, topN }) {
  const list = Array.isArray(items) ? items : []
  const cap = Math.max(0, Number(topN) || 0)
  if (!list.length || cap === 0) return { items: [], considered: list.length, truncated: list.length > 0 }

  const q = String(query || '').trim()
  if (!q) {
    const taken = list.slice(0, cap)
    return { items: taken, considered: list.length, truncated: list.length > cap }
  }

  const scored = list.map((item) => {
    const text = getText(item)
    const extra = typeof boost === 'function' ? Number(boost(item) || 0) : 0
    return { item, score: scoreMemoryText(q, text) + extra }
  })
  scored.sort((a, b) => b.score - a.score)

  const matched = scored.filter((row) => row.score >= RECALL_SCORE_FLOOR)
  const taken = matched.slice(0, cap).map((row) => row.item)
  return {
    items: taken,
    considered: list.length,
    truncated: matched.length > cap,
  }
}
