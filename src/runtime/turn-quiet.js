/**
 * The quiet parts of a turn, as the person felt them.
 *
 * "First word 1.1 s" can look great while the person then waits 20 s with no
 * new words and the whole answer lands at once. This meter watches the words
 * that reach the chat (the nod included) and keeps two numbers:
 *
 * - longestQuietMs: the longest stretch with no new words on screen, from the
 *   start of the turn to its last words.
 * - lastContentMs: when the last words arrived. With Em's own first word this
 *   gives how long the answer took to appear once it started.
 *
 * Status lines ("Still on it") do not count as words: they are not the answer.
 */
export function createQuietMeter({ startedAt = Date.now(), now = Date.now } = {}) {
  let lastWordsAt = startedAt
  let longestQuietMs = 0
  let lastContentMs = null

  function words() {
    const at = now()
    longestQuietMs = Math.max(longestQuietMs, at - lastWordsAt)
    lastWordsAt = at
    lastContentMs = at - startedAt
  }

  return {
    /** Every event the SSE writer sends. */
    observe(event) {
      if (event?.type === 'content' && typeof event.content === 'string' && event.content.trim()) words()
      else if (event?.type === 'content_set' && typeof event.content === 'string' && event.content.trim()) words()
    },
    /** Null fields when no words arrived. */
    summary() {
      return {
        longestQuietMs: lastContentMs == null ? null : longestQuietMs,
        lastContentMs,
      }
    },
  }
}

/** How long the answer took to appear: Em's own first word to the last words. Null when unknown. */
export function answerSpanMs({ firstRealTextMs = null, firstContentMs = null, lastContentMs = null } = {}) {
  const start = Number.isFinite(firstRealTextMs) ? firstRealTextMs : firstContentMs
  if (!Number.isFinite(start) || !Number.isFinite(lastContentMs)) return null
  return Math.max(0, lastContentMs - start)
}
