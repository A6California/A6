import { describe, expect, it } from 'vitest'
import {
  cleanTraceLine,
  formatTurnDuration,
  collapseTraceSteps,
  liveTraceLines,
  traceSummary,
} from '../src/services/museTraceSteps.js'

const FOUNDER_TURN = [
  'Adding shapes to the canvas.',
  'Placing note',
  'Adding shapes to the canvas.',
  'Placing note',
  'Adding shapes to the canvas.',
  'Placing note',
  'Scanning the canvas.',
  'Editing canvas text.',
  'Updating the board',
  'Scanning the canvas.',
  'Checking the layout.',
]

describe('emTraceSteps', () => {
  it('cleans spacing and trailing full stops', () => {
    expect(cleanTraceLine('  Scanning   the canvas.. ')).toBe('Scanning the canvas')
  })

  it('folds back-to-back repeats into one counted row', () => {
    expect(collapseTraceSteps(['Reading', 'Reading.', 'Reading', 'Done', 'Thinking...', 'Writing'])).toEqual([
      { text: 'Reading', count: 3 },
      { text: 'Writing', count: 1 },
    ])
  })

  it('folds a repeating pair into its two rows with the count', () => {
    const rows = collapseTraceSteps(FOUNDER_TURN)
    expect(rows).toEqual([
      { text: 'Adding shapes to the canvas', count: 3 },
      { text: 'Placing note', count: 3 },
      { text: 'Scanning the canvas', count: 1 },
      { text: 'Editing canvas text', count: 1 },
      { text: 'Updating the board', count: 1 },
      { text: 'Scanning the canvas', count: 1 },
      { text: 'Checking the layout', count: 1 },
    ])
  })

  it('leaves a single pair and non-repeating runs alone', () => {
    expect(collapseTraceSteps(['A', 'B', 'A', 'C']).map((r) => r.text)).toEqual(['A', 'B', 'A', 'C'])
    expect(collapseTraceSteps([])).toEqual([])
    expect(collapseTraceSteps(undefined)).toEqual([])
  })

  it('shows at most two live lines, newest marked current', () => {
    expect(liveTraceLines(FOUNDER_TURN, 'Checking the layout.')).toEqual([
      { text: 'Scanning the canvas', current: false },
      { text: 'Checking the layout', current: true },
    ])
    expect(liveTraceLines(['Reading the board'], 'Still working')).toEqual([
      { text: 'Reading the board', current: false },
      { text: 'Still working', current: true },
    ])
    expect(liveTraceLines([], 'Thinking about the layout')).toEqual([
      { text: 'Thinking about the layout', current: true },
    ])
    expect(liveTraceLines([], '')).toEqual([])
  })

  it('summarises the turn as the last step plus a row count', () => {
    const summary = traceSummary(FOUNDER_TURN)
    expect(summary.label).toBe('Checking the layout')
    expect(summary.count).toBe(7)
    expect(traceSummary(['Stopped'])).toMatchObject({ label: 'Stopped', count: 1 })
    expect(traceSummary([])).toBeNull()
  })
})

describe('formatTurnDuration', () => {
  it('shows seconds under a minute and m + padded seconds above', () => {
    expect(formatTurnDuration(8_000)).toBe('8s')
    expect(formatTurnDuration(42_900)).toBe('42s')
    expect(formatTurnDuration(65_000)).toBe('1m 05s')
    expect(formatTurnDuration(600_000)).toBe('10m 00s')
  })

  it('shows nothing under a second or without a time', () => {
    expect(formatTurnDuration(0)).toBe('')
    expect(formatTurnDuration(999)).toBe('')
    expect(formatTurnDuration(undefined)).toBe('')
    expect(formatTurnDuration(-5_000)).toBe('')
  })
})

describe('missedEditsLine', () => {
  it('shows a quiet count only when an edit did not land', async () => {
    const { missedEditsLine } = await import('../src/services/museTraceSteps.js')
    expect(missedEditsLine(null)).toBeNull()
    expect(missedEditsLine({ attempted: 2, landed: 2, missing: [] })).toBeNull()
    expect(missedEditsLine({ attempted: 2, landed: 1, missing: [{ text: '"Timeline" not added', reason: 'timed out' }] }))
      .toEqual({ label: "1 edit didn't land: timed out", rows: ['"Timeline" not added (timed out)'] })
    expect(missedEditsLine({ attempted: 5, landed: 2, missing: [] }).label).toBe("3 edits didn't land")
  })
})
