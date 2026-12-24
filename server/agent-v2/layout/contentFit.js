/**
 * Content fit analysis for deterministic canvas layouts.
 *
 * This is intentionally approximate. It gives the compiler a stable signal for
 * whether a text slot is empty, sparse, ideal, dense, or overflowing before the
 * browser renders it.
 */

const DEFAULT_DENSITY_GOAL = {
  min: 0.35,
  ideal: 0.72,
  max: 0.92,
}

export function plainTextFromContent(value) {
  return String(value || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h1|h2|h3|li)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim()
}

export function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function clampPlainText(text, maxChars) {
  if (text.length <= maxChars) return text
  const clipped = text.slice(0, Math.max(0, maxChars - 1))
  const boundary = clipped.lastIndexOf(' ')
  return `${clipped.slice(0, boundary > 80 ? boundary : clipped.length).trim()}…`
}

function labelForRatio(ratio, goal) {
  if (ratio <= 0) return 'empty'
  if (ratio > 1) return 'overflow'
  if (ratio > goal.max) return 'dense'
  if (ratio < goal.min) return 'sparse'
  return 'ideal'
}

function recommendationsFor({ label, policy }) {
  if (label === 'empty') return ['expand-copy', 'choose-expanded-variant']
  if (label === 'sparse') return ['expand-copy', 'choose-expanded-variant']
  if (label === 'ideal') return ['keep']
  if (label === 'dense') return policy === 'allow-scroll'
    ? ['keep']
    : ['tighten-copy', 'shrink-font', 'choose-compact-variant']
  if (label === 'overflow') return policy === 'allow-scroll'
    ? ['keep']
    : ['tighten-copy', 'clamp', 'choose-compact-variant']
  return ['keep']
}

export function analyzeTextFit({
  raw,
  rect,
  typography = {},
  densityGoal = DEFAULT_DENSITY_GOAL,
  policy = 'clamp',
}) {
  const plainText = plainTextFromContent(raw)
  const fontSize = typography.fontSize || 14
  const lineHeight = typography.lineHeight || 1.4
  const safeRect = {
    w: Math.max(1, rect?.w || 1),
    h: Math.max(1, rect?.h || 1),
  }
  const charsPerLine = Math.max(8, Math.floor(safeRect.w / (fontSize * 0.58)))
  const maxLines = Math.max(1, Math.floor(safeRect.h / (fontSize * lineHeight)))
  const capacityChars = Math.max(1, charsPerLine * maxLines)
  const charCount = plainText.length
  const wordCount = plainText ? plainText.split(/\s+/).length : 0
  const estimatedLines = charCount ? Math.max(1, Math.ceil(charCount / charsPerLine)) : 0
  const fitRatio = Number((charCount / capacityChars).toFixed(3))
  const normalizedGoal = { ...DEFAULT_DENSITY_GOAL, ...(densityGoal || {}) }
  const label = labelForRatio(fitRatio, normalizedGoal)
  const recommendations = recommendationsFor({ label, policy })

  return {
    label,
    recommendation: recommendations[0],
    recommendations,
    policy,
    densityGoal: normalizedGoal,
    charCount,
    wordCount,
    charsPerLine,
    estimatedLines,
    maxLines,
    capacityChars,
    fitRatio,
  }
}

export function fitTextContent({
  raw,
  rect,
  typography,
  densityGoal,
  policy = 'clamp',
}) {
  const before = analyzeTextFit({ raw, rect, typography, densityGoal, policy })
  if (!raw || policy === 'allow-scroll' || before.label !== 'overflow') {
    return { content: raw, analysis: before, changed: false, warning: null }
  }

  const maxChars = Math.max(40, Math.floor(before.capacityChars * before.densityGoal.max))
  if (before.charCount <= maxChars) {
    return { content: raw, analysis: before, changed: false, warning: null }
  }

  const clamped = `<p>${escapeHtml(clampPlainText(plainTextFromContent(raw), maxChars))}</p>`
  const after = analyzeTextFit({ raw: clamped, rect, typography, densityGoal, policy })
  return {
    content: clamped,
    changed: true,
    analysis: {
      ...after,
      recommendation: before.recommendation,
      recommendations: before.recommendations,
      before,
      applied: 'clamp',
    },
    warning: `exceeded fit policy "${policy}" and was clamped from ${before.charCount} to ~${maxChars} chars`,
  }
}

