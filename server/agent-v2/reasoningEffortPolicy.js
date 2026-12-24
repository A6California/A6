const RESEARCH_CONTEXT_RE =
  /\b(papers?|pdfs?|stud(?:y|ies)|research|literature|sources?|citations?|pages?|figures?|tables?|methods?|findings?)\b/i

const RESEARCH_SYNTHESIS_RE =
  /\b(compare|comparison|reconcile|conflict(?:ing)?|contradiction|synthesi[sz]e|synthesis|systematic|literature review|cross-paper|claim-to-page)\b/i

const RESEARCH_VERIFICATION_RE =
  /\b(verify|verification|validate|validation|audit|fact-check)\b[\s\S]{0,100}\b(evidence|claims?|sources?|citations?|findings?|methods?)\b|\b(evidence|claims?|sources?|citations?|findings?|methods?)\b[\s\S]{0,100}\b(verify|verification|validate|validation|audit|fact-check)\b/i

const RESEARCH_EVIDENCE_DEPTH_RE =
  /\b(strongest|best|most relevant|evidence-backed)\b[\s\S]{0,100}\b(evidence|pages?|paper|pdf|sources?)\b|\b(evidence|pages?|paper|pdf|sources?)\b[\s\S]{0,100}\b(strongest|best|most relevant|evidence-backed)\b/i

/**
 * Choose the cognitive gear for one Em turn.
 *
 * This is intentionally narrower than "research was mentioned." A quick paper
 * summary should keep the fast feel. Deep mode is reserved for coverage,
 * comparison, verification, and evidence-placement work where missing part of
 * the source set would change the answer.
 */
export function resolveEmReasoningMode({
  operatingMode = 'fast',
  consequenceReasons = [],
  userText = '',
} = {}) {
  const text = String(userText || '')
  const hasResearchContext = RESEARCH_CONTEXT_RE.test(text)
  const hasResearchSynthesis = RESEARCH_SYNTHESIS_RE.test(text)
  const hasResearchVerification = RESEARCH_VERIFICATION_RE.test(text)
  const hasEvidenceDepth = RESEARCH_EVIDENCE_DEPTH_RE.test(text)
  const hasEvidenceClaim = consequenceReasons.includes('evidence_claim')

  if (hasResearchContext && (
    hasEvidenceClaim ||
    hasResearchSynthesis ||
    hasResearchVerification ||
    hasEvidenceDepth
  )) {
    return 'deep_research'
  }
  if (operatingMode === 'deliberate') return 'deliberate'
  return 'fast'
}

/**
 * Only the two models trialled for dynamic effort get an explicit setting.
 * Other models retain their existing registry defaults.
 */
export function resolveEmReasoningForModel({ model, reasoningMode = 'fast' } = {}) {
  if (!['openai/gpt-5.6-terra', 'google/gemini-3.8-flash'].includes(model)) return undefined
  if (reasoningMode === 'deep_research') return { effort: 'high' }
  if (reasoningMode === 'deliberate') return { effort: 'medium' }
  return { effort: 'low' }
}

/**
 * Thinking cap for a model that has no setting of its own (A6-629).
 *
 * Sent nothing, a thinking model may spend the whole 8,000-token round on
 * thinking and return no text and no edit. OpenRouter turns effort into a share
 * of the round's tokens (about a fifth for low, half for medium), so most of
 * the round is left for the reply and the edit. Research work gets more room.
 */
export function cappedEmThinking(reasoningMode = 'fast') {
  return { effort: reasoningMode === 'fast' ? 'low' : 'medium' }
}

export function reasoningModeProgressText(reasoningMode) {
  return reasoningMode === 'deep_research'
    ? 'Switching to deeper research thinking.'
    : reasoningMode === 'deliberate'
      ? 'Taking a closer look.'
    : null
}
