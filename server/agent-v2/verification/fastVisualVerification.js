import { resolveA6Model } from '../../agent/shared/a6ModelRegistry.js'
import { sendChatCompletion } from '../../agent/shared/modelGateway.js'

export const FAST_VISUAL_TARGET_MS = 2_000
// Preserve the public name used by verification callers. The bridge shares this
// ceiling so it cannot silently discard an otherwise valid capture early.
export { VISUAL_CAPTURE_TIMEOUT_MS as FAST_VISUAL_CAPTURE_TIMEOUT_MS } from '../../../shared/visualCaptureBudget.js'
export const FAST_VISUAL_TIMEOUT_MS = 6_000
export const VISUAL_DIAGNOSTIC_TIMEOUT_MS = 10_000
export const FAST_VISUAL_MAX_TOKENS = 320
export const VISUAL_DIAGNOSTIC_MAX_TOKENS = 520
/** Minimum model confidence required to keep a `confirmed` verdict. Below this → `uncertain`. */
export const CONFIRMED_MIN_CONFIDENCE = 0.7

function stripFence(value) {
  return String(value || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
}

/**
 * Fail closed: never treat a weak or missing confidence `confirmed` as visual proof.
 * Mismatch stays mismatch (honest contradiction). Only demotes confirmed → uncertain.
 */
export function applyVisualConfirmationConfidenceFloor(status, confidence) {
  if (status !== 'confirmed') return status
  if (!Number.isFinite(confidence) || confidence < CONFIRMED_MIN_CONFIDENCE) return 'uncertain'
  return 'confirmed'
}

/** Demote impossible confirms when the model's own evidence contradicts the expectation. */
export function applyVisualObservationConsistency(status, observed, expectation = '') {
  if (status !== 'confirmed') return status
  const evidence = String(observed || '').toLowerCase()
  const expected = String(expectation || '').toLowerCase()
  const sans = /\bsans[- ]serif\b/
  const serif = /\bserif\b/
  const expectsSerif = serif.test(expected) && !sans.test(expected)
  const expectsSans = sans.test(expected)
  const seesSans = sans.test(evidence)
  const seesSerif = serif.test(evidence) && !seesSans
  const expectsNoOverlap = /\b(?:no|without)\b[^.]{0,32}\boverlap|\bdoes not overlap\b/.test(expected)
  const deniesOverlap = /\b(?:no|without)\b[^.]{0,24}\boverlap|\bdoes not overlap\b/.test(evidence)
  const seesOverlap = /\b(?:overlap(?:s|ped|ping)?|collid(?:e|es|ed|ing)|collision)\b/.test(evidence) && !deniesOverlap
  const expectsVisible = /\b(?:visible|readable|legible|present)\b/.test(expected)
  const seesMissing = /\b(?:not visible|missing|absent|unreadable|illegible|clipped|cut off)\b/.test(evidence)
  const expectsEdgeProof = /\b(?:same|shared|matching|intended|equal|balanced)\b[^.]{0,40}\b(?:edge|boundar(?:y|ies)|gutter|margin|inset)\b|\b(?:edge|boundar(?:y|ies)|gutter|margin|inset)\b[^.]{0,40}\b(?:same|shared|matching|intended|equal|balanced)\b/.test(expected)
  const namesEdgeEvidence = /\b(?:edge|boundar(?:y|ies)|gutter|margin|inset)\b/.test(evidence)
  if ((expectsSerif && seesSans) || (expectsSans && seesSerif) || (expectsNoOverlap && seesOverlap) || (expectsVisible && seesMissing)) return 'mismatch'
  return expectsEdgeProof && !namesEdgeEvidence ? 'uncertain' : status
}

/** Never let a summary verdict outrank contradictory structured checks. */
export function applyVisualCheckConsistency(status, checks = []) {
  if (checks.some(check => check?.status === 'mismatch')) return 'mismatch'
  if (status === 'confirmed' && checks.some(check => ['uncertain', 'not_established'].includes(check?.status))) {
    return 'uncertain'
  }
  return status
}

function normalizeChecks(value) {
  if (!Array.isArray(value)) return []
  return value.slice(0, 6).map(check => ({
    claim: String(check?.claim || '').slice(0, 180),
    status: ['confirmed', 'mismatch', 'uncertain', 'not_established'].includes(check?.status)
      ? check.status
      : 'uncertain',
    evidence: String(check?.evidence || '').slice(0, 320),
  })).filter(check => check.claim || check.evidence)
}

/** Read the model's confidence as a number from 0 to 1, or null when it gave none. */
function readVisualConfidence(parsed) {
  const confidenceRaw = Number(parsed?.confidence)
  return Number.isFinite(confidenceRaw) ? Math.max(0, Math.min(1, confidenceRaw)) : null
}

/** Read the model's verdict, falling back to uncertain for anything unknown. */
function readVisualStatus(parsed) {
  return ['confirmed', 'mismatch', 'uncertain'].includes(parsed?.status)
    ? parsed.status
    : 'uncertain'
}

/** Collect the optional fields the model may add: needsContext, likelyCause, nextAction. */
function readVisualOptionalFields(parsed) {
  return {
    ...(parsed?.needsContext === true ? { needsContext: true } : {}),
    ...(parsed?.likelyCause ? { likelyCause: String(parsed.likelyCause).slice(0, 320) } : {}),
    ...(parsed?.nextAction ? { nextAction: String(parsed.nextAction).slice(0, 320) } : {}),
  }
}

export function parseFastVisualVerification(raw, expectation = '') {
  try {
    const parsed = JSON.parse(stripFence(raw))
    const confidence = readVisualConfidence(parsed)
    const parsedStatus = readVisualStatus(parsed)
    const observed = String(parsed?.observed || '').slice(0, 600)
    const checks = normalizeChecks(parsed?.checks)
    const combinedEvidence = [observed, ...checks.flatMap(check => [check.claim, check.evidence])].join(' ')
    const confidenceStatus = applyVisualConfirmationConfidenceFloor(parsedStatus, confidence)
    const status = applyVisualCheckConsistency(confidenceStatus, checks)
    return {
      status: applyVisualObservationConsistency(status, combinedEvidence, expectation),
      observed,
      confidence,
      ...(checks.length ? { checks } : {}),
      ...readVisualOptionalFields(parsed),
    }
  } catch {
    return {
      status: 'uncertain',
      observed: stripFence(raw).slice(0, 600) || 'The fast visual checker returned no usable result.',
      confidence: null,
    }
  }
}

function systemPrompt() {
  return `You are a fast visual confirmation sensor for a canvas app.

Judge only what is visibly rendered in the supplied crop. Do not trust metadata or infer that an action succeeded.

Return ONLY compact JSON:
{"status":"confirmed|mismatch|uncertain","observed":"concise visible evidence","confidence":0.0,"checks":[{"claim":"requested visible claim","status":"confirmed|mismatch|not_established","evidence":"what in the crop supports that status"}],"needsContext":false,"nextAction":"only when uncertain"}

Use confirmed only when every material part of the requested appearance is clearly visible and you are at least 0.7 confident. Use mismatch when the crop clearly contradicts it. Use uncertain when evidence establishes only a weaker claim, the crop is ambiguous, obscured, too small, lacks needed context, or confidence would be below 0.7. Name missing context instead of guessing.`
}

export async function runFastVisualVerification({
  dataUrl,
  expectation,
  apiKey,
  context,
  fetchImpl = fetch,
  timeoutMs = FAST_VISUAL_TIMEOUT_MS,
} = {}) {
  const model = resolveA6Model('visualVerify')
  if (!dataUrl?.startsWith?.('data:image/')) {
    return { status: 'uncertain', observed: 'No rendered crop was available.', confidence: null, model, modelMs: 0, tokens: null }
  }
  if (!apiKey) {
    return { status: 'uncertain', observed: 'Fast visual confirmation is not configured.', confidence: null, model, modelMs: 0, tokens: null }
  }

  const startedAt = Date.now()
  const timeoutSignal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : undefined

  try {
    const response = await sendChatCompletion({
      apiKey,
      title: 'A6 fast visual confirmation',
      signal: timeoutSignal,
      fetchImpl,
      body: {
        model,
        messages: [
          { role: 'system', content: systemPrompt() },
          {
            role: 'user',
            content: [
              { type: 'text', text: `Visible expectation: ${String(expectation || '').slice(0, 500)}${context ? `\nMeasured target facts: ${JSON.stringify(context).slice(0, 2400)}` : ''}` },
              { type: 'image_url', image_url: { url: dataUrl } },
            ],
          },
        ],
        max_tokens: FAST_VISUAL_MAX_TOKENS,
        temperature: 0,
      },
    })

    const modelMs = Date.now() - startedAt
    if (!response.ok) {
      return {
        status: 'uncertain',
        observed: `Fast visual confirmation failed (${response.status}).`,
        confidence: null,
        model,
        modelMs,
        tokens: null,
      }
    }
    const result = await response.json()
    const parsed = parseFastVisualVerification(result?.choices?.[0]?.message?.content, expectation)
    return {
      ...parsed,
      model,
      modelMs,
      tokens: result?.usage?.total_tokens ?? null,
    }
  } catch (error) {
    return {
      status: 'uncertain',
      observed: error?.name === 'TimeoutError'
        ? `Visual confirmation exceeded ${timeoutMs}ms.`
        : `Visual confirmation failed: ${error.message}`,
      confidence: null,
      model,
      modelMs: Date.now() - startedAt,
      tokens: null,
    }
  }
}

function diagnosticSystemPrompt() {
  return `You are the second-pass visual diagnostician for a canvas agent.

The focused checker was uncertain. Reconcile the rendered crops with the supplied measured canvas facts and the user's exact visible expectation. Numeric bounds and computed styles are authoritative for stored geometry/style; images are authoritative for what visibly rendered. Do not upgrade a generic resemblance into proof of an exact edge, gutter, typeface, overlap, or clipping claim.

Return ONLY JSON:
{"status":"confirmed|mismatch|uncertain","observed":"specific explanation","confidence":0.0,"checks":[{"claim":"one material claim","status":"confirmed|mismatch|not_established","evidence":"specific rendered or measured evidence"}],"likelyCause":"short diagnosis when useful","nextAction":"smallest useful next check or correction"}

Use confirmed only when every material claim is supported. Prefer uncertain with a concrete missing fact over guessing.`
}

/** Wider, evidence-rich helper used only after the cheap focused pass is uncertain. */
export async function runVisualDiagnostic({
  focusedDataUrl,
  contextDataUrl,
  expectation,
  evidence,
  prior,
  apiKey,
  fetchImpl = fetch,
  timeoutMs = VISUAL_DIAGNOSTIC_TIMEOUT_MS,
} = {}) {
  const model = resolveA6Model('visualDiagnose')
  const images = [focusedDataUrl, contextDataUrl].filter((value, index, all) => value?.startsWith?.('data:image/') && all.indexOf(value) === index)
  if (!images.length) return { status: 'uncertain', observed: 'No rendered crop was available for diagnosis.', confidence: null, model, modelMs: 0, tokens: null }
  if (!apiKey) return { status: 'uncertain', observed: 'Visual diagnosis is not configured.', confidence: null, model, modelMs: 0, tokens: null }

  const startedAt = Date.now()
  const timeoutSignal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : undefined
  try {
    const content = [{
      type: 'text',
      text: `Expectation: ${String(expectation || '').slice(0, 700)}\nPrior focused result: ${JSON.stringify(prior || {}).slice(0, 1800)}\nMeasured canvas facts: ${JSON.stringify(evidence || {}).slice(0, 5000)}`,
    }]
    images.forEach((url, index) => {
      content.push({ type: 'text', text: index === 0 ? 'Focused target crop:' : 'Wider containing-frame crop:' })
      content.push({ type: 'image_url', image_url: { url } })
    })
    const response = await sendChatCompletion({
      apiKey,
      title: 'A6 visual diagnosis',
      signal: timeoutSignal,
      fetchImpl,
      body: {
        model,
        messages: [
          { role: 'system', content: diagnosticSystemPrompt() },
          { role: 'user', content },
        ],
        max_tokens: VISUAL_DIAGNOSTIC_MAX_TOKENS,
        temperature: 0,
      },
    })
    const modelMs = Date.now() - startedAt
    if (!response.ok) return { status: 'uncertain', observed: `Visual diagnosis failed (${response.status}).`, confidence: null, model, modelMs, tokens: null }
    const result = await response.json()
    return {
      ...parseFastVisualVerification(result?.choices?.[0]?.message?.content, expectation),
      model,
      modelMs,
      tokens: result?.usage?.total_tokens ?? null,
    }
  } catch (error) {
    return {
      status: 'uncertain',
      observed: error?.name === 'TimeoutError' ? `Visual diagnosis exceeded ${timeoutMs}ms.` : `Visual diagnosis failed: ${error.message}`,
      confidence: null,
      model,
      modelMs: Date.now() - startedAt,
      tokens: null,
    }
  }
}
