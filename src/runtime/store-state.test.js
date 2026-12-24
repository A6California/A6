import { describe, expect, it } from 'vitest'
import { asIdList, buildStoreState } from './store-state.js'

describe('asIdList', () => {
  it('normalizes arrays, Sets, and serialized Sets', () => {
    expect(asIdList(['n1', 'n2'])).toEqual(['n1', 'n2'])
    expect(asIdList(new Set(['n1']))).toEqual(['n1'])
    expect(asIdList(new Set())).toEqual([])
    expect(asIdList(null)).toEqual([])
    expect(asIdList(undefined)).toEqual([])
    expect(asIdList({})).toEqual([])
  })
})

describe('buildStoreState', () => {
  it('does not call .map on a Set selectedIds', () => {
    const state = buildStoreState({
      shapes: [{ id: 'n1', type: 'note', x: 0, y: 0, w: 120, h: 80, props: { text: 'hi' } }],
      selectedIds: new Set(['n1']),
      camera: { x: 0, y: 0, z: 1 },
    })
    expect(Array.isArray(state.selectedIds)).toBe(true)
    expect(state.selectedIds).toEqual(['n1'])
    expect(state.selectedShapes.map((s) => s.id)).toEqual(['n1'])
  })
})
