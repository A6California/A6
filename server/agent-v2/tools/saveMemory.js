/**
 * save_memory — Store knowledge about the user across sessions.
 *
 * Persists to Vercel KV via surfaceStore. Identity and preference saves are
 * explicit relationship inputs; goals, reminders, and notes retain their own
 * narrower prompt/tool semantics.
 *
 * Types (aligned with prompt builder):
 *   - identity: who they are, what they do, their name, role, company
 *   - preference: design/workflow preferences, tastes, working style
 *   - goal: what they're working toward, objectives, priorities
 *   - reminder: self-assigned task for next session (proactive boot)
 *   - note: working notes the agent writes for itself
 */

const IMPORTANCE = {
  identity: 0.9,
  preference: 0.8,
  goal: 0.85,
  reminder: 0.7,
  note: 0.4,
}

export const schema = {
  type: 'function',
  function: {
    name: 'save_memory',
    description: 'Remember something the user directly stated, requested, or confirmed. Do not use this tool for your own inference; background turn processing handles inferred candidates. Choose the right type so it is recalled in the right way.',
    parameters: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description: 'What to remember (max 300 chars)',
        },
        type: {
          type: 'string',
          enum: ['identity', 'preference', 'goal', 'reminder', 'note'],
          description: 'identity = who they are (name, role, company). preference = tastes, working style. goal = what they are working toward. reminder = task for next session. note = working notes for yourself.',
        },
      },
      required: ['content', 'type'],
    },
  },
}

export async function handler(args, ctx) {
  const { content, type } = args
  const trimmed = content.slice(0, 300)

  await ctx.surfaceStore.saveFact(ctx.userId, {
    content: trimmed,
    type,
    importance: IMPORTANCE[type] ?? 0.5,
    source: 'explicit_tool',
  })

  ctx.sseWriter?.write({ type: 'memory_saved', memoryType: type, content: trimmed })

  return { saved: true, type }
}
