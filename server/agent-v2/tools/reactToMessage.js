/**
 * react_to_message — Put a small Em reaction glyph on the person's latest message.
 *
 * Em can choose from `up`, `heart`, `idea`, or `check` when a message genuinely
 * earns it. `done` stays runtime-only (added automatically when a board edit lands),
 * and `down` stays user-only.
 */
import { EM_REACTION_IDS, canEmGiveReaction } from '../../../shared/museReactions.js'

export const schema = Object.freeze({
  type: 'function',
  function: {
    name: 'react_to_message',
    description:
      'Put one small reaction glyph on the person\'s latest message (up = agree or good call, heart = love it or warm moment, idea = sharp idea or insight, check = confirmed or good to go). '
      + 'Use sparingly, only when their message genuinely earns it, never on routine asks and never to flatter. At most one per turn. '
      + 'Do not mention the reaction in chat, and do not use it for completed board edits (A6 adds the board checkmark automatically).',
    parameters: {
      type: 'object',
      properties: {
        reaction: {
          type: 'string',
          enum: [...EM_REACTION_IDS],
          description: 'Which glyph to place on their message: up, heart, idea, or check.',
        },
      },
      required: ['reaction'],
    },
  },
})

export async function handler(args, ctx = {}) {
  const reaction = typeof args?.reaction === 'string' ? args.reaction.trim().toLowerCase() : ''
  if (!canEmGiveReaction(reaction)) {
    return { ok: false, error: `reaction must be one of: ${EM_REACTION_IDS.join(', ')}` }
  }
  if (typeof ctx.recordEmReaction === 'function') {
    const recorded = ctx.recordEmReaction(reaction)
    if (!recorded?.ok) {
      return { ok: false, error: `reaction must be one of: ${EM_REACTION_IDS.join(', ')}` }
    }
    if (recorded.alreadySet) {
      return {
        ok: true,
        reaction: recorded.reaction,
        alreadySet: true,
        note: 'At most one reaction per turn; continue with your reply without mentioning the reaction.',
      }
    }
    return {
      ok: true,
      reaction: recorded.reaction,
      note: 'Reaction placed on their message. Continue with your reply without mentioning the reaction.',
    }
  }
  ctx.sseWriter?.write({ type: 'em_reaction', on: 'user', reaction })
  return {
    ok: true,
    reaction,
    note: 'Reaction placed on their message. Continue with your reply without mentioning the reaction.',
  }
}
