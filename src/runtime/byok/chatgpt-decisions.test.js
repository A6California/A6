import { describe, expect, it, vi } from 'vitest'
import { OPENAI_DECISIONS_URL, buildDecisionsBody, createChatGptDecider, parseDecisionsResponse } from './chatgpt-decisions.js'
import { considerEffortUpgrade } from '../../../server/agent-v2/preflight/jevShadow.js'

const turn = { text: 'Compare these three pricing options and tell me the trade-offs', selectionCount: 3, selectionTypes: ['note'] }
const target = { kind: 'chatgpt', url: 'https://api.openai.com/v1/responses', apiKey: 'at-plan', model: 'gpt-plan-mini' }
const answers = [
  { name: 'intent', choice: 'informational', confidence: 0.91 },
  { name: 'skill', choice: 'none', confidence: 0.9 },
  { name: 'effort', choice: 'deliberate', confidence: 0.84, probabilities: [{ value: 'deliberate', probability: 0.84 }, { value: 'fast', probability: 0.16 }] },
  { name: 'board', choice: 'none', confidence: 0.8, probabilities: { none: 0.8, change: 0.2 } },
]
const json = (status, body) => new Response(JSON.stringify(body), { status })
const planStream = (text) => new Response(
  [{ type: 'response.output_text.delta', delta: text }, { type: 'response.completed', response: {} }].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
  { status: 200 },
)

describe('the turn decision on a ChatGPT sign-in', () => {
  it('asks OpenAI\'s decision model Jev\'s questions as choices', () => {
    const body = buildDecisionsBody(turn)
    expect(body.model).toBe('gpt-6-luna')
    expect(body.input).toContain('pricing options')
    expect(body.questions.map((question) => question.name)).toEqual(expect.arrayContaining(['intent', 'skill', 'effort', 'board']))
    const effort = body.questions.find((question) => question.name === 'effort')
    expect(effort).toMatchObject({ type: 'choice', instructions: expect.any(String) })
    expect(effort.choices.map((choice) => choice.value)).toEqual(expect.arrayContaining(['fast', 'deliberate', 'deep_research']))
    expect(effort.choices.every((choice) => typeof choice.description === 'string' && choice.description)).toBe(true)
  })

  it('reads the answer the way the loop reads Jev', async () => {
    const calls = []
    const classify = createChatGptDecider(target)
    const result = await classify(turn, { fetchImpl: async (url, init) => { calls.push({ url, auth: init.headers.Authorization }); return json(200, { answers }) } })
    expect(calls).toEqual([{ url: OPENAI_DECISIONS_URL, auth: 'Bearer at-plan' }])
    expect(result).toMatchObject({
      via: 'decisions', intent: 'informational', effort: 'deliberate', board: 'none',
      confidence: { effort: 0.84, board: 0.8 },
      probabilities: { effort: { deliberate: 0.84, fast: 0.16 }, board: { none: 0.8, change: 0.2 } },
    })
    expect(considerEffortUpgrade('fast', result)).toMatchObject({ effort: 'deliberate', applied: true })
    expect(parseDecisionsResponse({})).toEqual({ error: 'Decisions response had no answers' })
  })

  it('falls back to the small GPT when the plan is refused, and does not ask again', async () => {
    const urls = []
    const fetchImpl = async (url) => {
      urls.push(String(url))
      if (String(url) === OPENAI_DECISIONS_URL) return json(403, { error: { code: 'subscription_sharing_route_not_supported' } })
      return planStream(JSON.stringify({ answers: { effort: { choice: 'deliberate', confidence: 0.8 } } }))
    }
    const remember = { decisionsRefused: false }
    const classify = createChatGptDecider(target, remember)
    expect(await classify(turn, { fetchImpl })).toMatchObject({ via: 'responses', effort: 'deliberate' })
    expect(remember.decisionsRefused).toBe(true)
    expect(await classify(turn, { fetchImpl })).toMatchObject({ via: 'responses' })
    expect(urls).toEqual([OPENAI_DECISIONS_URL, target.url, target.url])
  })

  it('tries the decision model once more after a passing failure, then stops asking', async () => {
    const remember = { decisionsRefused: false }
    const classify = createChatGptDecider(target, remember)
    const urls = []
    const fetchImpl = async (url) => {
      urls.push(String(url))
      return String(url) === OPENAI_DECISIONS_URL
        ? json(503, {})
        : planStream(JSON.stringify({ answers: { effort: { choice: 'fast', confidence: 0.9 } } }))
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await classify(turn, { fetchImpl })).toMatchObject({ via: 'responses', effort: 'fast' })
    expect(remember.decisionsRefused).toBe(false)
    await classify(turn, { fetchImpl })
    expect(remember.decisionsRefused).toBe(true)
    await classify(turn, { fetchImpl })
    expect(urls.filter((url) => url === OPENAI_DECISIONS_URL)).toHaveLength(2)
    expect(warn.mock.calls[0][0]).toMatch(/\[chatgpt-plan\] turn decision via Decisions API \(gpt-6-luna\) failed: 503/)
    warn.mockRestore()
  })

  it('asks nobody when the plan has no small model and the decision model is closed', async () => {
    const urls = []
    const fetchImpl = async (url) => { urls.push(String(url)); return json(401, { error: { message: 'Unauthorized', type: 'rejected_by_access_enforcement' } }) }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const classify = createChatGptDecider({ ...target, model: '' })
    expect(await classify(turn, { fetchImpl })).toMatchObject({ error: expect.stringMatching(/no fast decision model/) })
    expect(await classify(turn, { fetchImpl })).toMatchObject({ error: expect.any(String) })
    // One refused try for the run, and no full-size GPT call per message.
    expect(urls).toEqual([OPENAI_DECISIONS_URL])
    expect(warn.mock.calls[0][0]).not.toMatch(/\n/)
    warn.mockRestore()
  })

  it('asks the small GPT for JSON in a message, where OpenAI looks for the word', async () => {
    let sent = null
    const fetchImpl = async (url, init) => {
      if (String(url) === OPENAI_DECISIONS_URL) return json(403, {})
      sent = JSON.parse(init.body)
      return planStream(JSON.stringify({ answers: { effort: { choice: 'fast', confidence: 0.9 } } }))
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await createChatGptDecider(target)(turn, { fetchImpl })
    warn.mockRestore()
    expect(sent.text).toEqual({ format: { type: 'json_object' } })
    expect(JSON.stringify(sent.input)).toMatch(/json/i)
  })
})
