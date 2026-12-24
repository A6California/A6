import { describe, it, expect } from 'vitest'
import { diffShapeIndexes } from './watcherShapeDiff.js'

function shape(overrides = {}) {
  return { type: 'note', x: 0, y: 0, label: '', contentHash: 'aaa', ...overrides }
}

describe('diffShapeIndexes', () => {
  it('reports no change for identical indexes', () => {
    const index = { a: shape({ label: 'Ferry times' }) }
    const diff = diffShapeIndexes(index, index)
    expect(diff.hasChange).toBe(false)
    expect(diff.kind).toBe('none')
  })

  it('names added shapes instead of only counting them', () => {
    const diff = diffShapeIndexes(
      { a: shape({ label: 'Ferry times' }) },
      { a: shape({ label: 'Ferry times' }), b: shape({ label: 'Del Mare house' }) },
    )
    expect(diff.kind).toBe('add')
    expect(diff.counts.added).toBe(1)
    expect(diff.labels).toContain('Del Mare house')
    expect(diff.shapeIds).toContain('b')
  })

  it('distinguishes an in-place rewrite from a replacement', () => {
    const rewrite = diffShapeIndexes(
      { a: shape({ label: 'Ferry 9am', contentHash: 'h1' }) },
      { a: shape({ label: 'Ferry 11am', contentHash: 'h2' }) },
    )
    expect(rewrite.kind).toBe('edit')
    expect(rewrite.edited[0]).toMatchObject({ id: 'a', label: 'Ferry 11am', previousLabel: 'Ferry 9am' })

    const replacement = diffShapeIndexes(
      { a: shape({ label: 'Ferry 9am', contentHash: 'h1' }) },
      { b: shape({ label: 'Ferry 11am', contentHash: 'h2' }) },
    )
    expect(replacement.kind).toBe('mixed')
    expect(replacement.counts).toMatchObject({ added: 1, removed: 1, edited: 0 })
  })

  it('ignores layout jitter but reports a real move', () => {
    const before = { a: shape({ x: 0, y: 0 }) }
    expect(diffShapeIndexes(before, { a: shape({ x: 8, y: 4 }) }).hasChange).toBe(false)

    const moved = diffShapeIndexes(before, { a: shape({ x: 300, y: 0 }) })
    expect(moved.kind).toBe('move')
    expect(moved.moved[0].distance).toBe(300)
  })

  it('marks several kinds of change in one tick as mixed', () => {
    const diff = diffShapeIndexes(
      { a: shape({ label: 'Keep' }), b: shape({ label: 'Drop' }) },
      { a: shape({ label: 'Keep' }), c: shape({ label: 'New' }) },
    )
    expect(diff.kind).toBe('mixed')
    expect(diff.counts).toMatchObject({ added: 1, removed: 1 })
  })

  it('treats a missing previous index as a first look', () => {
    const diff = diffShapeIndexes(null, { a: shape({ label: 'Sea ranch beach' }) })
    expect(diff.counts.added).toBe(1)
    expect(diff.labels).toEqual(['Sea ranch beach'])
  })
})
