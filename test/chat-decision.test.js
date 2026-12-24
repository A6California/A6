import { describe, expect, it } from 'vitest'
import { buildChatDecisionMessages, classifyWithChatModel, parseChatDecision } from '../server/agent-v2/preflight/chatDecision.js'
import { considerEffortUpgrade, jevAllowsElsewhere, startJevShadow } from '../server/agent-v2/preflight/jevShadow.js'

const turn = { text: 'Compare these three pricing options and tell me the trade-offs', selectionCount: 3, selectionTypes: ['note'] }
const answers = {
  intent: { choice: 'informational', confidence: 0.9 },
  skill: { choice: 'none', confidence: 0.9 },
  effort: { choice: 'deliberate', confidence: 0.85 },
  board: { choice: 'none', confidence: 0.8 },
}
const reply = (content, status = 200) => new Response(JSON.stringify(
  status === 200 ? { choices: [{ message: { content } }] } : { error: { message: content } },
), { status })

describe('turn decisions from a chat model', () => {
  it('asks the decision model\'s questions and wants JSON back', () => {
    const [system, user] = buildChatDecisionMessages(turn)
    for (const word of ['JSON', 'intent', 'skill', 'effort', 'board', 'confidence']) expect(system.content).toContain(word)
    expect(user.content).toContain('pricing options')
  })

  it('asks only the questions it is told to', () => {
    const [system] = buildChatDecisionMessages(turn, { only: ['effort', 'board'] })
    const asked = JSON.parse(system.content.split('Questions: ')[1])
    expect(Object.keys(asked).sort()).toEqual(['board', 'effort'])
    expect(system.content.length).toBeLessThan(buildChatDecisionMessages(turn)[0].content.length)
  })

  it('reads the answer in the shape the loop already uses', async () => {
    const sent = []
    const fetchImpl = async (url, init) => {
      sent.push({ url, auth: init.headers.Authorization, body: JSON.parse(init.body) })
      return reply(JSON.stringify({ answers }))
    }
    const result = await classifyWithChatModel(turn, { url: 'https://provider.test/v1/chat/completions', apiKey: 'sk-user', model: 'small', fetchImpl })
    expect(result).toMatchObject({ intent: 'informational', effort: 'deliberate', board: 'none', confidence: { effort: 0.85, board: 0.8 } })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ url: 'https://provider.test/v1/chat/completions', auth: 'Bearer sk-user' })
    expect(sent[0].body).toMatchObject({ model: 'small', response_format: { type: 'json_object' }, reasoning_effort: 'none' })
    // The loop treats it as it treats Jev: raise effort, never lower.
    expect(considerEffortUpgrade('fast', result)).toMatchObject({ effort: 'deliberate', applied: true })
    expect(jevAllowsElsewhere(result).share).toBe(true)
  })

  it('retries once without the thinking setting when the model rejects it', async () => {
    const bodies = []
    const fetchImpl = async (_url, init) => {
      bodies.push(JSON.parse(init.body))
      return bodies.length === 1 ? reply('Unsupported value: reasoning_effort', 400) : reply(JSON.stringify(answers))
    }
    const result = await classifyWithChatModel(turn, { url: 'https://provider.test', apiKey: 'k', model: 'small', fetchImpl })
    expect(bodies).toHaveLength(2)
    expect(bodies[1]).not.toHaveProperty('reasoning_effort')
    expect(result.effort).toBe('deliberate')
  })

  it('keeps the keyword decision when the answer is not JSON or has no confidence', () => {
    expect(parseChatDecision({ choices: [{ message: { content: 'sorry' } }] })).toEqual({ error: 'Decision model did not return JSON' })
    const unsure = parseChatDecision({ choices: [{ message: { content: JSON.stringify({ answers: { effort: { choice: 'deep_research' } } }) } }] })
    expect(considerEffortUpgrade('fast', unsure)).toMatchObject({ effort: 'fast', applied: false, reason: 'abstain' })
  })

  it('runs in place of Jev when the host passes it', async () => {
    const handle = startJevShadow({
      ...turn, apiKey: 'sk-user', env: {},
      classify: (state, options) => classifyWithChatModel(state, { ...options, url: 'https://provider.test', model: 'small' }),
      fetchImpl: async () => reply(JSON.stringify({ answers })),
    })
    expect(handle.enabled).toBe(true)
    expect(await handle.promise).toMatchObject({ effort: 'deliberate' })
  })
})
