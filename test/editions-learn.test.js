import { describe, expect, it } from 'vitest'
import { applyLearnedSpecimen, diffDeliveredEdition, revertEditionSpecimen } from '../src/editions/learn.js'
import { normalizeEdition } from '../src/vault/editions.js'

function makeEditionWithDelivered() {
  return normalizeEdition({
    id: 'morning-brief',
    name: 'Morning Brief',
    intent: 'Short brief on HCI papers.',
    version: 1,
    specimen: {
      bounds: { w: 720, h: 900 },
      shapes: [
        {
          slotId: 's1',
          role: 'rewrite',
          type: 'document',
          dx: 0,
          dy: 0,
          w: 720,
          h: 900,
          parentSlotId: null,
          props: {
            title: 'Morning Brief',
            content: '<h2>Papers</h2><p>...</p><h2>Signals</h2><p>...</p><h2>Question</h2><p>...</p>',
            background: '#FBF8F4',
            shadow: true,
          },
          example: {
            title: 'Morning Brief',
            headings: ['Papers', 'Signals', 'Question'],
          },
        },
      ],
    },
    lastDelivered: {
      surfaceId: 'daily-2026-11-24',
      runDate: '2026-11-24',
      deliveredAt: '2026-11-24T14:00:00.000Z',
      version: 1,
      learnedApplied: false,
      shapes: [
        {
          shapeId: 'doc-delivered',
          slotId: 's1',
          role: 'rewrite',
          type: 'document',
          x: 120,
          y: 120,
          w: 720,
          h: 900,
          props: {
            title: 'Morning Brief',
            content: '<h2>Papers</h2><p>Paper A.</p><h2>Signals</h2><p>Signal B.</p><h2>Question</h2><p>Q?</p>',
            background: '#FBF8F4',
            shadow: true,
          },
          headings: ['Papers', 'Signals', 'Question'],
        },
      ],
    },
  })
}

describe('Editions passive learning and revert', () => {
  it('auto-learns resize, recolor, shadow toggle, and removed section heading', () => {
    const edition = makeEditionWithDelivered()
    const editedBoard = {
      'doc-delivered': {
        id: 'doc-delivered',
        type: 'document',
        x: 120,
        y: 120,
        w: 580,
        h: 720,
        props: {
          title: 'Morning Brief',
          content: '<h2>Papers</h2><p>Paper A.</p><h2>Question</h2><p>Q?</p>',
          background: '#FBF1EE',
          shadow: false,
        },
      },
    }

    const diff = diffDeliveredEdition(edition, editedBoard)
    expect(diff.outcome).toBe('edited')
    expect(diff.nextSpecimen.shapes[0].w).toBe(580)
    expect(diff.nextSpecimen.shapes[0].h).toBe(720)
    expect(diff.nextSpecimen.shapes[0].props.background).toBe('#FBF1EE')
    expect(diff.nextSpecimen.shapes[0].props.shadow).toBe(false)
    expect(diff.nextSpecimen.shapes[0].example.headings).toEqual(['Papers', 'Question'])
    expect(diff.summaryLine).toContain('resized to 580×720')
    expect(diff.summaryLine).toContain('removed section "Signals"')

    const promoted = applyLearnedSpecimen(edition, diff.nextSpecimen, diff.summaryLine)
    expect(promoted.version).toBe(2)
    expect(promoted.history).toHaveLength(1)

    const reverted = revertEditionSpecimen(promoted)
    expect(reverted.ok).toBe(true)
    expect(reverted.edition.specimen.shapes[0].w).toBe(720)
    expect(reverted.edition.specimen.shapes[0].props.background).toBe('#FBF8F4')
    expect(reverted.edition.specimen.shapes[0].props.shadow).toBe(true)
  })

  it('ignores everyday body prose edits so scratch notes never leak into tomorrow', () => {
    const edition = makeEditionWithDelivered()
    const annotatedBoard = {
      'doc-delivered': {
        id: 'doc-delivered',
        type: 'document',
        x: 120,
        y: 120,
        w: 720,
        h: 900,
        props: {
          title: 'Morning Brief',
          content: '<h2>Papers</h2><p>Paper A. Note to self: call Alex at 3pm!</p><h2>Signals</h2><p>Signal B.</p><h2>Question</h2><p>My Tuesday answer.</p>',
          background: '#FBF8F4',
          shadow: true,
        },
      },
    }

    const diff = diffDeliveredEdition(edition, annotatedBoard)
    expect(diff.outcome).toBe('kept')
    expect(diff.changes).toEqual([])
  })

  it('treats full deletion as dismissed and never learns an empty specimen', () => {
    const edition = makeEditionWithDelivered()
    const diff = diffDeliveredEdition(edition, {})
    expect(diff.outcome).toBe('dismissed')
    expect(diff.nextSpecimen).toBeUndefined()
  })
})
