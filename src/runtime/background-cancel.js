/**
 * Bare chat "cancel" handling for waiting or running background/scheduled work
 * (A6-640). Runs before the model turn and works whether Editions are on or off.
 */

const BARE_CANCEL_RE = /^cancel[.!?…]*$/i
const EXPLICIT_PENDING_CANCEL_RE = /^(?:cancel|discard)\s+(?:pending|the\s+(?:pending|waiting|background|scheduled)\s+(?:run|job|result|briefing|edition|paper)|(?:the\s+)?(?:run|background\s+run|background\s+job|waiting\s+result))[.!?…]*$/i

/** True when the person's message is a direct cancel/discard for pending background work. */
export function isBareCancelMessage(text) {
  if (typeof text !== 'string') return false
  const clean = text.trim()
  if (!clean) return false
  return BARE_CANCEL_RE.test(clean) || EXPLICIT_PENDING_CANCEL_RE.test(clean)
}

/** Plain, one-line confirmation naming what was cancelled (no ids or tool names). */
export function formatCancelConfirmation(cancelled = []) {
  if (!cancelled.length) return 'There are no waiting background results to cancel.'
  if (cancelled.length === 1) {
    const title = String(cancelled[0]?.title || '').trim()
    return title
      ? `Cancelled “${title}” — nothing will be added to the board.`
      : 'Cancelled 1 waiting run — nothing will be added to the board.'
  }
  return `Cancelled ${cancelled.length} waiting runs — nothing will be added to the board.`
}

async function loadBaseHistory(body, boot) {
  const incoming = Array.isArray(body?.chatHistory) ? body.chatHistory : []
  if (incoming.length) return incoming
  const stored = await boot.surfaceStore.getConversation(boot.userId, boot.threadSurfaceId).catch(() => [])
  return Array.isArray(stored) ? stored : []
}

/**
 * Intercept a bare "cancel" when background or scheduled work is waiting or
 * running, so it stops/discards deterministically whether Editions are on or
 * off and never lets a waiting result land when the turn ends.
 *
 * Returns true when handled; false lets the normal model turn run.
 */
export async function tryHandleBareCancelTurn({ body, boot, state, startedAt, turnId, ctx }) {
  if (boot.pinTurn || !isBareCancelMessage(boot.userMessage)) return false
  if (typeof ctx.jobRunner?.cancelPending !== 'function') return false

  const now = typeof ctx.clock === 'function' ? ctx.clock() : new Date()
  const result = await ctx.jobRunner.cancelPending({ surfaceId: boot.surfaceId, now })
  if (!result?.discarded) return false

  const reply = result.confirm || formatCancelConfirmation(result.jobs)
  const baseHistory = await loadBaseHistory(body, boot)
  let conversationPersisted = false
  if (!boot.voiceWork) {
    const persistHistory = [
      ...baseHistory.map(({ reacted: _reacted, ...row }) => row),
      { role: 'user', content: boot.userMessage, at: startedAt },
      { role: 'assistant', content: reply, at: Date.now(), turnId },
    ]
    await boot.surfaceStore.saveConversation(boot.userId, boot.threadSurfaceId, persistHistory)
    conversationPersisted = true
  }
  state.conversationPersisted = conversationPersisted
  state.effectiveHistory = baseHistory

  const journalRow = await boot.journal({
    ok: true,
    tools: [],
    rounds: 0,
    conversationPersisted,
    backgroundCancel: { discarded: result.discarded },
  })
  boot.sendTrace(journalRow, { reply, ok: true })
  state.sse.write({ type: 'content', content: reply })
  state.sse.write({ type: 'done', toolsUsed: [], conversationPersisted })
  return true
}
