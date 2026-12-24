import { formatCanvasEvolutionForPrompt } from '../memory/canvasEvolution.js'
import {
  CONVERSATION_MESSAGE_CHAR_CAP,
  CONVERSATION_MESSAGE_LIMIT,
  MEMORY_INJECT_CHAR_CAP,
  assemblePortraitText,
  formatOpenThreadFromEpisodes,
} from '../memory/portrait.js'
import { rewriteBoardClaims } from '../memory/optionAMilestone.js'
import {
  eligibleRelationshipFacts,
  projectRelationshipContext,
} from './relationshipProjection.js'

export const LIVING_WORK_CHAR_BUDGET = MEMORY_INJECT_CHAR_CAP

/** Injected memory is orientation, not a live request to advance the work. */
export const LIVING_WORK_CONTEXT_PREAMBLE = 'Background only. The notes below are context for listening — not the live turn, and not a brief to advance. Answer the current message. Do not propose next steps from this context unless the user asked.'

function cleanText(value, maxChars) {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim().slice(0, maxChars)
}

function sortedEpisodes(episodes = []) {
  return [...episodes].sort((a, b) => Number(b?.startedAt || 0) - Number(a?.startedAt || 0))
}

function formatDate(value, fallback = 'unknown date') {
  const date = new Date(Number(value))
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : fallback
}

/**
 * Only turn-authored evidence is eligible for automatic re-entry today.
 * Watcher interpretation remains visible in Chronicle and available to explicit
 * recall, but is quarantined from always-on context after confirmed wrong-surface
 * contamination in the pre-scope-guard runtime.
 */
export function eligibleContinuationEpisodes(episodes = []) {
  return sortedEpisodes(episodes).filter((episode) => {
    const origin = String(episode?.origin || 'turn')
    return origin !== 'watcher' && !origin.startsWith('recipe')
  })
}

export function buildWorkContextProjection({ surfaceId, surface, budget = 'standard' }) {
  const eligible = eligibleContinuationEpisodes(surface?.episodes || [])
  const latest = eligible[0] || null
  const summary = cleanText(
    rewriteBoardClaims(latest?.summary || ''),
    budget === 'full' ? 500 : 300,
  )
  if (!summary) return null

  const occurredAt = Number(latest?.startedAt || 0) || null
  const date = occurredAt ? formatDate(occurredAt) : 'unknown date'
  return {
    surfaceId,
    text: `Last saved work on this surface (${date}): ${summary}`,
    source: 'surface_episode',
    evidence: latest?.id ? [{ kind: 'episode', id: latest.id, surfaceId, occurredAt }] : [],
    occurredAt,
  }
}

export function isRelationshipEligibleFact(fact) {
  return eligibleRelationshipFacts([fact]).length === 1
}

export function formatRelationshipFacts(facts = [], budget = 'standard') {
  const limit = budget === 'full' ? 16 : 10
  const eligible = eligibleRelationshipFacts(facts).slice(0, limit)
  if (!eligible.length) return null
  return eligible.map((fact) => {
    const prefix = fact.type === 'preference' ? 'Preference: ' : ''
    return `- ${prefix}${cleanText(fact.content, 300)}`
  }).filter((line) => line !== '- ').join('\n') || null
}

export function buildRelationshipContextProjection({ storedPortrait, facts = [], budget = 'standard' }) {
  const limit = budget === 'full' ? 16 : 10
  const eligible = eligibleRelationshipFacts(facts).slice(0, limit)
  const record = projectRelationshipContext({
    facts: eligible,
    previousPortrait: storedPortrait,
  })
  if (!record.text) return null
  return {
    ...record,
    source: storedPortrait?.text === record.text ? 'stored' : 'projected',
    factCount: eligible.length,
    updatedAt: storedPortrait?.updatedAt || null,
  }
}

export function formatReminders(facts = []) {
  const reminders = facts.filter((fact) => fact.type === 'reminder' && !fact.executed)
  if (!reminders.length) return null
  return reminders.slice(0, 5).map((fact) => `- ${cleanText(fact.content, 300)}`).join('\n')
}

