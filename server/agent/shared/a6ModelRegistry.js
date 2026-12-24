/**
 * A6 centralized LLM model registry.
 *
 * Defaults are chosen from eval-backed fit per task role. Update this file when
 * rotating models (typically monthly); env vars override without a code change.
 *
 * Ops guide: docs/ai/MODEL_REGISTRY.md
 */

/** Bump when default OpenRouter slugs change (audit / deploy notes). */
export const A6_MODEL_REGISTRY_VERSION = '2026-07-21-watcher-v2'

/** OpenRouter retired some preview slugs; remap so stale .env values keep working. */
const DEPRECATED_OPENROUTER_MODELS = {
  'google/gemini-2.5-flash-preview-05-20': 'google/gemini-2.5-flash',
}

/**
 * @typedef {Object} A6ModelRoleConfig
 * @property {string[]} env - process.env keys, first non-empty wins
 * @property {string} default - OpenRouter model id
 * @property {string} [description]
 */

/** @type {Record<string, A6ModelRoleConfig>} */
export const A6_MODEL_ROLES = {
  conversation: {
    env: ['MUSE_MODEL'],
    default: 'anthropic/claude-sonnet-5',
    description: 'Em — primary conversation (reasoning + tools)',
  },
  vision: {
    env: ['VISION_MODEL', 'MUSE_MODEL'],
    default: 'anthropic/claude-sonnet-5',
    description: 'Multimodal turns (canvas screenshots, page images)',
  },
  execution: {
    env: ['CANVAS_MODEL'],
    default: 'google/gemini-3-flash-preview',
    description: 'Fast canvas tool execution',
  },
  budget: {
    env: ['MUSE_BUDGET_MODEL'],
    default: 'openai/gpt-4o-mini',
    description: 'Low-cost simple tasks',
  },
  memory: {
    env: ['MUSE_MEMORY_MODEL', 'MUSE_MODEL'],
    default: 'google/gemini-2.5-flash',
    description: 'Memory consolidation and turn processing',
  },
  watcher: {
    env: ['MUSE_WATCHER_MODEL', 'MUSE_MEMORY_MODEL', 'MUSE_MODEL'],
    default: 'google/gemini-3-flash-preview',
    description: 'Co-thinking presence watcher digest narration',
  },
  watcherVision: {
    env: ['MUSE_WATCHER_VISION_MODEL'],
    default: 'anthropic/claude-sonnet-5',
    description: 'Watcher when changed images need multimodal reasoning',
  },
  judge: {
    env: ['MUSE_WATCHER_JUDGE_MODEL', 'MUSE_MEMORY_MODEL', 'MUSE_MODEL'],
    default: 'google/gemini-2.5-flash',
    description: 'Memory craft / eval judge',
  },
  critic: {
    env: ['MUSE_CRITIC_MODEL'],
    default: 'google/gemini-3-flash-preview',
    description: 'Outcome critic — checks a turn produced the kind of thing asked for',
  },
  emV2: {
    env: ['MUSE_V2_MODEL', 'MUSE_MODEL'],
    default: 'anthropic/claude-sonnet-5',
    description: 'Em agent loop',
  },
  jobSynth: {
    env: ['MUSE_JOB_SYNTH_MODEL', 'MUSE_MEMORY_MODEL'],
    default: 'anthropic/claude-haiku-4.5',
    description: 'Durable job section JSON synthesis',
  },
  researchSearch: {
    env: ['MUSE_V2_RESEARCH_SEARCH_MODEL'],
    default: 'google/gemini-3-flash-preview',
    description: 'Research gather — web search',
  },
  researchExtract: {
    env: ['MUSE_V2_RESEARCH_EXTRACT_MODEL'],
    default: 'google/gemini-3-flash-preview',
    description: 'Research gather — key point extraction',
  },
  researchWrite: {
    env: ['MUSE_V2_RESEARCH_WRITE_MODEL', 'MUSE_V2_RESEARCH_SYNTH_MODEL'],
    default: 'anthropic/claude-sonnet-5',
    description: 'Research long-form HTML synthesis',
  },
  imagePrimary: {
    env: ['IMAGE_MODEL_PRIMARY'],
    default: 'openai/gpt-5.4-image-2',
    description: 'Canvas image generation — primary (ChatGPT Image)',
  },
  imageSecondary: {
    env: ['IMAGE_MODEL_SECONDARY'],
    default: 'openai/gpt-5-image',
    description: 'Canvas image generation — secondary',
  },
  imageFallback: {
    env: ['IMAGE_MODEL_FALLBACK'],
    default: 'google/gemini-3.1-flash-image-preview',
    description: 'Canvas image generation — Gemini fallback',
  },
  imageIllustration: {
    env: ['A6_ILLUSTRATION_MODEL'],
    default: 'google/gemini-nano-banana-2.1',
    description: 'Spot illustrations in a saved style — fast and cheap enough for a set per page series',
  },
  imageIllustrationFallback: {
    env: ['A6_ILLUSTRATION_FALLBACK_MODEL'],
    default: 'google/gemini-3.1-flash-image',
    description: 'Spot illustrations — fallback when the primary illustration model fails',
  },
  grounding: {
    env: ['A6_GROUNDING_MODEL'],
    default: 'google/gemini-3-flash-preview',
    description: 'find_image_visual_anchors — Gemini 0-1000 bounding-box grounding',
  },
  imageDescribe: {
    env: ['A6_DESCRIBE_IMAGE_MODEL'],
    default: 'google/gemini-3-flash-preview',
    description:
      'Background image caption/OCR (visualSummary), see_image, find_image_visual_anchors OpenRouter fallback — fast vision',
  },
  styleRead: {
    env: ['A6_STYLE_READ_MODEL'],
    default: 'anthropic/claude-sonnet-5.5',
    description: 'Read a visual style card from reference images — design judgment, runs once per style',
  },
  visualVerify: {
    env: ['MUSE_FAST_VISUAL_MODEL'],
    default: 'google/gemini-2.5-flash-lite',
    description: 'Fast targeted rendered confirmation for visible canvas claims',
  },
  visualDiagnose: {
    env: ['MUSE_VISUAL_DIAGNOSTIC_MODEL'],
    default: 'google/gemini-3-flash-preview',
    description: 'Escalated visual diagnosis when a focused rendered check is uncertain',
  },
}

