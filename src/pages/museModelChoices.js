export const CUSTOM_MODEL = '__custom__'

// Current models only, named without a provider: the account picked under
// "Em runs on" decides where they run (see the note above the Models menus).
// Anything else, older ones included, still works through
// Custom model: a saved slug that is not listed shows there (selectValueForModel).
const LISTED_MODELS = [
  { value: '', label: 'Default for my sign-in or key' },
  { value: 'openai/gpt-6-luna', label: 'GPT-6 Luna' },
  { value: 'openai/gpt-6.1-terra', label: 'GPT-6.1 Terra' },
  { value: 'openai/gpt-6.2-sol', label: 'GPT-6.2 Sol' },
  { value: 'google/gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
  { value: 'anthropic/claude-sonnet-5.5', label: 'Claude Sonnet 5.5' },
  { value: CUSTOM_MODEL, label: 'Custom model…' },
]

// The pick per menu, from Espen's real use (2026-12-07). Only a tag: the
// defaults stay as they are (src/runtime/openaiCompatible.js).
export const RECOMMENDED_MODELS = {
  conversation: 'openai/gpt-6.1-terra',
  deep: 'openai/gpt-6.2-sol',
  vision: 'openai/gpt-6-luna',
}

// modelLabel() in EmSettings drops it again for the "Thinking with" line.
const RECOMMENDED_TAG = ' · Recommended'

function withRecommended(value) {
  return LISTED_MODELS.map((choice) => (
    choice.value === value ? { ...choice, label: `${choice.label}${RECOMMENDED_TAG}` } : choice
  ))
}

export const CONVERSATION_MODEL_CHOICES = withRecommended(RECOMMENDED_MODELS.conversation)
export const DEEP_MODEL_CHOICES = withRecommended(RECOMMENDED_MODELS.deep)
export const VISION_MODEL_CHOICES = withRecommended(RECOMMENDED_MODELS.vision)

const OPENAI_FALLBACK_MODELS = LISTED_MODELS
  .filter((choice) => choice.value.startsWith('openai/'))
  .map((choice) => ({ value: choice.value.replace(/^openai\//, ''), label: choice.label }))

/**
 * On a ChatGPT plan the model lists offer the account's own models, not
 * OpenRouter's; on an OpenAI key, the key's models. When OpenAI's list is
 * empty (offline or older session), fall back to OpenAI-only GPT choices so
 * non-OpenAI models (Gemini, Claude) are never offered. Null keeps OpenRouter's list.
 */
/** Filtered OpenAI/ChatGPT model ids for the active provider, or null for non-OpenAI providers. */
export function openAiModelIds(status, provider) {
  if (provider !== 'chatgpt' && provider !== 'openai') return null
  const raw = provider === 'openai' ? status?.openAiModels : status?.chatGpt?.models
  return (raw || []).filter((id) => /^(gpt-|chatgpt-|o[1-9])/i.test(id))
}

export function buildOpenAiModelChoices(provider, listedIds) {
  if (provider !== 'chatgpt' && provider !== 'openai') return null
  const choices = listedIds?.length
    ? listedIds.map((id) => ({ value: id, label: id }))
    : OPENAI_FALLBACK_MODELS
  const label = provider === 'openai' ? 'OpenAI key' : 'ChatGPT plan'
  return [
    { value: '', label: `Default for my ${label}` },
    ...choices,
    { value: CUSTOM_MODEL, label: 'Custom model…' },
  ]
}

export function openAiModelChoices(status, provider) {
  const listed = openAiModelIds(status, provider)
  if (!listed) return null
  return buildOpenAiModelChoices(provider, listed)
}

export function selectValueForModel(saved, choices) {
  const value = String(saved || '')
  if (!value) return ''
  if (choices.some((choice) => choice.value === value)) return value
  return CUSTOM_MODEL
}
