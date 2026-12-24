/**
 * Unified memory tool — consolidates save_memory + recall_memory.
 * action: "save" persists a fact, "recall" retrieves stored knowledge,
 * "forget" removes what the person asked to be forgotten.
 */

import { handler as handleSave } from './saveMemory.js'
import { handler as handleRecall } from './recallMemory.js'
import { handler as handleForget } from './forgetMemory.js'

export const schema = {
  type: 'function',
  function: {
    name: 'memory',
    description:
      'Save, recall or forget knowledge about the user. ' +
      'action "save" = remember something the user directly stated, requested, or confirmed (identity, preference, goal, reminder, note); do not save your own inference. ' +
      'action "recall" = deliberately search relationship memory and scoped work history. Pass `query` for the specific thing (a name, a Tuesday note). ' +
      'action "forget" = remove saved items when the person asks you to forget or delete something; pass `query` with the words of it ("team name"). It removes each matching item whole and returns what it removed, so save back any part that should stay. Never say something is forgotten unless this returned removed above 0. ' +
      'Do not use recall to inventory the live board — look at the scene.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['save', 'recall', 'forget'],
          description: 'save = store a memory. recall = retrieve memories. forget = remove memories.',
        },
        content: { type: 'string', description: 'What to remember (max 300 chars). Required for action "save".' },
        type: {
          type: 'string',
          enum: ['identity', 'preference', 'goal', 'reminder', 'note'],
          description: 'Memory type. Required for action "save". identity = who they are. preference = tastes. goal = objectives. reminder = a note to yourself for your next session; it is not timed and never reaches the person (for "remind me at 3", load the check-ins skill). note = agent working notes.',
        },
        query: {
          type: 'string',
          description: 'For action "recall": what to look up. Example: "Todd notes" or "pipeline from Tuesday". For action "forget": the words of what to forget, e.g. "team name".',
        },
        scope: {
          type: 'string',
          enum: ['relationship', 'current_surface', 'workspace', 'all', 'user', 'surface'],
          description: 'relationship = person-level facts; current_surface = this canvas; workspace = other surfaces; all = all three. user/surface are compatibility aliases.',
        },
      },
      required: ['action'],
    },
  },
}

export async function handler(args, ctx) {
  if (args.action === 'save') {
    if (!args.content?.trim()) return { error: 'content is required for action "save"' }
    if (!args.type) return { error: 'type is required for action "save"' }
    return handleSave({ content: args.content, type: args.type }, ctx)
  }
  if (args.action === 'recall') {
    if (!args.query?.trim()) return { error: 'query is required for action "recall"' }
    return handleRecall({ scope: args.scope || 'all', query: args.query }, ctx)
  }
  if (args.action === 'forget') return handleForget({ query: args.query }, ctx)
  return { error: `Unknown action: ${args.action}. Use "save", "recall" or "forget".` }
}