export function formatAgentNotes(facts = [], budget = 'standard') {
  if (budget === 'minimal') return null
  const notes = facts.filter((fact) => fact.type === 'note')
  if (!notes.length) return null
  return notes.slice(-5).map((fact) => `- ${cleanText(fact.content, 300)}`).join('\n')
}

export function formatConversation(conversation = [], budget = 'standard') {
  if (!conversation.length) return null
  const limit = budget === 'full' ? 12 : budget === 'standard' ? CONVERSATION_MESSAGE_LIMIT : 3
  return conversation.slice(-limit).map((message) => {
    const role = message.role === 'user' ? 'User' : 'Em'
    return `${role}: ${cleanText(message.content, CONVERSATION_MESSAGE_CHAR_CAP)}`
  }).join('\n')
}

export function formatEpisodes(episodes = [], budget = 'standard') {
  if (!episodes.length) return null
  const limit = budget === 'full' ? 10 : budget === 'standard' ? 6 : 2
  return sortedEpisodes(episodes).slice(0, limit).map((episode) => {
    const date = episode.startedAt ? formatDate(episode.startedAt, 'unknown') : 'unknown'
    return `- **${date}**: ${cleanText(episode.summary, budget === 'full' ? 500 : 300) || 'No summary'}`
  }).join('\n')
}

export function buildSessionBriefing(surface) {
  const openThread = formatOpenThreadFromEpisodes(eligibleContinuationEpisodes(surface?.episodes || []))
  if (!openThread) return null
  return `**Last saved work on this surface**: ${openThread}`
}

export function formatObserverReading(surface, { includeCanvasEvolution = false, budget = 'standard' } = {}) {
  if (!includeCanvasEvolution || budget === 'minimal') return null
  return formatCanvasEvolutionForPrompt({
    reading: surface?.meta?.canvasEvolution || null,
    timeline: surface?.meta?.canvasTimeline || [],
    timelineLimit: budget === 'full' ? 5 : 3,
  })
}

export function formatLivingWorkForPrompt(context = {}) {
  const sections = []
  const workText = context.workContext?.text || context.workContext || (
    context.openThread
      ? `Last saved work on this surface: ${cleanText(rewriteBoardClaims(context.openThread), 500)}`
      : null
  )
  // Eligible facts (via relationshipContext / portrait / identity) may shape
  // Collaborator Context. The stored portrait is a replaceable view only —
  // never prompt authority after erase, exclude, or an empty evidence set.
  const relationshipText = context.relationshipContext?.text
    || context.relationshipContext
    || context.portrait
    || assemblePortraitText({
      storedPortrait: null,
      identity: context.identity,
    })

  if (workText) {
    sections.push(
      `## Current Surface Continuity\nHistorical context for this surface. The live scene is the only authority for what is on the canvas now. Do not treat this as a task.\n${workText}`,
    )
  }
  if (relationshipText) {
    sections.push(
      `## Collaborator Context\nSlow, revisable person context — not a diagnosis, not board state, and not a brief to advance.\n${relationshipText}`,
    )
  }
  if (context.reminders) {
    sections.push(`## Reminders (from previous sessions)\nPrior notes from earlier sessions. Do not act on them or announce them unless the current message asks.\n${context.reminders}`)
  }
  if (context.conversationSummary) {
    sections.push(`## Conversation Context\nEarlier chat on this surface, for orientation. The current user message is the live turn.\n${context.conversationSummary}`)
  }

  const included = []
  let totalChars = LIVING_WORK_CONTEXT_PREAMBLE.length + 2
  for (const section of sections) {
    const sectionSize = section.length + 2
    if (totalChars + sectionSize > LIVING_WORK_CHAR_BUDGET && included.length > 0) break
    included.push(section)
    totalChars += sectionSize
  }
  if (!included.length) return ''
  return `${LIVING_WORK_CONTEXT_PREAMBLE}\n\n${included.join('\n\n')}`
}
