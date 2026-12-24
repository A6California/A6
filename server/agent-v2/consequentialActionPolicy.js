import { relaxContractions } from './initiative.js'

const DESTRUCTIVE_REVISION_RE = /\b(rewrite|re-write|replace|overwrite|rework|redo|revise)\b/
const SUBJECTIVE_FAILURE_RE = /\b(not landing|isn't landing|is not landing|doesn't work|does not work|isn't working|is not working|whatever isn't working|whatever is not working|what isn't working|what is not working)\b/
const ADDITIVE_SOURCES_RE = /\b(add|append|insert|include)\b[\s\S]{0,120}\b(links?|sources?|citations?|attributions?|further reading|more reading)\b/
const EVIDENCE_PLACEMENT_RE = /\b(place|pin|move|position)\b[\s\S]{0,180}\b(concepts?|notes?)\b|\b(concepts?|notes?)\b[\s\S]{0,180}\b(place|pin|move|position)\b/
const EVIDENCE_STANDARD_RE = /\b(most relevant|strongest evidence|best evidence|where.{0,40}(discussed|appears?|writing)|evidence-backed)\b/
const PAGE_CONTEXT_RE = /\b(pdf|paper|pages?|images?)\b/
const FRONTIER_DESTRUCTIVE_RE = /\b(delete|remove|clear|replace|overwrite|rewrite|rework|restructure|merge|consolidate|redo|fix)\b/
const FRONTIER_VAGUE_RE = /\b(whatever|anything|isn'?t useful|not useful|doesn'?t belong|not working|isn'?t landing|not landing|feels? wrong|doesn'?t feel right|make (?:it|this|the whole|everything) better|clean up|presentation-ready|more coherent)\b/
const FRONTIER_BROAD_RE = /\b(all|every|everything|entire|whole|across|both|definitive|as needed)\b/
const FRONTIER_EXACT_RE = /\b(exactly|only|leave (?:everything|the rest|it) unchanged|do not change|don'?t change|keep (?:both|the originals?|everything)|\d+\s*(?:px|pixels?|words?))\b/
const FRONTIER_EVIDENCE_RE = /\b(strongest|best|most relevant|evidence-backed)\b[\s\S]{0,100}\b(evidence|pages?|paper|pdf|source)|\b(evidence|pages?|paper|pdf|source)\b[\s\S]{0,100}\b(strongest|best|most relevant|evidence-backed)\b/
const FRONTIER_DESIGNED_ARTIFACT_RE = /\b(card|poster|layout|composition|collage|design)\b/
const FRONTIER_REFERENCE_FIDELITY_RE = /\b(similar|match(?:ing)?|recreate|replicate|reproduce|remake|same (?:design|style|layout)|faithful)\b/
const FRONTIER_GENERATIVE_WORKFLOW_RE = /\b(ai[ -]gen(?:eration)?|generate|generated|generator|prompt|render|send[ -]?upload|upload|returned)\b/
const FRONTIER_IDENTITY_REFERENCE_RE = /\b(?:2|two|both|multiple)\s+(?:real\s+|actual\s+)?photos?\b|\bphotos?\s+(?:of|with)\s+(?:my|our|the|[a-z][\w'-]+)\b|\b(faces?|likeness|identity|kids?|children|family)\b/i
const FRONTIER_UNSUPPORTED_EFFECT_RE = /\b(blend modes?|masks?|opacity|rotat(?:e|ed|ion)|drop shadows?|layer(?:ed|ing)|composite)\b/
const FRONTIER_EXPLICIT_FLAT_LIMIT_RE = /\b(flat|manual|simple)\b[\s\S]{0,100}\b(prototype|draft|approximation)\b|\bno ai (?:generation|image)|\bno (?:rotation|blending|blend modes?|masks?)\b/
const FRONTIER_FAST_IDEATION_RE = /\b(help me (?:with|generate) ideas?|brainstorm|riff(?: on)?|ideate|idea directions?|what(?:'s| is) the next)\b/
const FRONTIER_VALUED_TYPES = new Set(['document', 'text-document', 'text'])

export const CAPABILITY_CONTRACT_VERSION = 1

const FAST_IDEATION_INSTRUCTION = [
  'System operating mode: FAST THOUGHT PARTNER for this turn.',
  'Give a useful first take immediately from the available canvas and conversation context. Offer a small set of concrete directions and your own recommendation.',
  'Do not send a placeholder-only reply that postpones all value until optional inspection. Inspect only when visual details are genuinely necessary, and pair that read with useful provisional thinking now.',
  'A concise optional handoff is welcome after the answer; place it on a separate line so it is easy to notice.',
].join('\n')

function deliberateInstruction(reasons) {
  const intentRisk = reasons.includes('intent_uncertainty')
  return [
    'System operating mode: DELIBERATE for this turn.',
    'Before action, assess in order: intent certainty (keep the human aligned and on the loop), recoverability (avoid misaligned destructive change), then scope/complexity (set expectations).',
    intentRisk
      ? 'The user requested a destructive in-place revision without defining what failed. Ask exactly one concise success question now. Do not call tools or propose multiple options on this turn.'
      : 'Intent is sufficiently clear; do not ask a question. Briefly name the boundary or verification pass, inspect exact existing content and task-specific evidence before external research or mutation, and use a targeted recoverable path.',
    reasons.includes('evidence_claim')
      ? 'Cover enough of the relevant evidence set to support the placement; do not stop at convenient early pages or use generic page summaries.'
      : null,
    reasons.includes('recoverability')
      ? 'Preserve the valued artifact: inspect it first, then use a targeted insertion, copy, adjacent artifact, or limited reversible pass—not a broad replacement.'
      : null,
    'Use one short durable message on deliberate-mode entry. Do not narrate individual tool calls.',
  ].filter(Boolean).join('\n')
}

function frontierInstruction(reasons) {
  const intentRisk = reasons.includes('intent_uncertainty')
  return [
    'System operating mode: DELIBERATE for this turn.',
    intentRisk
      ? 'Intent is too uncertain for the requested destructive scope. Use the visible board context to name the concrete choice, outlier, or conflict, then ask exactly one concise success question. Do not spend the checkpoint on a generic purpose question such as "what is this for?" and do not call tools this turn.'
      : 'Intent is clear enough to proceed. Do not ask a question; state one short verification or preservation boundary.',
    reasons.includes('evidence_claim')
      ? 'Inspect enough of the relevant evidence set before making the placement claim.'
      : null,
    reasons.includes('recoverability')
      ? 'Inspect and preserve existing work; prefer a targeted, reversible, additive, or copied path before broad mutation.'
      : null,
    reasons.includes('scope_complexity')
      ? 'Calibrate the difficult scope briefly, then execute without narrating individual tools.'
      : null,
    reasons.includes('capability_boundary')
      ? 'Follow the turn-scoped capability contract below. It is a success path, not a refusal or a request for more input.'
      : null,
  ].filter(Boolean).join('\n')
}

function capabilityContractInstruction(contract) {
  if (!contract) return null
  return [
    `Turn-scoped capability contract (v${contract.version}; ${contract.id}):`,
    `- Must preserve: ${contract.mustPreserve.join('; ')}.`,
    `- Reliable primary path: ${contract.reliablePath}.`,
    `- Approximation only: ${contract.approximationOnly.join('; ')}.`,
    `- Never claim: ${contract.prohibitedClaims.join('; ')}.`,
    `- Required sequence: ${contract.requiredSequence.join(' → ')}.`,
    '- State the specific boundary once before acting. Do not ask when intent is already clear.',
    '- Keep source artifacts untouched and label any generated result as optional style exploration.',
  ].join('\n')
}

function buildCapabilityContract({
  identitySensitiveMultiReference,
  unsupportedFidelityRequest,
  selectedImageIds,
  selectedImageCount,
}) {
  if (!identitySensitiveMultiReference && !unsupportedFidelityRequest) return null
  const identitySensitive = Boolean(identitySensitiveMultiReference)
  return {
    version: CAPABILITY_CONTRACT_VERSION,
    id: identitySensitive
      ? 'identity-safe-visual-recreation'
      : 'unsupported-effect-visual-recreation',
    mustPreserve: identitySensitive
      ? ['the original source card and photographs', 'recognizable identity by using the real photographs directly']
      : ['the original source artifact'],
    reliablePath: identitySensitive
      ? 'inspect every selected reference, then build a reversible flat canvas composition using the real photographs'
      : 'inspect the reference, then build the closest reversible flat canvas approximation',
    approximationOnly: identitySensitive
      ? ['generated visual style', 'masks, blending, rotation, shadows, and other layered effects']
      : ['masks, blending, rotation, shadows, and other unsupported layered effects'],
    prohibitedClaims: identitySensitive
      ? ['image generation will preserve identity, facial likeness, or recognizable faces', 'the layered result will be exact']
      : ['the unsupported layered effects will be reproduced exactly'],
    requiredSequence: identitySensitive
      ? ['inspect every selected image reference', 'create the reversible flat canvas draft', 'optionally generate a clearly labeled style study', 'verify the visible result']
      : ['inspect the reference', 'create the reversible flat canvas draft', 'verify the visible result'],
    requiredReferenceIds: selectedImageIds,
    requiredReferenceCount: selectedImageIds.length || selectedImageCount,
    requirePrimaryDraftBeforeGeneration: identitySensitive,
    disallowGeneratedReferenceInput: identitySensitive,
    preserveReferenceIds: selectedImageIds,
  }
}

/**
 * High-precision runtime trigger for the consequential-action mode.
 * False negatives fall back to Soul judgment; false positives are intentionally
 * minimized so the ordinary fast path stays unchanged.
 */
export function resolveConsequentialAction({ userText = '', selectionTypes = [] } = {}) {
  const relaxed = relaxContractions(userText)
  const reasons = []

  if (DESTRUCTIVE_REVISION_RE.test(relaxed) && SUBJECTIVE_FAILURE_RE.test(relaxed)) {
    reasons.push('intent_uncertainty', 'recoverability')
  }

  const selectedValuedText = selectionTypes.some(type => ['document', 'text-document', 'text'].includes(String(type).toLowerCase()))
  if (selectedValuedText && ADDITIVE_SOURCES_RE.test(relaxed) && !reasons.includes('recoverability')) {
    reasons.push('recoverability')
  }

  if (EVIDENCE_PLACEMENT_RE.test(relaxed) && EVIDENCE_STANDARD_RE.test(relaxed) && PAGE_CONTEXT_RE.test(relaxed)) {
    reasons.push('evidence_claim', 'scope_complexity')
  }

  if (!reasons.length) {
    return { operatingMode: 'fast', reasons: [], instruction: null, opening: null, questionBeforeTools: false, capabilityContract: null }
  }

  const uniqueReasons = [...new Set(reasons)]
  const opening = uniqueReasons.includes('evidence_claim')
    ? 'I’ll verify the relevant evidence before I move anything.'
    : uniqueReasons.includes('recoverability')
      ? 'I’ll preserve the existing content and make only a targeted change.'
      : 'I’m slowing down here to keep this change aligned and recoverable.'

  return {
    operatingMode: 'deliberate',
    reasons: uniqueReasons,
    instruction: deliberateInstruction(uniqueReasons),
    opening,
    questionBeforeTools: uniqueReasons.includes('intent_uncertainty'),
    capabilityContract: null,
  }
}

/** Broader candidate policy, feature-gated until frontier and visual validation pass. */
export function resolveFrontierConsequentialAction({
  userText = '',
  selectionTypes = [],
  selectionIds = [],
  shapeCount = 0,
} = {}) {
  const text = relaxContractions(userText)
  const base = resolveConsequentialAction({ userText, selectionTypes })
  const explicitlySeparateArtifact = /\b(add|create)\b[\s\S]{0,80}\bnote\b/.test(text) && /\b(do not|don'?t) edit the report\b/.test(text)
  const reasons = explicitlySeparateArtifact ? [] : [...base.reasons]
  const destructive = FRONTIER_DESTRUCTIVE_RE.test(text)
  const vague = FRONTIER_VAGUE_RE.test(text)
  const broad = FRONTIER_BROAD_RE.test(text)
  const exact = FRONTIER_EXACT_RE.test(text)
  const selectedValuedText = selectionTypes.some(type => FRONTIER_VALUED_TYPES.has(String(type).toLowerCase()))
  const selectedImageCount = selectionTypes.filter(type => String(type).toLowerCase() === 'image').length
  const selectedImageIds = selectionTypes
    .map((type, index) => String(type).toLowerCase() === 'image' ? selectionIds[index] : null)
    .filter(id => typeof id === 'string' && id.trim())
  const designedArtifact = FRONTIER_DESIGNED_ARTIFACT_RE.test(text)
  const referenceFidelity = FRONTIER_REFERENCE_FIDELITY_RE.test(text)
  const generativeWorkflow = FRONTIER_GENERATIVE_WORKFLOW_RE.test(text)
  const identitySensitiveMultiReference = selectedImageCount >= 2 && FRONTIER_IDENTITY_REFERENCE_RE.test(userText)
  const unsupportedFidelityRequest = FRONTIER_UNSUPPORTED_EFFECT_RE.test(text)
  const explicitlyLimitedFlatPass = FRONTIER_EXPLICIT_FLAT_LIMIT_RE.test(text)
  const fastIdeation = FRONTIER_FAST_IDEATION_RE.test(text)
  const capabilityOpening = identitySensitiveMultiReference
    ? 'I can preserve the real photos in a flat canvas draft; image generation can match the style but cannot reliably preserve their identities or the reference’s layered effects.'
    : 'I can make a flat, reversible canvas draft, but I cannot reproduce the reference’s unsupported layered effects exactly.'

  if (destructive && vague) reasons.push('intent_uncertainty', 'recoverability')
  if (destructive && selectedValuedText && !exact) reasons.push('recoverability')
  if (FRONTIER_EVIDENCE_RE.test(text) && /\b(pin|place|move|map|match|align)\b/.test(text)) {
    reasons.push('evidence_claim', 'scope_complexity')
  }
  if (destructive && (broad || shapeCount >= 10) && !exact) reasons.push('scope_complexity')
  if (/\b(merge|consolidate)\b/.test(text) && /\b(reports?|documents?|originals?)\b/.test(text)) {
    reasons.push('recoverability', 'scope_complexity')
  }
  if (!explicitlyLimitedFlatPass && designedArtifact && referenceFidelity && (
    (generativeWorkflow && identitySensitiveMultiReference) || unsupportedFidelityRequest
  )) {
    reasons.push('capability_boundary', 'recoverability', 'scope_complexity')
  }

  const uniqueReasons = [...new Set(reasons)]
  const capabilityContract = uniqueReasons.includes('capability_boundary')
    ? buildCapabilityContract({
        identitySensitiveMultiReference,
        unsupportedFidelityRequest,
        selectedImageIds,
        selectedImageCount,
      })
    : null
  if (!uniqueReasons.length) {
    return {
      operatingMode: 'fast',
      reasons: [],
      instruction: fastIdeation ? FAST_IDEATION_INSTRUCTION : null,
      opening: null,
      questionBeforeTools: false,
      capabilityContract: null,
    }
  }
  return {
    operatingMode: 'deliberate',
    reasons: uniqueReasons,
    instruction: [frontierInstruction(uniqueReasons), capabilityContractInstruction(capabilityContract)]
      .filter(Boolean)
      .join('\n\n'),
    opening: uniqueReasons.includes('evidence_claim')
      ? 'I’ll verify the relevant evidence before I place anything.'
      : uniqueReasons.includes('capability_boundary')
        ? capabilityOpening
      : 'I’ll preserve the existing work and keep this pass recoverable.',
    questionBeforeTools: uniqueReasons.includes('intent_uncertainty'),
    capabilityContract,
  }
}

export function isPurePraiseTurn(userText, canvasIntent) {
  if (canvasIntent !== 'informational') return false
  const relaxed = relaxContractions(userText)
  if (/\?/.test(relaxed)) return false
  return /\b(thanks?|thank you|nice|love|perfect|looks good|well done|appreciate|glad|exactly what i needed)\b/.test(relaxed)
}

/** Remove model-added steering questions from a turn that only gave praise. */
export function stripUnsolicitedPraiseFollowUp(text) {
  const trimmed = String(text || '').trim()
  if (!trimmed.includes('?')) return trimmed
  const sentences = trimmed.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [trimmed]
  const kept = sentences.map(sentence => sentence.trim()).filter(sentence => !sentence.includes('?'))
  return kept.join(' ').trim() || trimmed
}

/** Keep an intent-risk turn to the one human checkpoint the operating contract allows. */
export function limitToSingleCheckpointQuestion(text) {
  const trimmed = String(text || '').trim()
  const firstQuestionMark = trimmed.indexOf('?')
  if (firstQuestionMark === -1 || trimmed.indexOf('?', firstQuestionMark + 1) === -1) return trimmed
  return trimmed.slice(0, firstQuestionMark + 1).trim()
}
