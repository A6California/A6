import { describe, expect, it } from 'vitest'
import { DEFAULT_OPENROUTER_MODEL, DEFAULT_VISION_OPENROUTER_MODEL, isUsableModelId, resolveConversationModel, resolveLocalLlmTarget, resolveVisionModel } from './openaiCompatible.js'
import { emStatus, publicKeyStatus } from './keys.js'

describe('local model keys', () => {
  it('needs an OpenRouter key or a local URL; a leftover Gemini key is not enough', () => {
    expect(emStatus({ openrouter: '', baseUrl: '' })).toBe('needs-key')
    expect(emStatus({ openrouter: '', gemini: 'AIza-test', baseUrl: '' })).toBe('needs-key')
    expect(resolveLocalLlmTarget({ gemini: 'AIza-test' })).toEqual({ kind: 'none' })
  })

  it('prefers OpenRouter, then a local Ollama URL', () => {
    expect(resolveLocalLlmTarget({
      openrouter: 'sk-or',
      baseUrl: 'http://127.0.0.1:11434/v1',
    })).toMatchObject({ kind: 'openrouter', url: 'https://openrouter.ai/api/v1/chat/completions' })
    expect(resolveLocalLlmTarget({
      baseUrl: 'http://127.0.0.1:11434/v1',
    })).toMatchObject({
      kind: 'openai-compatible',
      url: 'http://127.0.0.1:11434/v1/chat/completions',
      model: 'llama3.2',
    })
  })

  it('publishes conversation and vision model names without leaking keys', () => {
    const status = publicKeyStatus({
      openrouter: 'sk-or-secret',
      baseUrl: '',
      preferredModel: 'anthropic/claude-sonnet-4',
      visionModel: 'google/gemini-2.5-pro',
    }, {})
    expect(status.muse).toBe('ready')
    expect(status.conversationModel).toBe('anthropic/claude-sonnet-4')
    expect(status.visionModel).toBe('google/gemini-2.5-pro')
    expect(status.resolvedConversationModel).toBe('anthropic/claude-sonnet-4')
    expect(status.resolvedVisionModel).toBe('google/gemini-2.5-pro')
    expect(JSON.stringify(status)).not.toMatch(/sk-or-secret/)
  })
})

describe('resolveConversationModel', () => {
  it('defaults an OpenRouter key to Gemini 3.8 Flash for talk and pictures', () => {
    expect(DEFAULT_OPENROUTER_MODEL).toBe('openai/gpt-6-luna')
    expect(DEFAULT_VISION_OPENROUTER_MODEL).toBe(DEFAULT_OPENROUTER_MODEL)
    expect(resolveConversationModel({ openrouter: 'sk-or-v1-x' }, {})).toBe(DEFAULT_OPENROUTER_MODEL)
    expect(resolveVisionModel({ openrouter: 'sk-or-v1-x' }, {})).toBe(DEFAULT_VISION_OPENROUTER_MODEL)
    expect(resolveConversationModel({}, {})).toBe(DEFAULT_OPENROUTER_MODEL)
  })

  it('keeps a saved preferred model over the default', () => {
    expect(resolveConversationModel(
      { openrouter: 'sk-or-v1-x', preferredModel: 'google/gemini-2.5-flash' },
      {},
    )).toBe('google/gemini-2.5-flash')
  })

  it('rejects product names that are not provider slugs', () => {
    expect(isUsableModelId('Muse')).toBe(false)
    expect(isUsableModelId('a6')).toBe(false)
    expect(isUsableModelId('HawkHill')).toBe(false)
    expect(isUsableModelId('google/gemini-2.5-flash')).toBe(true)
    expect(isUsableModelId('gemini-2.0-flash')).toBe(true)
  })

  it('ignores hosted MUSE_MODEL names such as Muse', () => {
    expect(
      resolveConversationModel(
        { openrouter: 'sk-or-v1-x' },
        { MUSE_MODEL: 'Muse', MUSE_V2_MODEL: 'Muse' },
      ),
    ).toBe(DEFAULT_OPENROUTER_MODEL)
  })

  it('replaces a bare Google AI id from older builds with the OpenRouter default', () => {
    expect(resolveConversationModel({ openrouter: 'sk-or', preferredModel: 'gemini-2.0-flash' }, {})).toBe(DEFAULT_OPENROUTER_MODEL)
    expect(resolveVisionModel({ openrouter: 'sk-or', visionModel: 'gemini-2.0-flash' }, {})).toBe(DEFAULT_VISION_OPENROUTER_MODEL)
    expect(resolveConversationModel({ baseUrl: 'http://127.0.0.1:11434/v1', preferredModel: 'llama3.2' }, {})).toBe('llama3.2')
  })

  it('uses a dedicated vision slug when set', () => {
    expect(resolveVisionModel({
      openrouter: 'sk-or',
      preferredModel: 'anthropic/claude-sonnet-4',
      visionModel: 'google/gemini-2.5-pro',
    }, {})).toBe('google/gemini-2.5-pro')
    expect(resolveVisionModel(
      { openrouter: 'sk-or' },
      { A6_DESCRIBE_IMAGE_MODEL: 'openai/gpt-4o' },
    )).toBe('openai/gpt-4o')
  })

  it('honors A6_MODEL when the preferred field is empty', () => {
    expect(
      resolveConversationModel(
        { openrouter: 'sk-or-v1-x' },
        { A6_MODEL: 'anthropic/claude-sonnet-4' },
      ),
    ).toBe('anthropic/claude-sonnet-4')
  })
})
