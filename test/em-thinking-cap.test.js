import { describe, expect, it } from 'vitest'
import { openRouterEmReasoning } from '../src/runtime/muse.js'

// A6-629: a model with no thinking setting spent 7,904 of its 8,000 tokens
// thinking about a long document and wrote no edit.
describe('Em thinking on OpenRouter', () => {
  it('caps thinking on a model the policy does not name', () => {
    expect(openRouterEmReasoning('google/gemini-4-neon', 'fast')).toEqual({ effort: 'low' })
    expect(openRouterEmReasoning('google/gemini-4-neon', 'deep_research')).toEqual({ effort: 'medium' })
  })

  it('keeps the setting the policy already gives a model', () => {
    expect(openRouterEmReasoning('google/gemini-3.8-flash', 'deep_research')).toEqual({ effort: 'high' })
    expect(openRouterEmReasoning('openai/gpt-5.6-terra', 'fast')).toEqual({ effort: 'low' })
  })

  it('keeps a model its own default', () => {
    expect(openRouterEmReasoning('anthropic/claude-sonnet-5', 'fast')).toEqual({ effort: 'medium' })
  })
})
