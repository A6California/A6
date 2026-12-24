import { describe, expect, it } from 'vitest'
import { summarizeSelection } from '../src/components/museSelectionSummary.js'

describe('summarizeSelection', () => {
  it('returns null when nothing is selected', () => {
    expect(summarizeSelection(new Set(), {})).toBeNull()
  })

  it('names a single selected note from its text', () => {
    expect(summarizeSelection(new Set(['n1']), {
      n1: { type: 'note', props: { text: 'Saturday Memory' } },
    })).toEqual({ count: 1, type: 'note', label: 'Saturday Memory' })
  })

  it('uses a cached image caption when the selection is an image', () => {
    expect(summarizeSelection(['image-1'], {
      'image-1': {
        type: 'image',
        meta: { visualSummary: 'Person with a tablet' },
      },
    })).toEqual({
      count: 1,
      type: 'image',
      label: 'Person with a tablet',
    })
  })

  it('counts a mixed multi-select', () => {
    expect(summarizeSelection(['a', 'b'], {
      a: { type: 'note' },
      b: { type: 'draw' },
    })).toEqual({ count: 2, label: null, type: null, typeHint: 'items' })
  })
})
