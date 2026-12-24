import { describe, expect, it } from 'vitest'
import { emReasoningFor } from '../src/runtime/em-turn-llm.js'
import { freshOpenAiKeyModels } from '../src/runtime/byok/openai-key.js'

const onOpenAi = { kind: 'chatgpt' }
const json = (payload, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })

describe('model and effort on OpenAI, picked from what the account has', () => {
  it('sends the thinking effort to any reasoning GPT, not only Terra', () => {
    for (const model of ['gpt-6.1-terra', 'gpt-6.2-sol', 'o4-mini']) {
      expect(emReasoningFor(onOpenAi, model, 'fast')).toEqual({ effort: 'low' })
      expect(emReasoningFor(onOpenAi, model, 'deliberate')).toEqual({ effort: 'medium' })
      expect(emReasoningFor(onOpenAi, model, 'deep_research')).toEqual({ effort: 'high' })
    }
    // An older chat model refuses the setting, so none is sent.
    expect(emReasoningFor(onOpenAi, 'gpt-4o', 'deep_research')).toBeUndefined()
  })

  it('asks OpenAI again for the key\'s models, and keeps the saved list when it cannot', async () => {
    let calls = 0
    const listing = async () => { calls += 1; return json({ data: [{ id: 'gpt-6.1-terra' }, { id: 'gpt-6.2-terra' }] }) }
    const key = 'sk-proj-fresh-test'
    expect(await freshOpenAiKeyModels(key, ['gpt-6.1-terra'], listing, 1_000)).toEqual(['gpt-6.1-terra', 'gpt-6.2-terra'])
    // Within six hours the answer is reused.
    expect(await freshOpenAiKeyModels(key, ['gpt-6.1-terra'], listing, 2_000)).toEqual(['gpt-6.1-terra', 'gpt-6.2-terra'])
    expect(calls).toBe(1)

    const offline = async () => json({ error: { message: 'down' } }, 503)
    expect(await freshOpenAiKeyModels('sk-proj-offline-test', ['gpt-6.1-terra'], offline, 1_000)).toEqual(['gpt-6.1-terra'])
  })
})
