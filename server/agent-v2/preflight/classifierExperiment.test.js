import { describe, expect, it } from 'vitest'

import { GOLD_CASES } from './goldCases.js'
import {
  JEV_MODEL,
  buildJevBody,
  classifyDeterministic,
  extractJsonObject,
  formatReport,
  parseJevResponse,
  parseOssContent,
  parseOssMessage,
  runPreflightExperiment,
  scorePrediction,
  verdictFor,
} from './classifierExperiment.js'
import { COTHINKING_MOVEMENT, COTHINKING_POSTURE } from './cothinkingExperiment.js'

describe('preflight classifier experiment', () => {
  it('locks the gold set to the current deterministic preflight', () => {
    for (const goldCase of GOLD_CASES) {
      const got = classifyDeterministic(goldCase)
      expect({ id: goldCase.id, intent: got.intent, skill: got.skill, effort: got.effort })
        .toEqual({ id: goldCase.id, ...goldCase.expect })
      if (goldCase.hardGate) expect(got.hardGate).toBe(true)
    }
  })

  it('asks Jev for intent, skill, and effort as choice questions', () => {
    const body = buildJevBody(GOLD_CASES[0])
    expect(body.model).toBe(JEV_MODEL)
    expect(body.state.user_text).toBe(GOLD_CASES[0].text)
    expect(body.questions.intent.type).toBe('choice')
    expect(body.questions.skill.type).toBe('choice')
    expect(body.questions.effort.type).toBe('choice')
    expect(body.questions.skill.criteria.none).toBeTruthy()
  })

  it('reads a Jev decisions payload, including confidence', () => {
    const parsed = parseJevResponse({
      answers: {
        intent: { type: 'choice', choice: 'mutation', confidence: 0.91, probabilities: { mutation: 0.91, informational: 0.09 } },
        skill: { type: 'choice', choice: 'meeting-notes', confidence: 0.8 },
        effort: { type: 'choice', choice: 'fast', confidence: 0.7 },
      },
      usage: { cost: 0.00002 },
    })
    expect(parsed).toMatchObject({
      intent: 'mutation',
      skill: 'meeting-notes',
      effort: 'fast',
      cost: 0.00002,
    })
    expect(parsed.confidence.intent).toBe(0.91)
  })

  it('reads the full probability split per question, known labels only', () => {
    const parsed = parseJevResponse({
      answers: {
        effort: { choice: 'deep_research', confidence: 0.36, probabilities: { fast: 0.3, deliberate: 0.34, deep_research: 0.36, bogus: 0.9 } },
        board: { choice: 'none', probabilities: { none: 0.876, look: 0.124 } },
        intent: { choice: 'mutation' },
      },
    })
    expect(parsed.probabilities.effort).toEqual({ fast: 0.3, deliberate: 0.34, deep_research: 0.36 })
    expect(parsed.probabilities.board).toEqual({ none: 0.88, look: 0.12 })
    expect(parsed.probabilities.intent).toBeNull()
    expect(parsed.probabilities.posture).toBeNull()
    expect(parsed.confidence.effort).toBe(0.36)
    expect(parsed.confidence.board).toBe(0.876)
  })

  it('asks the pilot posture and movement questions with the pilot wording', () => {
    const body = buildJevBody(GOLD_CASES[0])
    expect(body.questions.posture.criteria).toBe(COTHINKING_POSTURE)
    expect(body.questions.movement.criteria).toBe(COTHINKING_MOVEMENT)
    const parsed = parseJevResponse({
      answers: {
        effort: { choice: 'fast', confidence: 0.9 },
        posture: { choice: 'exploring', confidence: 0.72 },
        movement: { choice: 'active', confidence: 0.95 },
      },
    })
    expect(parsed).toMatchObject({ posture: 'exploring', movement: 'active' })
    expect(parsed.confidence).toMatchObject({ posture: 0.72, movement: 0.95 })
    const odd = parseJevResponse({ answers: { posture: { choice: 'drifting' }, movement: { choice: 'lots' } } })
    expect(odd).toMatchObject({ posture: null, movement: null })
  })

  it('reads fenced chat JSON and hyphenates skill names', () => {
    const parsed = parseOssContent('Sure.\n```json\n{"intent":"informational","skill":"meeting notes","effort":"fast"}\n```')
    expect(parsed).toMatchObject({ intent: 'informational', skill: 'meeting-notes', effort: 'fast' })
    expect(extractJsonObject('no object here')).toBeNull()
    expect(parseOssContent('I would say mutation.')).toMatchObject({ error: 'Chat model did not return JSON' })
    expect(parseOssMessage({
      content: null,
      reasoning: 'The label is {"intent":"repair","skill":"none","effort":"fast"}',
    })).toMatchObject({ intent: 'repair', skill: 'none', effort: 'fast' })
  })

  it('abstains when Jev is below the confidence floor and counts a confident miss', () => {
    const low = scorePrediction({
      intent: 'mutation',
      skill: 'none',
      effort: 'fast',
      confidence: { intent: 0.4, skill: 0.9, effort: 0.9 },
    }, { intent: 'mutation', skill: 'none', effort: 'fast' })
    expect(low.abstain).toBe(true)
    expect(low.allHit).toBe(true)

    const miss = scorePrediction({
      intent: 'informational',
      skill: 'none',
      effort: 'fast',
      confidence: { intent: 0.88, skill: 0.9, effort: 0.9 },
    }, { intent: 'mutation', skill: 'none', effort: 'fast' })
    expect(miss.abstain).toBe(false)
    expect(miss.allHit).toBe(false)
    expect(miss.hits.intent).toBe(false)
  })

  it('names a replace candidate only when soft hits are high and hard gates hold', () => {
    expect(verdictFor({
      cases: 10,
      errors: 0,
      abstains: 1,
      softDecided: 8,
      softHits: 8,
      softAccuracy: 1,
      hardSkillMisses: 0,
    })).toBe('replace-candidate')

    expect(verdictFor({
      cases: 10,
      errors: 0,
      abstains: 0,
      softDecided: 8,
      softHits: 7,
      softAccuracy: 0.875,
      hardSkillMisses: 2,
    })).toBe('shadow-with-fallback')

    expect(verdictFor({
      cases: 10,
      errors: 0,
      abstains: 0,
      softDecided: 8,
      softHits: 4,
      softAccuracy: 0.5,
      hardSkillMisses: 0,
    })).toBe('not-yet')

    expect(verdictFor({ cases: 4, errors: 4 })).toBe('unavailable')
  })

  it('scores a scripted Jev arm without calling the network', async () => {
    const sample = GOLD_CASES.find((item) => item.id === 'blue-note')
    const fetchImpl = async (url, options) => {
      const body = JSON.parse(options.body)
      expect(url).toContain('/api/alpha/decisions')
      expect(body.questions.intent.type).toBe('choice')
      return {
        ok: true,
        json: async () => ({
          answers: {
            intent: { choice: 'mutation', confidence: 0.93 },
            skill: { choice: 'none', confidence: 0.9 },
            effort: { choice: 'fast', confidence: 0.88 },
          },
          usage: { cost: 0.00001 },
        }),
      }
    }
    const report = await runPreflightExperiment({
      cases: [sample],
      apiKey: 'test-key',
      live: true,
      ossModels: [],
      fetchImpl,
      pauseMs: 0,
    })
    expect(report.arms.map((arm) => arm.id)).toEqual(['deterministic', 'jev'])
    expect(report.arms[1].verdict).toBe('replace-candidate')
    expect(report.arms[1].rows[0].score.allHit).toBe(true)
    expect(formatReport(report)).toContain('replace-candidate')
  })

  it('keeps the product override visible when the code label is the known miss', () => {
    const pin = GOLD_CASES.find((item) => item.id === 'pin-pdf')
    const prediction = {
      intent: 'mutation',
      skill: 'none',
      effort: 'deep_research',
      confidence: { intent: 0.8, skill: 0.8, effort: 0.8 },
    }
    const code = scorePrediction(prediction, pin.expect)
    const product = scorePrediction(prediction, { ...pin.expect, ...pin.product })
    expect(code.allHit).toBe(false)
    expect(product.allHit).toBe(true)
  })
})
