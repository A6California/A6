/**
 * Option A portrait — the always-on memory blob.
 *
 * A2: formatMemoryForPrompt emits Portrait + reminders + last 8 messages.
 * Stored blob lives at user-portrait:{userId}. The relationship projection
 * writer derives it from eligible person-level facts; prompt construction can
 * also derive the same view on demand. Surface work belongs to Living Work's
 * separate Work Context and must never be folded into this record.
 */

import {
  OPTION_A_PORTRAIT_CHAR_CAP,
  rewriteBoardClaims,
} from './optionAMilestone.js'

export const PORTRAIT_KV_PREFIX = 'user-portrait:'
export const PORTRAIT_TTL_SECONDS = 60 * 60 * 24 * 365

/** Leave room in the 1,200-token inject for reminders + last 8 messages. */
export const PORTRAIT_BODY_CHAR_CAP = 3200
export const MEMORY_INJECT_CHAR_CAP = OPTION_A_PORTRAIT_CHAR_CAP
export const CONVERSATION_MESSAGE_LIMIT = 8
export const CONVERSATION_MESSAGE_CHAR_CAP = 160
export const BOARD_HONESTY_LINE = 'Do not claim what is on any board — look at the scene.'

export function portraitKey(userId) {
  return `${PORTRAIT_KV_PREFIX}${userId}`
}

export function normalizePortraitRecord(raw) {
  if (!raw) return null
  if (typeof raw === 'string') {
    const text = raw.trim()
    return text ? { text, updatedAt: null, source: 'legacy' } : null
  }
  if (typeof raw !== 'object') return null
  const text = String(raw.text || '').trim()
  if (!text) return null
  return {
    version: Math.max(0, Number(raw.version) || 0),
    text,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : null,
    generatedAt: (
      typeof raw.generatedAt === 'string' && Number.isFinite(Date.parse(raw.generatedAt))
        ? new Date(raw.generatedAt).toISOString()
        : typeof raw.generatedAt === 'number' && Number.isFinite(raw.generatedAt)
          ? new Date(raw.generatedAt).toISOString()
          : null
    ),
    source: typeof raw.source === 'string' && raw.source ? raw.source : 'unknown',
    revision: Math.max(0, Number(raw.revision) || 0),
    sourceIds: Array.isArray(raw.sourceIds) ? raw.sourceIds.map(String).filter(Boolean).slice(0, 100) : [],
    sourceCount: Math.max(0, Number(raw.sourceCount) || 0),
    reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 240) : null,
    diff: raw.diff && typeof raw.diff === 'object'
      ? {
          addedIds: Array.isArray(raw.diff.addedIds) ? raw.diff.addedIds.map(String).slice(0, 100) : [],
          removedIds: Array.isArray(raw.diff.removedIds) ? raw.diff.removedIds.map(String).slice(0, 100) : [],
          retainedIds: Array.isArray(raw.diff.retainedIds) ? raw.diff.retainedIds.map(String).slice(0, 100) : [],
        }
      : null,
  }
}

export function truncateAtParagraph(text, maxChars) {
  const s = String(text || '')
  if (s.length <= maxChars) return s
  const sliced = s.slice(0, maxChars)
  const breakAt = Math.max(
    sliced.lastIndexOf('\n\n'),
    sliced.lastIndexOf('\n'),
    sliced.lastIndexOf('. '),
  )
  const cut = breakAt > maxChars * 0.6 ? sliced.slice(0, breakAt) : sliced
  return cut.trim()
}

export function storedPortraitText(storedPortrait) {
  if (!storedPortrait) return ''
  if (typeof storedPortrait === 'string') return storedPortrait.trim()
  return String(storedPortrait.text || '').trim()
}

export function formatOpenThreadFromEpisodes(episodes) {
  if (!Array.isArray(episodes) || !episodes.length) return null
  const latest = [...episodes].sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))[0]
  const summary = latest?.summary ? String(latest.summary).replace(/\s+/g, ' ').trim() : ''
  if (!summary) return null
  return summary.slice(0, 300)
}

/**
 * Build the Portrait body (no heading).
 * Explicit/eligible facts remain authoritative even when a generated portrait
 * exists. The portrait is a replaceable view, never the source of truth.
 */
export function assemblePortraitText({
  storedPortrait = null,
  identity = null,
} = {}) {
  const stored = storedPortraitText(storedPortrait)
  let body
  const explicit = identity && String(identity).trim()
    ? rewriteBoardClaims(String(identity).trim())
    : ''
  if (stored && explicit) {
    body = `Explicit collaborator facts (authoritative):\n${explicit}\n\nGenerated relationship portrait (revisable):\n${rewriteBoardClaims(stored)}`
  } else if (stored) {
    body = rewriteBoardClaims(stored)
  } else if (explicit) {
    body = explicit
  } else {
    return null
  }
  if (!/look at the scene/i.test(body)) {
    body = `${body}\n\n${BOARD_HONESTY_LINE}`
  }
  return truncateAtParagraph(body, PORTRAIT_BODY_CHAR_CAP)
}

export function portraitSourceOf({ storedPortrait, identity } = {}) {
  if (storedPortraitText(storedPortrait) && identity && String(identity).trim()) return 'stored_with_facts'
  if (storedPortraitText(storedPortrait)) return 'stored'
  if (identity && String(identity).trim()) {
    return 'assembled'
  }
  return 'empty'
}
