import { supportsVision } from '../../server/agent/shared/a6ModelRegistry.js'

const MODELS_URL = 'https://openrouter.ai/api/v1/models'
const CACHE_MS = 5 * 60_000
const RETRY_MS = 30_000
// No credentials or board content: this is OpenRouter's public model catalogue.
// Separate injected transports also keep test catalogues isolated.
const catalogues = new WeakMap()

/**
 * The static registry is a compatibility baseline, not an exclusive allowlist.
 * Discover unrecognized models from provider metadata; cache both vision and
 * text-only results and coalesce concurrent lookups. A failed refresh preserves
 * the last successful catalogue and retries later.
 */
export async function modelAcceptsImages(modelId, { fetchImpl = fetch, now = Date.now, timeoutMs = 1500 } = {}) {
  if (!modelId) return false
  let state = catalogues.get(fetchImpl)
  if (!state) {
    state = { models: new Map(), refreshAt: 0, pending: null }
    catalogues.set(fetchImpl, state)
  }
  const fallback = () => state.models.get(modelId) ?? supportsVision(modelId)
  if (now() < state.refreshAt) return fallback()
  // Known models work immediately, including when offline. No discovery is
  // necessary until someone chooses a model outside the compatibility list.
  if (!state.models.has(modelId) && supportsVision(modelId)) return true
  if (!state.pending) {
    state.pending = (async () => {
      try {
        const response = await fetchImpl(MODELS_URL, { signal: AbortSignal.timeout(timeoutMs) })
        if (!response.ok) throw new Error('Model catalogue unavailable')
        const body = await response.json()
        if (!Array.isArray(body?.data)) throw new Error('Invalid model catalogue')
        const models = new Map()
        for (const model of body.data) {
          const modalities = model?.architecture?.input_modalities
          if (typeof model?.id !== 'string' || !Array.isArray(modalities)) continue
          models.set(model.id, modalities.includes('image'))
        }
        state.models = models
        state.refreshAt = now() + CACHE_MS
      } catch {
        state.refreshAt = now() + RETRY_MS
      }
    })().finally(() => { state.pending = null })
  }
  await state.pending
  return fallback()
}
