/**
 * recall_memory — deliberate Connect over relationship and scoped work context.
 */

import { createLivingWork, CONNECT_TOP_N } from '../living-work/index.js'

export const RECALL_TOP_N = CONNECT_TOP_N

export const schema = {
  type: 'function',
  function: {
    name: 'recall_memory',
    description:
      'Deliberately search relationship memory and scoped work history. ' +
      'Pass `query` with the specific thing you need (a name, a Tuesday note, a project). ' +
      'Cross-surface matches include surface and time provenance. Historical results are not proof of current board contents; read the target canvas for that.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'What to look up. Required for a useful search. Example: "Todd notes" or "pipeline from Tuesday".',
        },
        scope: {
          type: 'string',
          enum: ['relationship', 'current_surface', 'workspace', 'all', 'user', 'surface'],
          description: 'relationship = person-level facts. current_surface = this canvas history. workspace = other surfaces. all = all three. user/surface are compatibility aliases.',
        },
      },
      required: ['query'],
    },
  },
}

export async function handler(args, ctx) {
  const livingWork = ctx.livingWork || createLivingWork({ surfaceStore: ctx.surfaceStore })
  return livingWork.connectWork({
    userId: ctx.userId,
    surfaceId: ctx.surfaceId,
    query: args.query,
    scope: args.scope || 'all',
    limit: RECALL_TOP_N,
  })
}
