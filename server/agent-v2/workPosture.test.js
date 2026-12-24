import { describe, expect, it } from 'vitest'

import {
  estimateWorkPosture,
  isWorkPostureTraceEnabled,
} from './workPosture.js'

function currentTurn(text, history = []) {
  return estimateWorkPosture({
    messages: [
      { role: 'system', content: 'system' },
      ...history.flatMap(([user, assistant = 'ok']) => [
        { role: 'user', content: user },
        { role: 'assistant', content: assistant },
      ]),
      { role: 'user', content: text },
    ],
    latestUserText: text,
  })
}

describe('estimateWorkPosture', () => {
  it('reads ideation as exploration without changing behavior', () => {
    const result = currentTurn('I am not sure yet. Can we zoom back and explore three very different possibilities?')

    expect(result.dominant).toBe('exploring')
    expect(result.workWeights.exploring).toBeGreaterThan(result.workWeights.shaping)
    expect(result.stanceWeights.inspire).toBeGreaterThan(result.stanceWeights.facilitate)
    expect(result.behaviorApplied).toBe(false)
  })

  it('distinguishes shaping from committing', () => {
    const shaping = currentTurn('Help me synthesize these notes into a coherent six-page story arc and outline.')
    const committing = currentTurn('Choose the strongest option, finalize it, and go ahead with the change.')

    expect(shaping.dominant).toBe('shaping')
    expect(committing.dominant).toBe('committing')
    expect(committing.stanceWeights.guide).toBeGreaterThan(committing.stanceWeights.inspire)
  })

  it('uses recent user turns as inertia rather than resetting on an ambiguous turn', () => {
    const result = currentTurn('Can you summarize where we are?', [
      ['I am still exploring what this ambient semantic canvas could become.'],
      ['What if we challenge the current framing and look at very different precedents?'],
    ])

    expect(result.continuity.applied).toBe(true)
    expect(result.continuity.priorTurnsUsed).toBe(2)
    expect(result.priorArcWeights.exploring).toBeGreaterThan(result.priorArcWeights.committing)
    expect(result.workWeights.exploring).toBeGreaterThan(result.workWeights.committing)
  })

  it('keeps evidence labels but never returns user text', () => {
    const privatePhrase = 'PRIVATE-UNIQUE-PHRASE'
    const result = currentTurn(`Help me revisit earlier work about ${privatePhrase}.`)

    expect(JSON.stringify(result)).not.toContain(privatePhrase)
    expect(result.evidence).toContain('orienting:resume-thread')
  })

  it('reads a completed update and sign-off as no movement invitation', () => {
    const result = currentTurn("Okay—done. I pinged Hans and I'll add the ceramics photos later today. Cheers.")

    expect(result.movementInvitation.dominant).toBe('none')
    expect(result.movementInvitation.weights.none).toBeGreaterThan(result.movementInvitation.weights.active)
    expect(result.movementInvitation.evidence).toContain('none:closure')
  })

  it('reads deliberate incubation as a light movement invitation', () => {
    const result = currentTurn('Good to sit with the glaze results for a bit. My takeaway is that bisque ware must stay clean.')

    expect(result.movementInvitation.dominant).toBe('light')
    expect(result.movementInvitation.weights.light).toBeGreaterThan(result.movementInvitation.weights.active)
    expect(result.movementInvitation.evidence).toContain('light:incubation')
  })

  it('reads an explicit collaborative request as active movement', () => {
    const result = currentTurn('Help me explore three directions, then organize the strongest one into an outline.')

    expect(result.movementInvitation.dominant).toBe('active')
    expect(result.movementInvitation.weights.active).toBeGreaterThan(result.movementInvitation.weights.light)
    expect(result.movementInvitation.evidence).toContain('active:explicit-help')
  })

  it('does not make movement invitation sticky across turns', () => {
    const result = currentTurn('Thanks, let us leave it there for now.', [
      ['Help me actively explore and organize several new directions.'],
    ])

    expect(result.workWeights.exploring).toBeGreaterThan(0)
    expect(result.movementInvitation.dominant).toBe('none')
  })
})

describe('isWorkPostureTraceEnabled', () => {
  it('defaults on for local and Preview, off for Production', () => {
    expect(isWorkPostureTraceEnabled({ NODE_ENV: 'development' })).toBe(true)
    expect(isWorkPostureTraceEnabled({ NODE_ENV: 'production', VERCEL_ENV: 'preview' })).toBe(true)
    expect(isWorkPostureTraceEnabled({ NODE_ENV: 'production', VERCEL_ENV: 'production' })).toBe(false)
  })

  it('allows explicit opt-in and opt-out', () => {
    expect(isWorkPostureTraceEnabled({ MUSE_WORK_POSTURE_SHADOW: 'true' })).toBe(true)
    expect(isWorkPostureTraceEnabled({ MUSE_WORK_POSTURE_SHADOW: '0', VERCEL_ENV: 'preview' })).toBe(false)
  })
})
