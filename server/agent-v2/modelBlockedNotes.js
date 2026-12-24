/**
 * What Em says when a turn never reached its model: the key, its credits, the
 * rate limit or the network stopped the first round. The loop answers with
 * these words (loop.js roundErrorText), and the Em race reads the same list
 * (scripts/em-race/lib.js modelBlocked) so a blocked turn stops the race
 * instead of being scored as a task that failed. One list, so the two cannot drift.
 */
export const MODEL_BLOCKED_NOTES = Object.freeze({
  keyCredits: "(I couldn't start that request because the OpenRouter key's credits or monthly limit were insufficient. Update the key's billing limit, then try again.)",
  keyRejected: '(The OpenRouter key was rejected. Open Settings → Em and paste a working key, then try again.)',
  rateLimited: '(I ran into an issue — the model is rate-limited right now. Please wait a moment and try again.)',
  unreachable: "(I ran into an issue — I couldn't reach the model. Please check your connection and try again.)",
})
