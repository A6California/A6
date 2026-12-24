/**
 * memory action "forget" — take what the person asked Em to forget out of the
 * vault's saved facts (memory/facts.jsonl), the same facts `a6 memory rm` and
 * Settings → Em remove. Saving a newer fact never removed the old one, so
 * without this "forget my team name" left the name on disk.
 *
 * A fact that holds several sentences loses only the sentence that matches
 * ("Prefers short answers. Team name is Falcon." keeps the first).
 */

/** Most facts one forget may touch; more than that means the query was too loose. */
export const MAX_FORGET = 3

const WORD = /[\p{L}\p{N}]+/gu

const words = (text) => String(text || '').toLowerCase().match(WORD) || []
const sentencesOf = (text) => String(text || '').split(/(?<=[.!?])\s+/).filter(Boolean)

function hasAll(text, wanted) {
  const have = new Set(words(text))
  return wanted.every((word) => have.has(word))
}

/** For one fact: what is left of it after forgetting `wanted` ('' when nothing is), or null when it does not match. */
function leftAfterForgetting(fact, wanted) {
  const sentences = sentencesOf(fact.content)
  if (sentences.length > 1) {
    const kept = sentences.filter((sentence) => !hasAll(sentence, wanted))
    if (kept.length && kept.length < sentences.length) return kept.join(' ')
  }
  return hasAll(fact.content, wanted) ? '' : null
}

/** The facts the query reaches, each with what stays of it. */
export function factsToForget(facts, query) {
  const wanted = [...new Set(words(query))]
  if (!wanted.length) return []
  return (Array.isArray(facts) ? facts : [])
    .map((fact) => ({ fact, left: leftAfterForgetting(fact, wanted) }))
    .filter((hit) => hit.left !== null)
}

export async function handler(args, ctx) {
  const query = String(args.query || '').trim()
  if (!query) return { error: 'query is required for action "forget": the words of what to forget.' }
  const store = ctx.surfaceStore
  if (typeof store?.editFacts !== 'function') return { error: 'Memory cannot be edited here.' }
  const hits = factsToForget(await store.getFacts(ctx.userId), query)
  if (!hits.length) return { removed: 0, note: `Nothing saved matches "${query}". Recall it first to see the exact words.` }
  if (hits.length > MAX_FORGET) {
    return { removed: 0, error: `${hits.length} saved items match "${query}". Nothing was removed: use more specific words.`, matches: hits.map((hit) => hit.fact.content) }
  }
  const changed = await store.editFacts(ctx.userId, new Map(hits.map((hit) => [String(hit.fact.id), hit.left || null])))
  ctx.sseWriter?.write({ type: 'memory_forgotten', count: changed.length })
  return {
    removed: changed.length,
    items: changed.map((fact) => fact.content),
    kept: hits.filter((hit) => hit.left).map((hit) => hit.left),
  }
}
