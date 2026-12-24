/**
 * Tracks Em's reactions on the user's message during one turn.
 *
 * Em may actively place at most one expressive glyph (`up`, `heart`, `idea`,
 * `check`) via `react_to_message`, which broadcasts live over SSE immediately.
 * At turn end, `finish({ landed, latestIsFolded })` adds `done` when a board
 * change landed, emits `done` over SSE, and returns
 * `{ rowFields, latestFields, emitEnd }`.
 */
import { canEmGiveReaction, normalizeReactions } from '../../shared/museReactions.js'

export function createEmTurnReactions({ sse } = {}) {
  let chosen = null

  function record(rawId) {
    const id = typeof rawId === 'string' ? rawId.trim().toLowerCase() : ''
    if (!canEmGiveReaction(id)) return { ok: false, reaction: null }
    if (chosen) return { ok: true, reaction: chosen, alreadySet: true }
    chosen = id
    sse?.write({ type: 'em_reaction', on: 'user', reaction: id })
    return { ok: true, reaction: id, alreadySet: false }
  }

  /**
   * `latestIsFolded`: the person sent a message mid-turn that Em read. The
   * `done` mark then goes on that latest message (`latestFields`), since Em
   * acted on it; the glyph Em chose stays on the message that started the turn.
   */
  function finish({ landed = false, latestIsFolded = false } = {}) {
    const glyph = chosen ? [{ id: chosen, by: 'em' }] : []
    const done = landed ? [{ id: 'done', by: 'em' }] : []
    const reactions = normalizeReactions(latestIsFolded ? glyph : [...glyph, ...done])
    const latest = normalizeReactions(latestIsFolded ? done : [])
    return {
      rowFields: reactions.length ? { reactions } : {},
      latestFields: latest.length ? { reactions: latest } : {},
      emitEnd: () => {
        if (landed) sse?.write({ type: 'em_reaction', on: 'user', reaction: 'done' })
      },
    }
  }

  return { record, finish }
}