/** Models that accept image input on the Thought Partner path (OpenRouter). */
export const VISION_CAPABLE_MODEL_IDS = new Set([
  'anthropic/claude-sonnet-4.5',
  'anthropic/claude-sonnet-4.6',
  'anthropic/claude-sonnet-5',
  'anthropic/claude-sonnet-5.5',
  'anthropic/claude-opus-4.5',
  'anthropic/claude-haiku-4.5',
  'google/gemini-3-pro-preview',
  'google/gemini-3-flash-preview',
  'google/gemini-3.6-flash',
  'google/gemini-3.8-flash',
  'google/gemini-4-hydrogen',
  'openai/gpt-5.2',
  'openai/gpt-5.4',
  'openai/gpt-5.6-sol',
  'openai/gpt-5.6-terra',
  'openai/gpt-5.6-luna',
  'openai/gpt-6-luna',
  'openai/gpt-6.1-terra',
  'openai/gpt-6.2-sol',
  'openai/o3',
  'x-ai/grok-4.5',
  'moonshotai/kimi-k2.5',
])

/**
 * @param {string} slug
 * @returns {string}
 */
export function remapDeprecatedOpenRouterModel(slug) {
  return DEPRECATED_OPENROUTER_MODELS[slug] || slug
}

/**
 * Resolve the OpenRouter model id for a registry role.
 * @param {string} role - key of A6_MODEL_ROLES
 * @returns {string}
 */
export function resolveA6Model(role) {
  const config = A6_MODEL_ROLES[role] || A6_MODEL_ROLES.conversation
  for (const key of config.env) {
    const value = process.env[key]
    if (typeof value === 'string' && value.trim()) {
      return remapDeprecatedOpenRouterModel(value.trim())
    }
  }
  return config.default
}

function parseUserIds(value) {
  return new Set(String(value || '')
    .split(',')
    .map(id => id.trim())
    .filter(Boolean))
}

/** Resolve a request-scoped Em V2 trial model without changing other users. */
export function resolveEmV2ModelForUser({
  userId,
  baseModel = resolveA6Model('emV2'),
  trialModel = process.env.MUSE_V2_TRIAL_MODEL,
  trialUserIds = process.env.MUSE_V2_TRIAL_MODEL_USER_IDS,
} = {}) {
  if (userId && typeof trialModel === 'string' && trialModel.trim() &&
      parseUserIds(trialUserIds).has(String(userId).trim())) {
    return remapDeprecatedOpenRouterModel(trialModel.trim())
  }
  return baseModel
}

/**
 * @param {string} modelId
 * @returns {boolean}
 */
export function supportsVision(modelId) {
  return Boolean(modelId && VISION_CAPABLE_MODEL_IDS.has(modelId))
}

/**
 * Snapshot of resolved models for logging / health checks.
 * @returns {Record<string, string>}
 */
export function getResolvedA6Models() {
  return Object.fromEntries(
    Object.keys(A6_MODEL_ROLES).map((role) => [role, resolveA6Model(role)]),
  )
}
