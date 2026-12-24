import { describe, expect, it } from 'vitest'
import { buildChatRequestParams, wrapChatSendRequest } from '../server/agent/shared/openRouterClient.js'

describe('OpenRouter SDK v1 request shape', () => {
  it('wraps completion fields under chatRequest', () => {
    const params = buildChatRequestParams({
      model: 'google/gemini-2.5-flash',
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0.7,
      maxTokens: 8000,
    })
    const streamed = wrapChatSendRequest(params, { stream: true })
    expect(streamed.chatRequest.model).toBe('google/gemini-2.5-flash')
    expect(streamed.chatRequest.messages).toEqual([{ role: 'user', content: 'hi' }])
    expect(streamed.chatRequest.stream).toBe(true)
    expect(streamed.model).toBeUndefined()
  })
})
