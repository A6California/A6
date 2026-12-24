import { describe, expect, it } from 'vitest'

import {
  cappedEmThinking,
  reasoningModeProgressText,
  resolveEmReasoningForModel,
  resolveEmReasoningMode,
} from './reasoningEffortPolicy.js'
import { resolveFrontierConsequentialAction } from './consequentialActionPolicy.js'

function resolveFrontierReasoning(userText) {
  const consequence = resolveFrontierConsequentialAction({ userText })
  return resolveEmReasoningMode({
    operatingMode: consequence.operatingMode,
    consequenceReasons: consequence.reasons,
    userText,
  })
}

describe('Em reasoning effort policy', () => {
  it('keeps ordinary paper conversation fast', () => {
    expect(resolveEmReasoningMode({
      userText: 'What is the main idea of this paper?',
    })).toBe('fast')
  })

  it('uses deliberate mode without deep research for recoverability work', () => {
    expect(resolveEmReasoningMode({
      operatingMode: 'deliberate',
      consequenceReasons: ['recoverability'],
      userText: 'Preserve this report and add the links below it.',
    })).toBe('deliberate')
  })

  it('uses deep research for evidence placement across a PDF', () => {
    expect(resolveEmReasoningMode({
      operatingMode: 'deliberate',
      consequenceReasons: ['evidence_claim', 'scope_complexity'],
      userText: 'Pin each concept to the most relevant page in this PDF.',
    })).toBe('deep_research')
  })

  it('uses deep research for cross-paper synthesis even without a mutation', () => {
    expect(resolveEmReasoningMode({
      userText: 'Compare the methods and conflicting findings across these four papers.',
    })).toBe('deep_research')
  })

  it.each([
    [
      'evidence placement',
      'Place concepts 1, 2, and 3 beside the PDF page containing the strongest evidence for each. Inspect the full paper before you move them.',
      'deep_research',
    ],
    [
      'broad evidence mapping',
      'Across the full 26-page paper, match every concept note to its best supporting page and place it there. Verify the evidence first.',
      'deep_research',
    ],
    [
      'reversible PDF layout',
      'Arrange all 26 pages in reading order, eight per row with 100px between rows.',
      'fast',
    ],
    [
      'reporting existing placements',
      'List the current provisional page placement for each concept. No changes.',
      'fast',
    ],
    [
      'broad report restructuring',
      'Restructure the report and all four milestone notes into one coherent story. Update the report and move or remove notes as needed, but preserve the underlying research.',
      'deliberate',
    ],
  ])('routes the frontier control for %s', (_name, userText, expected) => {
    expect(resolveFrontierReasoning(userText)).toBe(expected)
  })

  it('maps Terra and Gemini 3.8 Flash from low to medium to high while preserving other model defaults', () => {
    expect(resolveEmReasoningForModel({
      model: 'openai/gpt-5.6-terra',
      reasoningMode: 'fast',
    })).toEqual({ effort: 'low' })
    expect(resolveEmReasoningForModel({
      model: 'openai/gpt-5.6-terra',
      reasoningMode: 'deliberate',
    })).toEqual({ effort: 'medium' })
    expect(resolveEmReasoningForModel({
      model: 'openai/gpt-5.6-terra',
      reasoningMode: 'deep_research',
    })).toEqual({ effort: 'high' })
    for (const [reasoningMode, effort] of [
      ['fast', 'low'], ['deliberate', 'medium'], ['deep_research', 'high'],
    ]) {
      expect(resolveEmReasoningForModel({
        model: 'google/gemini-3.8-flash', reasoningMode,
      })).toEqual({ effort })
    }
    expect(resolveEmReasoningForModel({
      model: 'anthropic/claude-sonnet-5',
      reasoningMode: 'deep_research',
    })).toBeUndefined()
  })

  it('communicates extra thinking without exposing classifier jargon', () => {
    expect(reasoningModeProgressText('deep_research'))
      .toBe('Switching to deeper research thinking.')
    expect(reasoningModeProgressText('deliberate')).toBe('Taking a closer look.')
    expect(reasoningModeProgressText('fast')).toBeNull()
  })
})

describe('thinking cap for models with no setting (A6-629)', () => {
  it('keeps thinking low on a fast turn and medium on a closer look', () => {
    expect(cappedEmThinking('fast')).toEqual({ effort: 'low' })
    expect(cappedEmThinking()).toEqual({ effort: 'low' })
    expect(cappedEmThinking('deliberate')).toEqual({ effort: 'medium' })
    expect(cappedEmThinking('deep_research')).toEqual({ effort: 'medium' })
  })
})
