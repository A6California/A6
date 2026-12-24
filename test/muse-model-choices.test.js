import { describe, expect, it } from 'vitest'
import {
  CONVERSATION_MODEL_CHOICES,
  CUSTOM_MODEL,
  DEEP_MODEL_CHOICES,
  RECOMMENDED_MODELS,
  VISION_MODEL_CHOICES,
  openAiModelChoices,
  selectValueForModel,
} from '../src/pages/museModelChoices.js'

describe('muse model choices', () => {
  it('keeps a listed slug on the select and treats unknown slugs as custom', () => {
    expect(selectValueForModel('', CONVERSATION_MODEL_CHOICES)).toBe('')
    expect(selectValueForModel('openai/gpt-6-luna', CONVERSATION_MODEL_CHOICES))
      .toBe('openai/gpt-6-luna')
    expect(selectValueForModel('my-local-qwen', VISION_MODEL_CHOICES)).toBe(CUSTOM_MODEL)
  })

  it('shows a saved model that left the list as custom, so it keeps working', () => {
    expect(selectValueForModel('openai/gpt-4o', CONVERSATION_MODEL_CHOICES)).toBe(CUSTOM_MODEL)
    expect(selectValueForModel('llama3.2', CONVERSATION_MODEL_CHOICES)).toBe(CUSTOM_MODEL)
    expect(selectValueForModel('google/gemini-2.5-pro', VISION_MODEL_CHOICES)).toBe(CUSTOM_MODEL)
  })

  it('tags one recommended model per menu, after the provider', () => {
    const tagged = (choices) => choices.filter((c) => c.label.endsWith(' · Recommended')).map((c) => c.value)
    expect(tagged(CONVERSATION_MODEL_CHOICES)).toEqual([RECOMMENDED_MODELS.conversation])
    expect(tagged(DEEP_MODEL_CHOICES)).toEqual([RECOMMENDED_MODELS.deep])
    expect(tagged(VISION_MODEL_CHOICES)).toEqual([RECOMMENDED_MODELS.vision])
  })

  it('keeps ChatGPT and OpenAI choices OpenAI-only even when the live model list is empty', () => {
    const emptyPlan = openAiModelChoices({ chatGpt: { models: [] } }, 'chatgpt')
    expect(emptyPlan.map((c) => c.value)).toEqual(['', 'gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', CUSTOM_MODEL])
    expect(emptyPlan[0].label).toBe('Default for my ChatGPT plan')

    const populatedPlan = openAiModelChoices({ chatGpt: { models: ['gpt-6.2-sol', 'whisper-1'] } }, 'chatgpt')
    expect(populatedPlan.map((c) => c.value)).toEqual(['', 'gpt-6.2-sol', CUSTOM_MODEL])

    const emptyKey = openAiModelChoices({ openAiModels: [] }, 'openai')
    expect(emptyKey[0].label).toBe('Default for my OpenAI key')
    expect(emptyKey.some((c) => /gemini|claude/i.test(`${c.value} ${c.label}`))).toBe(false)

    expect(openAiModelChoices({}, 'openrouter')).toBeNull()
  })
})
