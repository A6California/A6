/**
 * Em asks for product feedback now and then, in conversation.
 *
 * Rules, so it never nags:
 *   - only at a natural pause: a turn where a board change already landed;
 *   - at most once a week (across boards), and never twice in a turn;
 *   - one short, specific question, easy to ignore;
 *   - on the next turn, if the person answered, Em logs it with log_feedback.
 *
 * State lives in app-data KV (`feedback-checkin:<userId>`). Off by default; `A6_FEEDBACK_CHECKIN=1` turns it on.
 */

export const CHECKIN_EVERY_MS = 7 * 24 * 60 * 60 * 1000
/** How long an unanswered question stays "asked" for the next turn. */
export const ANSWER_WINDOW_MS = 24 * 60 * 60 * 1000

export const CHECKIN_NOTE = [
  '(Feedback check-in, at most once a week. If this turn finishes what they asked, you may end your reply',
  'with one short, specific question about how you did on it. Name something concrete from this work, for',
  'example what you should have understood sooner. One question, no rating scale, no apology. Skip it if the',
  'work is not done or the moment is wrong.)',
].join(' ')

export const ANSWER_NOTE = [
  '(Last time you asked them for feedback on your work. If this message answers that, call log_feedback with',
  'their words as the note and the verdict their tone gives (if log_feedback is not in your tools, load the',
  'feedback-and-bugs skill first), then thank them in one short line before going on.',
  'If it does not answer it, let it go and do not ask again.)',
].join(' ')

/**
 * Puts a note ahead of the person's message, in the same turn. A note that
 * trails the message is read by some models as the message itself: they
 * answer the note and drop the ask.
 */
export function leadUserMessageWith(messages, note) {
  const last = Array.isArray(messages) ? messages[messages.length - 1] : null
  if (!note || last?.role !== 'user') return false
  if (typeof last.content === 'string') {
    last.content = `${note}\n\n${last.content}`
    return true
  }
  const text = Array.isArray(last.content) ? last.content.find((part) => part?.type === 'text' && typeof part.text === 'string') : null
  if (!text) return false
  text.text = `${note}\n\n${text.text}`
  return true
}

function stateKey(userId) {
  return `feedback-checkin:${userId || 'local'}`
}

export function feedbackCheckinEnabled(env = process.env) {
  return String(env?.A6_FEEDBACK_CHECKIN ?? '0') === '1'
}

/**
 * One turn's check-in. `answerNote()` once at the start; `offerNote(landed)`
 * on later rounds returns the question note at most once.
 */
export async function startFeedbackCheckin({ kv, userId = 'local', now = () => Date.now(), enabled = true } = {}) {
  const key = stateKey(userId)
  const read = async () => {
    try {
      const value = await kv.get(key)
      return value && typeof value === 'object' ? value : {}
    } catch {
      return {}
    }
  }
  const write = (value) => kv.set(key, value).catch(() => null)
  const state = enabled ? await read() : {}
  let offered = false
  let answered = false

  return {
    /** For the first round: Em asked last turn, so this message may be the answer. */
    async answerNote() {
      if (!enabled || answered) return null
      answered = true
      const askedAt = Number(state.askedAt) || 0
      if (!state.awaitingAnswer || !askedAt || now() - askedAt > ANSWER_WINDOW_MS) return null
      await write({ ...state, awaitingAnswer: false })
      return ANSWER_NOTE
    },
    /** For later rounds, once a board change has landed this turn. */
    async offerNote(landed) {
      if (!enabled || offered || !landed) return null
      const askedAt = Number(state.askedAt) || 0
      if (askedAt && now() - askedAt < CHECKIN_EVERY_MS) return null
      offered = true
      await write({ askedAt: now(), awaitingAnswer: true })
      return CHECKIN_NOTE
    },
  }
}
