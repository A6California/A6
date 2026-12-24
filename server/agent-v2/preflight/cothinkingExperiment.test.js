import { describe, expect, it } from 'vitest'

import {
  INVALID_BASELINE_JUDGE_IDS,
  buildCothinkingEpisode,
  buildCothinkingJevBody,
  lexicalCoThinking,
  parseCothinkingJev,
  scoreCothinkingCase,
  summarizeCothinking,
  workSurfaceBrief,
} from './cothinkingExperiment.js'

const board = {
  title: 'Studio',
  shapes: {
    doc: {
      id: 'doc',
      type: 'document',
      x: 0,
      y: 10,
      props: { title: 'Kiln notes', content: '<p>Keep the clay open. Email me at person@example.com</p>' },
    },
    note: {
      id: 'note',
      type: 'note',
      x: 20,
      y: 0,
      props: { text: 'Add a note about the foot of the bowl.' },
    },
    photo: {
      id: 'photo',
      type: 'image',
      x: 40,
      y: 0,
      meta: { visualSummary: 'A bowl on a wooden table.' },
    },
  },
}

describe('co-thinking Jev experiment', () => {
  it('asks Jev for posture, movement, and shift without entering the Em loop', () => {
    const episode = buildCothinkingEpisode({
      currentUser: 'Help me explore what this bowl could become. Do not change the board.',
      priorMessages: [{ role: 'user', content: 'I am just looking at the kiln notes.' }],
      board,
    })
    const body = buildCothinkingJevBody(episode.with_board)
    expect(body.questions.posture.type).toBe('choice')
    expect(body.questions.movement.type).toBe('choice')
    expect(body.questions.shift.type).toBe('choice')
    expect(body.state.episode.focus.objects.map((item) => item.ref)).toEqual(['doc', 'note', 'photo'])
    expect(JSON.stringify(body)).not.toContain('person@example.com')
    expect(body.state.episode.attention.selected_at_turn).toBe('not_recorded')
  })

  it('keeps the board brief inside its caps', () => {
    const shapes = {}
    for (let index = 0; index < 8; index += 1) {
      shapes[`doc-${index}`] = {
        id: `doc-${index}`,
        type: 'document',
        x: index,
        y: index,
        props: { title: `Doc ${index}`, content: 'clay bowl kiln notes' },
      }
    }
    const brief = workSurfaceBrief({ title: 'Overflow', shapes }, 'clay bowl')
    expect(brief.objects.filter((item) => item.kind === 'document')).toHaveLength(3)
    expect(brief.omitted_relevant_candidates).toBe(5)
  })

  it('scores a scripted Jev answer against the lexical read and drops the bad judge', () => {
    const lexical = lexicalCoThinking({
      latestUserText: 'Add a note about the foot of the bowl.',
    })
    expect(lexical.movement).toBe('active')
    const prediction = {
      posture: { choice: 'committing', confidence: 0.8, accepted: true },
      movement: { choice: 'active', confidence: 0.9, accepted: true },
      shift: { choice: 'stay', confidence: 0.4, accepted: false },
    }
    const item = {
      id: 'references-place-note',
      lexical,
      judge: { posture: 'committing', movement: 'none', shift: 'stay' },
      jev_chat: prediction,
      jev_board_v1: prediction,
      jev_board: prediction,
    }
    item.score = scoreCothinkingCase(item)
    expect(INVALID_BASELINE_JUDGE_IDS.has(item.id)).toBe(true)
    expect(item.score.judge_valid_for_aggregate).toBe(false)
    const summary = summarizeCothinking([item])
    expect(summary.valid_judge_cases).toBe(0)
    expect(summary.excluded_judge_cases).toEqual(['references-place-note'])
  })

  it('parses a decisions payload and abstains under the confidence floor', () => {
    const parsed = parseCothinkingJev({
      answers: {
        posture: { choice: 'exploring', confidence: 0.72 },
        movement: { choice: 'light', confidence: 0.41 },
        shift: { choice: 'invite_shape', probabilities: { invite_shape: 0.2, stay: 0.8 } },
      },
      usage: { cost: 0.00002 },
    }, 180)
    expect(parsed.posture).toMatchObject({ choice: 'exploring', accepted: true })
    expect(parsed.movement.accepted).toBe(false)
    expect(parsed.shift).toMatchObject({ choice: 'invite_shape', confidence: 0.8, accepted: true })
    expect(parsed.cost_usd).toBe(0.00002)
    expect(parsed.ms).toBe(180)
  })
})
