/**
 * Shared OpenAI Realtime token-to-USD estimator (kernel layer).
 * Rates per 1M tokens match published GA Realtime pricing.
 */

export const REALTIME_RATES_PER_M = Object.freeze({
  'gpt-realtime-2.1-mini': Object.freeze({
    audioIn: 10.0,
    cachedAudioIn: 0.3,
    audioOut: 20.0,
    textIn: 0.6,
    cachedTextIn: 0.06,
    textOut: 2.4,
    imageIn: 0.8,
    cachedImageIn: 0.08,
  }),
  'gpt-realtime-2.1': Object.freeze({
    audioIn: 32.0,
    cachedAudioIn: 0.4,
    audioOut: 64.0,
    textIn: 4.0,
    cachedTextIn: 0.4,
    textOut: 24.0,
    imageIn: 5.0,
    cachedImageIn: 0.5,
  }),
})

const MINI_MODEL_RE = /mini/i

/** Resolve pricing rates for a Realtime model identifier. */
export function ratesForRealtimeModel(model = '') {
  if (Object.hasOwn(REALTIME_RATES_PER_M, model)) return REALTIME_RATES_PER_M[model]
  return MINI_MODEL_RE.test(String(model))
    ? REALTIME_RATES_PER_M['gpt-realtime-2.1-mini']
    : REALTIME_RATES_PER_M['gpt-realtime-2.1']
}

function posInt(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function inputCostUsd(details, rates) {
  const cached = details.cached_tokens_details || {}
  const cachedText = posInt(cached.text_tokens)
  const cachedAudio = posInt(cached.audio_tokens)
  const cachedImage = posInt(cached.image_tokens)
  const uncachedText = Math.max(0, posInt(details.text_tokens) - cachedText)
  const uncachedAudio = Math.max(0, posInt(details.audio_tokens) - cachedAudio)
  const uncachedImage = Math.max(0, posInt(details.image_tokens) - cachedImage)
  return (
    uncachedText * rates.textIn
    + cachedText * rates.cachedTextIn
    + uncachedAudio * rates.audioIn
    + cachedAudio * rates.cachedAudioIn
    + uncachedImage * rates.imageIn
    + cachedImage * rates.cachedImageIn
  ) / 1_000_000
}

function outputCostUsd(details, rates) {
  return (
    posInt(details.text_tokens) * rates.textOut
    + posInt(details.audio_tokens) * rates.audioOut
  ) / 1_000_000
}

/**
 * Estimate USD cost from one OpenAI Realtime `response.done` `usage` object.
 * Handles both detailed token breakdowns and flat fallback token counts.
 */
export function estimateRealtimeUsageUsd(usage, model = 'gpt-realtime-2.1-mini') {
  if (!usage || typeof usage !== 'object') return 0
  const rates = ratesForRealtimeModel(model)
  const inDetails = usage.input_token_details
  const outDetails = usage.output_token_details
  const hasInBreakdown = inDetails && typeof inDetails === 'object'
  const hasOutBreakdown = outDetails && typeof outDetails === 'object'

  const inCost = hasInBreakdown
    ? inputCostUsd(inDetails, rates)
    : (posInt(usage.input_tokens) * rates.audioIn) / 1_000_000
  const outCost = hasOutBreakdown
    ? outputCostUsd(outDetails, rates)
    : (posInt(usage.output_tokens) * rates.audioOut) / 1_000_000
  return inCost + outCost
}

/** Format a compact duration label (e.g. "45s", "4m", "1h 12m"). */
export function formatCallDuration(durationSec = 0) {
  const sec = Math.max(0, Math.round(Number(durationSec) || 0))
  if (sec < 60) return `${sec}s`
  const mins = Math.round(sec / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  const rem = mins % 60
  return rem ? `${hours}h ${rem}m` : `${hours}h`
}

/** Format a compact approximate USD estimate (e.g. "~$0.04", "<$0.01"). */
export function formatApproxUsd(usd = 0) {
  const val = Number(usd) || 0
  if (val <= 0) return ''
  if (val < 0.01) return '<$0.01'
  return `~$${val.toFixed(2)}`
}
