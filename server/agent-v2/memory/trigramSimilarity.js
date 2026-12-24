/**
 * Shared trigram similarity — used by recall rank and consolidator dedup.
 * Keep one implementation so the two paths cannot drift.
 */

export function trigramSimilarity(a, b) {
  const left = String(a || '').toLowerCase()
  const right = String(b || '').toLowerCase()
  if (left === right && left) return 1
  if (!left || !right) return 0

  const trigramsA = new Set()
  const trigramsB = new Set()
  for (let i = 0; i <= left.length - 3; i++) trigramsA.add(left.slice(i, i + 3))
  for (let i = 0; i <= right.length - 3; i++) trigramsB.add(right.slice(i, i + 3))
  if (!trigramsA.size || !trigramsB.size) return 0

  let intersection = 0
  for (const t of trigramsA) {
    if (trigramsB.has(t)) intersection++
  }
  return (2 * intersection) / (trigramsA.size + trigramsB.size)
}
