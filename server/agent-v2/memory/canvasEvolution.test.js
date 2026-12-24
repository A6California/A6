import { describe, it, expect } from 'vitest'
import {
  appendTimelineEntry,
  buildTimelineEntry,
  formatCanvasEvolutionForPrompt,
  formatTimelineLines,
  markLatestNarrated,
  updateCanvasReading,
  MAX_TIMELINE_ENTRIES,
} from './canvasEvolution.js'

function diff(overrides = {}) {
  return {
    kind: 'add',
    counts: { added: 2, removed: 0, edited: 0, moved: 0 },
    labels: ['Ferry times', 'Del Mare house'],
    ...overrides,
  }
}

describe('canvas timeline', () => {
  it('records a quiet tick so silence does not lose the history', () => {
    const entry = buildTimelineEntry({ diff: diff(), at: 1000, narrated: false })
    expect(entry).toMatchObject({ at: 1000, kind: 'add', added: 2, narrated: false })
    expect(entry.labels).toEqual(['Ferry times', 'Del Mare house'])
  })

  it('keeps the timeline bounded, dropping the oldest entries', () => {
    let timeline = []
    for (let i = 0; i < MAX_TIMELINE_ENTRIES + 5; i++) {
      timeline = appendTimelineEntry(timeline, buildTimelineEntry({ diff: diff(), at: i }))
    }
    expect(timeline).toHaveLength(MAX_TIMELINE_ENTRIES)
    expect(timeline[0].at).toBe(5)
  })

  it('flags the latest entry once the observer speaks', () => {
    const timeline = appendTimelineEntry([], buildTimelineEntry({ diff: diff(), at: 1 }))
    expect(markLatestNarrated(timeline)[0].narrated).toBe(true)
    expect(markLatestNarrated([])).toEqual([])
  })

  it('formats chronology lines with relative stamps and the shared vocabulary', () => {
    const now = 10 * 60_000
    const lines = formatTimelineLines(
      [
        buildTimelineEntry({ diff: diff(), at: now - 9 * 60_000 }),
        buildTimelineEntry({ diff: diff({ kind: 'edit', counts: { added: 0, removed: 0, edited: 1, moved: 0 }, labels: ['Ferry 11am'] }), at: now }),
      ],
      { now },
    )
    expect(lines[0]).toBe('9m ago: Added Ferry times, Del Mare house')
    expect(lines[1]).toBe('just now: Rewrote Ferry 11am')
  })

  it('records cluster reorganisation so the chronology can name it', () => {
    const merged = buildTimelineEntry({
      diff: diff({ kind: 'move', counts: { added: 0, removed: 0, edited: 0, moved: 4 } }),
      delta: { structuralSignals: ['clusters_merged'] },
      at: 1000,
    })
    expect(merged.structure).toBe('grouped')

    const split = buildTimelineEntry({
      diff: diff(),
      delta: { structuralSignals: ['clusters_split'] },
      at: 1000,
    })
    expect(split.structure).toBe('separated')

    expect(buildTimelineEntry({ diff: diff(), delta: { structuralSignals: [] }, at: 1 }).structure)
      .toBeUndefined()
  })
})

describe('updateCanvasReading', () => {
  it('opens a reading on the first observation', () => {
    const reading = updateCanvasReading({
      previous: null,
      observation: { throughLine: 'A family record of the Sea Ranch day', traceLine: 'Beach notes gathering' },
      at: 500,
    })
    expect(reading).toMatchObject({
      throughLine: 'A family record of the Sea Ranch day',
      stance: 'open',
      revision: 0,
      observedCount: 1,
      lastShift: 'Beach notes gathering',
    })
  })

  it('confirms without inflating the revision count', () => {
    const first = updateCanvasReading({
      previous: null,
      observation: { throughLine: 'Planning the launch' },
    })
    const second = updateCanvasReading({
      previous: first,
      observation: { throughLine: 'Planning the launch', stance: 'confirm' },
    })
    expect(second.stance).toBe('confirm')
    expect(second.revision).toBe(0)
    expect(second.observedCount).toBe(2)
  })

  it('counts a genuine change of mind as a revision', () => {
    const first = updateCanvasReading({ previous: null, observation: { throughLine: 'Planning the launch' } })
    const second = updateCanvasReading({
      previous: first,
      observation: { throughLine: 'Actually a family trip record', stance: 'revise' },
    })
    expect(second.stance).toBe('revise')
    expect(second.revision).toBe(1)
  })

  it('carries the prior reading forward when the observer offers nothing new', () => {
    const first = updateCanvasReading({
      previous: null,
      observation: { throughLine: 'Planning the launch', nextHypothesis: 'No owner named yet' },
    })
    const second = updateCanvasReading({ previous: first, observation: {} })
    expect(second.throughLine).toBe('Planning the launch')
    expect(second.openThread).toBe('No owner named yet')
    expect(second.stance).toBe('confirm')
  })

  it('falls back to canvasIntent when no through-line is given', () => {
    const reading = updateCanvasReading({ previous: null, observation: { canvasIntent: 'Comparing beach houses' } })
    expect(reading.throughLine).toBe('Comparing beach houses')
  })
})

describe('formatCanvasEvolutionForPrompt', () => {
  it('renders the reading and a short chronology', () => {
    const now = 60_000
    const out = formatCanvasEvolutionForPrompt({
      reading: {
        throughLine: 'A family record of the Sea Ranch day',
        lastShift: 'Beach photos joined the notes',
        openThread: 'No date on the board yet',
      },
      timeline: [buildTimelineEntry({ diff: diff(), at: now })],
      now,
    })
    expect(out).toContain('Through-line: A family record of the Sea Ranch day')
    expect(out).toContain('Latest shift: Beach photos joined the notes')
    expect(out).toContain('Open thread: No date on the board yet')
    expect(out).toContain('Chronology (observed ticks):')
  })

  it('returns nothing when there is nothing observed yet', () => {
    expect(formatCanvasEvolutionForPrompt({ reading: null, timeline: [] })).toBeNull()
  })

  it('stays within the character ceiling', () => {
    const out = formatCanvasEvolutionForPrompt({
      reading: { throughLine: 'x'.repeat(400), lastShift: 'y'.repeat(400), openThread: 'z'.repeat(400) },
      timeline: Array.from({ length: 20 }, (_, i) => buildTimelineEntry({ diff: diff(), at: i })),
      maxChars: 700,
    })
    expect(out.length).toBeLessThanOrEqual(700)
  })
})
